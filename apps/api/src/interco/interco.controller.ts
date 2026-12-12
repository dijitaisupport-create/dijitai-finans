import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness, hasPermission, inScope, scopeFilter } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

/** Gönderen ve alan hareketin tarihleri arasında kabul edilen en fazla gün farkı */
const MAX_DAY_GAP = 3;
const OUT_TYPES = ['PAYMENT', 'EXPENSE'];
const IN_TYPES = ['COLLECTION', 'SALE'];

const PairDto = z.object({ outJournalId: uuid, inJournalId: uuid });
const MatchDto = PairDto.extend({ purpose: z.string().trim().min(3, 'Açıklama en az 3 karakter').max(200), idempotencyKey: uuid.optional() });

const norm = (s: string) => s.toLocaleLowerCase('tr-TR').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

type Leg = { id: string; type: string; date: Date; memo: string | null; businessId: string; branchId: string | null; moneyAccountId: string; accountName: string; accountKind: string; currency: string; amount: string };

/**
 * Grup içi işlemler: işletmeler arası grup içi cari bakiyeleri, doğrulanmamış transferler ve
 * banka/kasa aktarımlarında iki işletmede ayrı görünen aynı paranın eşleştirilmesi.
 * Eşleştirme kullanıcı onayıyla yapılır; yalnız tarih ve tutar benzerliği otomatik birleştirme sebebi değildir.
 */
@Controller('grup-ici')
export class IntercoController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get()
  view(@Auth() ctx: AuthContext, @Query('from') fromRaw?: string, @Query('to') toRaw?: string) {
    const today = core.todayInTz();
    const to = toRaw ? isoDate.parse(toRaw) : today;
    const from = fromRaw ? isoDate.parse(fromRaw) : core.addDays(to, -60);
    if (from > to) throw new DomainError('Başlangıç bitişten sonra olamaz', 'RANGE');
    return this.db.tx(ctx, async (tx) => {
      const businesses = await tx.business.findMany({ select: { id: true, name: true, shortName: true } });
      const visible = businesses.filter((b) => canSeeBusiness(ctx.scope, b.id));

      // 1) Grup içi cari bakiyeleri: A'nın B'den alacağı (+) ile B'nin A'ya borcu (−) toplamı sıfır olmalı
      const bal = await tx.$queryRaw<{ businessId: string; cp: string; balance: string }[]>`
        SELECT l."businessId", l."counterpartyBusinessId" cp, SUM(l.amount)::text balance
        FROM journal_line l WHERE l.kind = 'INTERCO' AND l.date <= ${to}::date AND l."counterpartyBusinessId" IS NOT NULL
        GROUP BY 1, 2`;
      const balOf = (a: string, b: string) => bal.find((r) => r.businessId === a && r.cp === b)?.balance ?? '0';
      const pairs: { aId: string; bId: string; aBalance: string | null; bBalance: string | null; difference: string | null }[] = [];
      const ids = businesses.map((b) => b.id).sort();
      for (let i = 0; i < ids.length; i++) {
        for (let k = i + 1; k < ids.length; k++) {
          const [a, b] = [ids[i], ids[k]];
          const seeA = canSeeBusiness(ctx.scope, a), seeB = canSeeBusiness(ctx.scope, b);
          if (!seeA && !seeB) continue;
          const ab = core.money(balOf(a, b)), ba = core.money(balOf(b, a));
          if (ab.isZero() && ba.isZero()) continue;
          // Karşı taraf kapsam dışıysa onun bakiyesi ve fark gösterilmez
          pairs.push({ aId: a, bId: b, aBalance: seeA ? ab.toFixed(2) : null, bBalance: seeB ? ba.toFixed(2) : null, difference: seeA && seeB ? ab.plus(ba).toFixed(2) : null });
        }
      }

      // 2) Doğrulanmamış işletmeler arası transferler
      const unverified = (await tx.transfer.findMany({ where: { kind: 'INTERCO', verificationStatus: 'UNVERIFIED' }, orderBy: { date: 'desc' }, take: 200 }))
        .filter((t) => canSeeBusiness(ctx.scope, t.fromBusinessId) || canSeeBusiness(ctx.scope, t.toBusinessId))
        .map((t) => ({ id: t.id, date: fmtDate(t.date), fromBusinessId: t.fromBusinessId, toBusinessId: t.toBusinessId, amount: t.amount.toFixed(2), purpose: t.purpose }));

      // 3) Eşleştirme adayları: iki tarafı da kapsamdaki, ters çevrilmemiş, transfere bağlı olmayan hareketler
      const legs = await tx.$queryRaw<Leg[]>`
        SELECT j.id, j.type, j.date, j.memo, l."businessId", l."branchId", l."moneyAccountId", a.name "accountName", a.kind::text "accountKind", a.currency, l.amount::text
        FROM journal j
        JOIN journal_line l ON l."journalId" = j.id AND l."moneyAccountId" IS NOT NULL
        JOIN money_account a ON a.id = l."moneyAccountId" AND a.kind IN ('BANK', 'CASH')
        WHERE j."reversedById" IS NULL AND j."reversalOfId" IS NULL AND j."transferId" IS NULL
          AND j.type = ANY(${[...OUT_TYPES, ...IN_TYPES]}::text[])
          AND j.date BETWEEN ${core.addDays(from, -MAX_DAY_GAP)}::date AND ${core.addDays(to, MAX_DAY_GAP)}::date
          AND ${scopeFilter(ctx.scope, 'a')}`;
      const dismissed = new Set((await tx.intercoDismissal.findMany({ select: { outJournalId: true, inJournalId: true } })).map((d) => `${d.outJournalId}:${d.inJournalId}`));
      const outs = legs.filter((l) => OUT_TYPES.includes(l.type) && core.money(l.amount).lt(0) && fmtDate(l.date)! >= from && fmtDate(l.date)! <= to);
      const ins = legs.filter((l) => IN_TYPES.includes(l.type) && core.money(l.amount).gt(0));
      const names = new Map(businesses.map((b) => [b.id, [norm(b.name), norm(b.shortName)].filter((n) => n.length >= 3)]));
      const mentions = (memo: string | null, bizId: string) => !!memo && (names.get(bizId) ?? []).some((n) => norm(memo).includes(n));
      const dayGap = (a: Date, b: Date) => Math.round(Math.abs(a.getTime() - b.getTime()) / 86400000);
      const raw: { out: Leg; inn: Leg; gap: number; reasons: string[]; strong: boolean }[] = [];
      for (const o of outs) {
        for (const i of ins) {
          if (o.businessId === i.businessId || o.currency !== i.currency) continue;
          if (!core.money(o.amount).neg().eq(i.amount)) continue;
          const gap = dayGap(o.date, i.date);
          if (gap > MAX_DAY_GAP || dismissed.has(`${o.id}:${i.id}`)) continue;
          const reasons = ['Tutar aynı', gap === 0 ? 'Aynı gün' : `${gap} gün arayla`];
          const m1 = mentions(o.memo, i.businessId), m2 = mentions(i.memo, o.businessId);
          if (m1) reasons.push('Gönderen açıklamasında alan işletmenin adı geçiyor');
          if (m2) reasons.push('Alan açıklamasında gönderen işletmenin adı geçiyor');
          raw.push({ out: o, inn: i, gap, reasons, strong: m1 || m2 });
        }
      }
      const outCount = new Map<string, number>(), inCount = new Map<string, number>();
      for (const r of raw) {
        outCount.set(r.out.id, (outCount.get(r.out.id) ?? 0) + 1);
        inCount.set(r.inn.id, (inCount.get(r.inn.id) ?? 0) + 1);
      }
      const leg = (l: Leg) => ({ journalId: l.id, type: l.type, date: fmtDate(l.date), businessId: l.businessId, accountName: l.accountName, amount: core.money(l.amount).abs().toFixed(2), memo: l.memo });
      const candidates = raw
        .sort((a, b) => Number(b.strong) - Number(a.strong) || a.gap - b.gap || fmtDate(b.out.date)!.localeCompare(fmtDate(a.out.date)!))
        .slice(0, 200)
        .map((r) => ({ out: leg(r.out), in: leg(r.inn), reasons: r.reasons, confidence: r.strong ? 'HIGH' : 'REVIEW', ambiguous: (outCount.get(r.out.id) ?? 0) > 1 || (inCount.get(r.inn.id) ?? 0) > 1 }));

      return {
        from, to, maxDayGap: MAX_DAY_GAP,
        businesses: visible.map((b) => ({ id: b.id, name: b.shortName || b.name })),
        pairs, unverified, candidates,
        canMatch: hasPermission(ctx, 'approve'),
      };
    });
  }

  /**
   * Eşleştir: iki hareketin ilk sınıflandırması (ödeme/gider ve tahsilat/satış) aynı tarihli gerekçeli ters kayıtla kaldırılır,
   * her taraf kendi gününde grup içi transfer bacağı olarak yeniden kaydedilir. Banka bakiyeleri değişmez; gelir ve gider oluşmaz.
   */
  @CenterStaff()
  @RequirePermission('approve')
  @Post('eslestir')
  match(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = MatchDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const key = `interco-match:${dto.outJournalId}:${dto.inJournalId}`;
      const done = await tx.journal.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: `${key}:out` } } });
      if (done) return { transferId: done.transferId, created: false };
      const [o, i] = await Promise.all([this.legOf(tx, ctx, dto.outJournalId), this.legOf(tx, ctx, dto.inJournalId)]);
      if (!OUT_TYPES.includes(o.j.type) || core.money(o.line.amount.toString()).gte(0)) throw new DomainError('Gönderen taraf bir ödeme veya gider çıkışı olmalı', 'OUT_SIDE');
      if (!IN_TYPES.includes(i.j.type) || core.money(i.line.amount.toString()).lte(0)) throw new DomainError('Alan taraf bir tahsilat veya satış girişi olmalı', 'IN_SIDE');
      if (o.line.businessId === i.line.businessId) throw new DomainError('İki hareket aynı işletmede; işletme içi transfer için Para transferleri ekranını kullanın', 'SAME_BUSINESS');
      if (o.acc.currency !== i.acc.currency) throw new DomainError('Farklı para birimleri doğrulanmış kur olmadan eşleştirilemez', 'CURRENCY');
      const amount = core.money(i.line.amount.toString());
      if (!core.money(o.line.amount.toString()).neg().eq(amount)) throw new DomainError('Tutarlar eşit değil; fark gizlenmeden ayrı ayrı incelenmeli', 'AMOUNT_MISMATCH');
      const outDate = fmtDate(o.j.date)!, inDate = fmtDate(i.j.date)!;
      if (Math.abs(new Date(outDate).getTime() - new Date(inDate).getTime()) / 86400000 > MAX_DAY_GAP) throw new DomainError(`Tarihler arasında ${MAX_DAY_GAP} günden fazla fark var`, 'DATE_GAP');

      const reason = `Grup içi transfer olarak eşleştirildi: ${dto.purpose}`;
      await this.ledger.reverse(tx, ctx, o.j.id, reason, outDate);
      await this.ledger.reverse(tx, ctx, i.j.id, reason, inDate);
      const t = await tx.transfer.create({
        data: {
          tenantId: ctx.tenantId, kind: 'INTERCO', fromAccountId: o.acc.id, toAccountId: i.acc.id, fromBusinessId: o.line.businessId, toBusinessId: i.line.businessId,
          amount: amount.toFixed(2), date: o.j.date, purpose: dto.purpose, verificationStatus: 'VERIFIED', verifiedById: ctx.userId, createdById: ctx.userId,
        },
      });
      const memo = `Grup içi transfer (eşleştirildi): ${dto.purpose}`;
      const outJ = await this.ledger.post(tx, ctx, core.intercoTransferLeg({ date: outDate, businessId: o.line.businessId, counterpartyBusinessId: i.line.businessId, account: { key: o.acc.id, kind: o.acc.kind as 'BANK' | 'CASH' }, branchId: o.line.branchId, signed: amount.neg() }), { idempotencyKey: `${key}:out`, memo, transferId: t.id, allocation: 'CENTER' });
      const inJ = await this.ledger.post(tx, ctx, core.intercoTransferLeg({ date: inDate, businessId: i.line.businessId, counterpartyBusinessId: o.line.businessId, account: { key: i.acc.id, kind: i.acc.kind as 'BANK' | 'CASH' }, branchId: i.line.branchId, signed: amount }), { idempotencyKey: `${key}:in`, memo, transferId: t.id, allocation: 'CENTER' });
      return { transferId: t.id, journalIds: [outJ.id, inJ.id], created: true };
    });
  }

  /** Eşleşme değil: aday çift bir daha önerilmez. Defter değişmez. */
  @CenterStaff()
  @Post('ayir')
  dismiss(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = PairDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await Promise.all([this.legOf(tx, ctx, dto.outJournalId), this.legOf(tx, ctx, dto.inJournalId)]);
      await tx.intercoDismissal.upsert({
        where: { tenantId_outJournalId_inJournalId: { tenantId: ctx.tenantId, outJournalId: dto.outJournalId, inJournalId: dto.inJournalId } },
        create: { tenantId: ctx.tenantId, outJournalId: dto.outJournalId, inJournalId: dto.inJournalId, createdById: ctx.userId },
        update: {},
      });
      return { ok: true };
    });
  }

  private async legOf(tx: Parameters<Parameters<PrismaService['tx']>[1]>[0], ctx: AuthContext, id: string) {
    const j = await tx.journal.findUnique({ where: { id }, include: { lines: true } });
    if (!j) throw new DomainError('Kayıt bulunamadı', 'NOT_FOUND', 404);
    const moneyLines = j.lines.filter((l) => l.moneyAccountId);
    if (moneyLines.length !== 1) throw new DomainError('Kayıtta tek bir banka veya kasa hareketi olmalı', 'LEG_SHAPE');
    const line = moneyLines[0];
    if (!inScope(ctx.scope, line.businessId, line.branchId)) throw new DomainError('Kapsam dışı', 'OUT_OF_SCOPE', 403);
    if (j.reversedById || j.reversalOfId) throw new DomainError('Ters çevrilmiş veya ters kayıt olan hareket eşleştirilemez', 'REVERSED');
    if (j.transferId) throw new DomainError('Bu hareket zaten bir transfere bağlı', 'ALREADY_LINKED');
    const acc = await tx.moneyAccount.findUniqueOrThrow({ where: { id: line.moneyAccountId! } });
    if (acc.kind !== 'BANK' && acc.kind !== 'CASH') throw new DomainError('Yalnız banka veya kasa hareketi eşleştirilebilir', 'ACCOUNT_KIND');
    return { j, line, acc };
  }
}
