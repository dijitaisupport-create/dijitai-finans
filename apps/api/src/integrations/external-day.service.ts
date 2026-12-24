import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { TransactionsController } from '../transactions/transactions.controller';
import { businessOfBranch } from '../branchops/common';

/**
 * A7b (Holy Cup) — dış sistemden şube gün cirosu. Holy Cup Master, Adisyon gün sonunu kesinleştirince günün cirosunu
 * (KDV dahil/hariç, oran ve ödeme tipi kırılımı) gönderir. Finans kaydı bekleyen gün sonu olarak tutar; merkez onaylayınca
 * satış eşlenen hesaplara yazılır (Z raporu yerine). Veri tek yönlüdür; Finans Master'a hiçbir şey yazmaz.
 */
export const SOURCE = 'HOLY_CUP_MASTER';
export const SOURCE_LABEL = 'Holy Cup Master';

const tl = z.string().regex(/^-?\d{1,13}(\.\d{1,2})?$/, 'Tutar en çok 2 ondalıklı olmalı');
const count = z.number().int().min(0).max(1_000_000);
const code = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/, 'Ödeme tipi kodu geçersiz');
const Bucket = z.object({ adet: count, brut: tl }).strict();

export const DayRevenueDto = z
  .object({
    eventId: uuid,
    externalRef: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}:\d{4}-\d{2}-\d{2}$/, 'Kayıt kimliği ŞUBEKODU:YYYY-AA-GG olmalı'),
    revision: z.number().int().min(1).max(1000),
    occurredAt: z.string().datetime(),
    sube: z.object({ kod: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/), ad: z.string().trim().min(1).max(120) }).strict(),
    isGunu: isoDate,
    aktarimNo: z.string().max(40).optional(),
    brut: tl,
    net: tl,
    kdv: tl,
    kdvKirilimi: z.array(z.object({ oranBps: z.number().int().min(0).max(10000), brut: tl, net: tl, kdv: tl }).strict()).max(10),
    odemeler: z.array(z.object({ kod: code, ad: z.string().trim().min(1).max(80), tur: z.string().max(20).nullable(), tutar: tl }).strict()).max(30),
    satis: Bucket,
    iptal: Bucket,
    iade: Bucket,
    satisDisi: z.object({ adet: count, menuDegeri: tl }).strict(),
    sayim: z.object({ vardiya: count, fark: tl, tipler: z.array(z.object({ kod: code, fark: tl }).strict()).max(30) }).strict(),
    kasaKapandi: z.boolean(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.externalRef !== `${v.sube.kod}:${v.isGunu}`) c.addIssue({ code: 'custom', path: ['externalRef'], message: 'Kayıt kimliği şube kodu ve iş günüyle uyuşmuyor' });
    const sum = (xs: string[]) => xs.reduce((s, x) => s.plus(core.money(x)), core.money('0'));
    const brut = core.money(v.brut);
    if (!sum(v.odemeler.map((o) => o.tutar)).eq(brut)) c.addIssue({ code: 'custom', path: ['odemeler'], message: 'Ödeme kırılımı toplamı ciroya eşit değil' });
    if (!sum(v.kdvKirilimi.map((k) => k.brut)).eq(brut)) c.addIssue({ code: 'custom', path: ['kdvKirilimi'], message: 'KDV kırılımı toplamı ciroya eşit değil' });
    if (!sum(v.kdvKirilimi.map((k) => k.net)).eq(core.money(v.net)) || !core.money(v.net).plus(core.money(v.kdv)).eq(brut)) c.addIssue({ code: 'custom', path: ['net'], message: 'KDV hariç tutar ve KDV ciroyla uyuşmuyor' });
    if (v.isGunu > core.todayInTz()) c.addIssue({ code: 'custom', path: ['isGunu'], message: 'Gelecek tarihli gün sonu alınmaz' });
  });
export type DayRevenueInput = z.infer<typeof DayRevenueDto>;

export const DecideDto = z
  .object({ action: z.enum(['post', 'verify', 'skip']), note: z.string().trim().max(500).optional(), activityId: uuid.nullable().optional() })
  .strict()
  .superRefine((v, c) => {
    if (v.action === 'skip' && !v.note) c.addIssue({ code: 'custom', path: ['note'], message: 'Yazmadan kapatmak için gerekçe yazın' });
  });

export const BranchMapDto = z.object({ externalCode: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/), branchId: uuid.nullable() }).strict();
export const PaymentMapDto = z
  .object({ externalCode: code, branchId: uuid.nullable(), mode: z.enum(['ACCOUNT', 'REVIEW']).nullable(), moneyAccountId: uuid.nullable().optional() })
  .strict()
  .superRefine((v, c) => {
    if (v.mode === 'ACCOUNT' && !v.moneyAccountId) c.addIssue({ code: 'custom', path: ['moneyAccountId'], message: 'Hesap seçin' });
  });

const STATUS_LABEL: Record<string, string> = { PENDING: 'Onay bekliyor', POSTED: 'Deftere yazıldı', SKIPPED: 'Kapatıldı' };
const DECISION_LABEL: Record<string, string> = { post: 'Satış yazıldı', verify: 'Başka kaynakla karşılaştırıldı', skip: 'Yazmadan kapatıldı' };
export const hashKey = (k: string) => createHash('sha256').update(k, 'utf8').digest('hex');

type PayLine = { kod: string; ad: string; tur: string | null; tutar: string };

@Injectable()
export class ExternalDayService {
  private readonly entries: TransactionsController;
  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
  ) {
    this.entries = new TransactionsController(db, ledger);
  }

  // ------------------------------------------------------------ makine ucu

  /** Anahtar özetiyle müşteri bulunur; anahtar yoksa ya da iptal edildiyse 401 (hangisi olduğu söylenmez). */
  async authenticate(key: string | undefined): Promise<{ tenantId: string; keyId: string }> {
    if (!key || key.length < 20 || key.length > 200) throw new UnauthorizedException({ message: 'Geçersiz bağlantı anahtarı', code: 'INVALID_KEY' });
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string; source: string }[]>`SELECT * FROM external_key_lookup(${hashKey(key)})`;
    const k = rows[0];
    if (!k || k.source !== SOURCE) throw new UnauthorizedException({ message: 'Geçersiz bağlantı anahtarı', code: 'INVALID_KEY' });
    return { tenantId: k.tenantId, keyId: k.id };
  }

  /**
   * Gelen gün cirosu. Aynı olay ikinci kez gelirse hiçbir şey değişmez; eski revizyon yok sayılır. Onay bekleyen kayıt yeni
   * revizyonla güncellenir. Karar verilmiş kayda düzeltme gelirse defter kendiliğinden değişmez: düzeltme kayda eklenir ve
   * incelemeye düşer (yazılmış satış elle düzeltilir).
   */
  async receive(auth: { tenantId: string; keyId: string }, d: DayRevenueInput) {
    return this.db.tx({ tenantId: auth.tenantId, userId: null }, async (tx) => {
      await tx.externalSourceKey.update({ where: { id: auth.keyId }, data: { lastUsedAt: new Date() } });
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ext-day:${auth.tenantId}:${d.externalRef}`}))`;
      const prev = await tx.externalDayRevenue.findUnique({ where: { tenantId_source_externalRef: { tenantId: auth.tenantId, source: SOURCE, externalRef: d.externalRef } } });
      const snap = (x: { revision: number; gross: Prisma.Decimal | string; payload: unknown; at: string }) =>
        ({ revision: x.revision, gross: typeof x.gross === 'string' ? x.gross : x.gross.toFixed(2), at: x.at, payload: x.payload }) as Prisma.InputJsonValue;
      const audit = (action: string, id: string, data: object) =>
        tx.auditLog.create({ data: { tenantId: auth.tenantId, userId: null, action, entity: 'external_day_revenue', entityId: id, data: { source: SOURCE, ref: d.externalRef, revision: d.revision, ...data } } });
      if (prev && prev.lastEventId === d.eventId) return { id: prev.id, created: false, status: prev.status };
      if (prev && d.revision <= prev.revision) {
        await audit('external_day.stale_revision', prev.id, { current: prev.revision });
        return { id: prev.id, created: false, status: prev.status, ignored: true };
      }
      const data = { gross: d.brut, net: d.net, vat: d.kdv, payload: d as unknown as Prisma.InputJsonValue };
      if (!prev) {
        const r = await tx.externalDayRevenue.create({
          data: { tenantId: auth.tenantId, source: SOURCE, externalRef: d.externalRef, externalBranch: d.sube.kod, branchName: d.sube.ad, businessDate: dateOf(d.isGunu), revision: d.revision, lastEventId: d.eventId, status: 'PENDING', ...data },
        });
        await audit('external_day.received', r.id, { gross: d.brut });
        return { id: r.id, created: true, status: 'PENDING' };
      }
      const history = [...((prev.history as unknown[]) ?? []), snap({ revision: prev.revision, gross: prev.gross, payload: prev.payload, at: prev.updatedAt.toISOString() })] as Prisma.InputJsonValue;
      if (prev.status === 'PENDING') {
        await tx.externalDayRevenue.update({ where: { id: prev.id }, data: { ...data, revision: d.revision, lastEventId: d.eventId, branchName: d.sube.ad, history, updatedAt: new Date() } });
        await audit('external_day.revised', prev.id, { from: prev.revision, gross: d.brut });
        return { id: prev.id, created: false, status: 'PENDING', revised: true };
      }
      await tx.externalDayRevenue.update({
        where: { id: prev.id },
        data: { revision: d.revision, lastEventId: d.eventId, history, updatedAt: new Date(), pendingRevision: snap({ revision: d.revision, gross: d.brut, payload: d, at: new Date().toISOString() }) },
      });
      if (!core.money(d.brut).eq(core.money(prev.gross.toFixed(2))) || JSON.stringify((prev.payload as DayRevenueInput).odemeler) !== JSON.stringify(d.odemeler)) {
        await tx.reviewItem.create({
          data: {
            tenantId: auth.tenantId,
            businessId: prev.businessId,
            branchId: prev.branchId,
            kind: 'EXTERNAL_DAY_CORRECTION',
            title: `${prev.branchName} ${d.isGunu}: ${SOURCE_LABEL} düzeltme gönderdi (ciro ${core.formatTRY(prev.gross.toFixed(2))} → ${core.formatTRY(d.brut)}); karar verilmiş gün elle düzeltilmeli`,
            amount: core.money(d.brut).minus(core.money(prev.gross.toFixed(2))).toFixed(2),
            refType: 'external_day_revenue',
            refId: prev.id,
          },
        });
      }
      await audit('external_day.correction_after_decision', prev.id, { from: prev.revision, status: prev.status, gross: d.brut });
      return { id: prev.id, created: false, status: prev.status, correctionPending: true };
    });
  }

  // ------------------------------------------------------------ merkez

  private async branchMap(tx: Tx) {
    return new Map((await tx.externalBranchMap.findMany({ where: { source: SOURCE } })).map((m) => [m.externalCode, m.branchId]));
  }

  /** Kaydın Finans şubesi ve işletmesi: karar verilmişse kaydedilen, değilse güncel eşleme ve iş günündeki bağ. */
  private async resolve(tx: Tx, r: { externalBranch: string; businessDate: Date; branchId: string | null; businessId: string | null; status: string }, map: Map<string, string>) {
    if (r.status !== 'PENDING') return { branchId: r.branchId, businessId: r.businessId };
    const branchId = map.get(r.externalBranch) ?? null;
    return { branchId, businessId: branchId ? await businessOfBranch(tx, branchId, fmtDate(r.businessDate)!) : null };
  }

  private visible(ctx: AuthContext, x: { branchId: string | null; businessId: string | null }) {
    return x.branchId && x.businessId ? inScope(ctx.scope, x.businessId, x.branchId) : ctx.scope.all;
  }

  private async paymentMaps(tx: Tx) {
    return tx.externalPaymentMap.findMany({ where: { source: SOURCE } });
  }

  private pickMap(maps: Awaited<ReturnType<ExternalDayService['paymentMaps']>>, codeV: string, branchId: string | null) {
    return maps.find((m) => m.externalCode === codeV && m.branchId === branchId) ?? maps.find((m) => m.externalCode === codeV && m.branchId === null) ?? null;
  }

  async list(ctx: AuthContext, f: { pending: boolean }) {
    return this.db.tx(ctx, async (tx) => {
      const since = new Date(Date.now() - 62 * 86400000);
      const rows = await tx.externalDayRevenue.findMany({
        where: { source: SOURCE, OR: [{ status: 'PENDING' }, { pendingRevision: { not: Prisma.AnyNull } }, ...(f.pending ? [] : [{ businessDate: { gte: since } }])] },
        orderBy: [{ businessDate: 'desc' }, { branchName: 'asc' }],
        take: 400,
      });
      const map = await this.branchMap(tx);
      const maps = await this.paymentMaps(tx);
      const branchIds = [...new Set([...map.values(), ...rows.map((r) => r.branchId).filter(Boolean)])] as string[];
      const branches = new Map((await tx.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
      const users = new Map((await tx.user.findMany({ where: { id: { in: rows.map((r) => r.decidedById).filter(Boolean) as string[] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
      const out = [];
      for (const r of rows) {
        const at = await this.resolve(tx, r, map);
        if (!this.visible(ctx, at)) continue;
        const p = r.payload as unknown as DayRevenueInput;
        const recorded = at.branchId && r.status === 'PENDING' ? await this.otherSales(tx, at.branchId, fmtDate(r.businessDate)!, r.id) : null;
        out.push({
          id: r.id,
          date: fmtDate(r.businessDate),
          externalBranch: r.externalBranch,
          externalBranchName: r.branchName,
          branchId: at.branchId,
          branch: at.branchId ? (branches.get(at.branchId) ?? '—') : null,
          mapped: !!at.branchId && !!at.businessId,
          revision: r.revision,
          status: r.status,
          statusLabel: STATUS_LABEL[r.status],
          gross: r.gross.toFixed(2),
          net: r.net.toFixed(2),
          vat: r.vat.toFixed(2),
          vatLines: p.kdvKirilimi.map((k) => ({ rate: (k.oranBps / 100).toString(), gross: k.brut, net: k.net, vat: k.kdv })),
          payments: (p.odemeler as PayLine[]).map((o) => {
            const m = this.pickMap(maps, o.kod, at.branchId);
            return { code: o.kod, name: o.ad, amount: o.tutar, mapping: m ? m.mode : null };
          }),
          sales: p.satis,
          voids: p.iptal,
          refunds: p.iade,
          nonSales: p.satisDisi,
          count: p.sayim,
          tillClosed: p.kasaKapandi,
          recordedElsewhere: recorded,
          decision: r.decision ? { action: r.decision, label: DECISION_LABEL[r.decision], by: users.get(r.decidedById ?? '') ?? '—', at: r.decidedAt?.toISOString() ?? null, note: r.note, verify: r.verifyResult } : null,
          correctionPending: r.pendingRevision ? { revision: (r.pendingRevision as { revision: number }).revision, gross: (r.pendingRevision as { gross: string }).gross } : null,
          receivedAt: r.updatedAt.toISOString(),
        });
      }
      const activities = await tx.activity.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } });
      return { items: out, activities, canDecide: ctx.permissions.includes('approve') && (ctx.role === 'CENTER_ADMIN' || ctx.role === 'FINANCE_STAFF') };
    });
  }

  /** Bu şube ve gün için bu kayıt dışında defterde olan satış (şube gün sonu, Genresman aktarımı, merkez girişi). */
  private async otherSales(tx: Tx, branchId: string, date: string, id: string) {
    const r = await tx.$queryRaw<{ s: string | null }[]>`
      SELECT SUM(-l.amount)::text s FROM journal_line l JOIN journal j ON j.id = l."journalId"
      WHERE l.kind = 'REVENUE' AND l."branchId" = ${branchId}::uuid AND l.date = ${date}::date
        AND (j."idempotencyKey" IS NULL OR j."idempotencyKey" NOT LIKE ${`entry:ext-day:${id}:%`})`;
    return r[0].s && !core.money(r[0].s).isZero() ? core.money(r[0].s).toFixed(2) : null;
  }

  /**
   * Merkez kararı (satır kilidiyle; çift tıklama tek kayıt üretir). post: her ödeme tipi eşlendiği hesaba yazılır (kasa/banka
   * → nakit satış, bekleyen POS → kart satışı); "yalnız inceleme" tipleri ve eksi tutarlar incelemeye düşer. Eşlenmemiş tip
   * varsa yazılmaz. verify: satış başka kaynaktan yazılmış, karşılaştırılır. skip: gerekçeyle kapatılır.
   */
  async decide(ctx: AuthContext, id: string, d: z.infer<typeof DecideDto>) {
    return this.db.tx(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM external_day_revenue WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.externalDayRevenue.findUnique({ where: { id } });
      if (!r || r.source !== SOURCE) throw new NotFoundException({ message: 'Gün cirosu bulunamadı', code: 'NOT_FOUND' });
      const at = await this.resolve(tx, r, await this.branchMap(tx));
      if (!this.visible(ctx, at)) throw new NotFoundException({ message: 'Gün cirosu bulunamadı', code: 'NOT_FOUND' });
      if (r.status !== 'PENDING') throw new DomainError(`Bu gün cirosu zaten sonuçlandı (${STATUS_LABEL[r.status]})`, 'DAY_NOT_PENDING', 409);
      const date = fmtDate(r.businessDate)!;
      const p = r.payload as unknown as DayRevenueInput;
      let verify: ReturnType<typeof core.compareSales> | null = null;
      const journals: { code: string; journalId: string }[] = [];
      if (d.action !== 'skip' && (!at.branchId || !at.businessId)) {
        throw new DomainError(`${r.branchName} (${r.externalBranch}) şubesi Finans'ta bir şubeyle eşlenmemiş ya da şube ${date} tarihinde bir işletmeye bağlı değil. Bağlantı ayarlarından eşleyin.`, 'BRANCH_NOT_MAPPED', 409);
      }
      const recorded = at.branchId ? await this.otherSales(tx, at.branchId, date, id) : null;
      if (d.action === 'post') {
        if (recorded) throw new DomainError(`Bu şube ve gün için defterde zaten ${core.formatTRY(recorded)} satış var. Aynı satışsa "Başka kaynaktan girildi, karşılaştır" seçin.`, 'SALES_EXIST', 409, { recorded });
        if (d.activityId && !(await tx.activity.findUnique({ where: { id: d.activityId } }))) throw new DomainError('Faaliyeti listeden seçin', 'INVALID_REFERENCE');
        const maps = await this.paymentMaps(tx);
        const missing = (p.odemeler as PayLine[]).filter((o) => !this.pickMap(maps, o.kod, at.branchId));
        if (missing.length) throw new DomainError(`Eşlenmemiş ödeme tipi: ${missing.map((o) => `${o.ad} (${o.kod})`).join(', ')}. Bağlantı ayarlarından hesap seçin.`, 'PAYMENT_NOT_MAPPED', 409, { codes: missing.map((o) => o.kod) });
        const review: PayLine[] = [];
        const base = { businessId: at.businessId!, branchId: at.branchId!, activityId: d.activityId ?? null, date };
        for (const o of p.odemeler as PayLine[]) {
          const m = this.pickMap(maps, o.kod, at.branchId)!;
          if (m.mode === 'REVIEW' || !core.money(o.tutar).gt(0)) {
            if (!core.money(o.tutar).isZero()) review.push(o);
            continue;
          }
          const acc = await tx.moneyAccount.findUnique({ where: { id: m.moneyAccountId! } });
          if (!acc || !acc.active || acc.businessId !== at.businessId) throw new DomainError(`${o.ad} için seçilen hesap bu işletmenin etkin hesabı değil. Bağlantı ayarlarından düzeltin.`, 'ACCOUNT_INVALID', 409);
          const type = acc.kind === 'POS_PENDING' ? 'CARD_SALE' : acc.kind === 'CASH' || acc.kind === 'BANK' ? 'CASH_SALE' : null;
          if (!type) throw new DomainError(`${o.ad} için seçilen hesap türü satışa uygun değil`, 'ACCOUNT_INVALID', 409);
          const j = await this.entries.createEntry(tx, ctx, { ...base, type, idempotencyKey: `ext-day:${id}:${o.kod}`, amount: core.money(o.tutar).toFixed(2), accountId: acc.id, memo: `${SOURCE_LABEL} gün cirosu: ${o.ad}` } as Parameters<TransactionsController['createEntry']>[2]);
          journals.push({ code: o.kod, journalId: j.id });
        }
        if (review.length) {
          const amount = review.reduce((s, o) => s.plus(core.money(o.tutar)), core.money('0'));
          await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: at.businessId, branchId: at.branchId, kind: 'EXTERNAL_DAY_OTHER_PAYMENTS', title: `${r.branchName} ${date}: ${review.map((o) => `${o.ad} ${core.formatTRY(o.tutar)}`).join(', ')} ayrıca işlenmeli`, amount: amount.toFixed(2), refType: 'external_day_revenue', refId: id } });
        }
      } else if (d.action === 'verify') {
        if (!recorded) throw new DomainError('Bu şube ve gün için defterde başka kaynaktan satış yok. Satışı yazın veya gerekçeyle kapatın.', 'NO_RECORDED_SALES', 409);
        verify = core.compareSales(r.gross.toFixed(2), recorded);
        if (verify.status === 'DIFFERENT') await tx.reviewItem.create({ data: { tenantId: ctx.tenantId, businessId: at.businessId, branchId: at.branchId, kind: 'EXTERNAL_DAY_SOURCE_DIFF', title: `${r.branchName} ${date}: ${SOURCE_LABEL} cirosu ile kayıtlı satış farklı (${verify.difference})`, amount: verify.difference, refType: 'external_day_revenue', refId: id } });
      }
      await tx.externalDayRevenue.update({
        where: { id },
        data: {
          status: d.action === 'post' ? 'POSTED' : 'SKIPPED',
          decision: d.action,
          decidedById: ctx.userId,
          decidedAt: new Date(),
          note: d.note ?? null,
          branchId: at.branchId,
          businessId: at.businessId,
          journals: journals as unknown as Prisma.InputJsonValue,
          verifyResult: verify ? ({ ...verify, recorded, reported: r.gross.toFixed(2) } as unknown as Prisma.InputJsonValue) : undefined,
        },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: `external_day.${d.action}`, entity: 'external_day_revenue', entityId: id, data: { revision: r.revision, journals: journals.length, verify: verify?.status ?? null } } });
      return { id, status: d.action === 'post' ? 'POSTED' : 'SKIPPED', journals, verify };
    });
  }

  /** Düzeltme kaydını gördüm: karar verilmiş güne gelen düzeltme elle işlendikten sonra kapatılır (gerekçeli). */
  async acknowledgeCorrection(ctx: AuthContext, id: string, note: string) {
    return this.db.tx(ctx, async (tx) => {
      await tx.$queryRaw`SELECT id FROM external_day_revenue WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.externalDayRevenue.findUnique({ where: { id } });
      if (!r || !this.visible(ctx, { branchId: r.branchId, businessId: r.businessId })) throw new NotFoundException({ message: 'Gün cirosu bulunamadı', code: 'NOT_FOUND' });
      if (!r.pendingRevision) throw new DomainError('Bu kayıtta bekleyen düzeltme yok', 'NO_CORRECTION', 409);
      await tx.externalDayRevenue.update({ where: { id }, data: { pendingRevision: Prisma.DbNull } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'external_day.correction_acknowledged', entity: 'external_day_revenue', entityId: id, data: { revision: r.revision, note } } });
      return { id };
    });
  }

  // ------------------------------------------------------------ ayarlar (merkez yöneticisi)

  async settings(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const key = await tx.externalSourceKey.findFirst({ where: { source: SOURCE, revokedAt: null } });
      const branchMaps = await tx.externalBranchMap.findMany({ where: { source: SOURCE }, orderBy: { externalCode: 'asc' } });
      const payMaps = await tx.externalPaymentMap.findMany({ where: { source: SOURCE }, orderBy: [{ externalCode: 'asc' }] });
      const seen = await tx.$queryRaw<{ kod: string; ad: string }[]>`SELECT DISTINCT "externalBranch" kod, "branchName" ad FROM external_day_revenue WHERE source = ${SOURCE} ORDER BY 1`;
      const seenPay = await tx.$queryRaw<{ kod: string; ad: string }[]>`
        SELECT DISTINCT ON (o->>'kod') o->>'kod' kod, o->>'ad' ad FROM external_day_revenue r, jsonb_array_elements(r.payload->'odemeler') o
         WHERE r.source = ${SOURCE} ORDER BY o->>'kod', r."updatedAt" DESC`;
      const branches = await tx.branch.findMany({ where: { active: true }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } });
      const accounts = await tx.moneyAccount.findMany({ where: { active: true, kind: { in: ['CASH', 'BANK', 'POS_PENDING'] } }, select: { id: true, name: true, kind: true, businessId: true, branchId: true }, orderBy: { name: 'asc' } });
      return {
        source: SOURCE_LABEL,
        key: key ? { prefix: key.keyPrefix, createdAt: key.createdAt.toISOString(), lastUsedAt: key.lastUsedAt?.toISOString() ?? null } : null,
        branchCodes: [...new Map([...seen.map((s) => [s.kod, s.ad] as const), ...branchMaps.map((m) => [m.externalCode, seen.find((s) => s.kod === m.externalCode)?.ad ?? m.externalCode] as const)]).entries()].map(([externalCode, name]) => ({
          externalCode,
          name,
          branchId: branchMaps.find((m) => m.externalCode === externalCode)?.branchId ?? null,
        })),
        paymentCodes: [...new Map([...seenPay.map((s) => [s.kod, s.ad] as const), ...payMaps.map((m) => [m.externalCode, seenPay.find((s) => s.kod === m.externalCode)?.ad ?? m.externalCode] as const)]).entries()].map(([externalCode, name]) => ({
          externalCode,
          name,
          maps: payMaps.filter((m) => m.externalCode === externalCode).map((m) => ({ branchId: m.branchId, mode: m.mode, moneyAccountId: m.moneyAccountId })),
        })),
        branches,
        accounts,
        canEdit: ctx.role === 'CENTER_ADMIN',
      };
    });
  }

  async setBranchMap(ctx: AuthContext, d: z.infer<typeof BranchMapDto>) {
    return this.db.tx(ctx, async (tx) => {
      if (d.branchId && !(await tx.branch.findUnique({ where: { id: d.branchId } }))) throw new DomainError('Şubeyi listeden seçin', 'INVALID_REFERENCE');
      await tx.externalBranchMap.deleteMany({ where: { source: SOURCE, externalCode: d.externalCode } });
      if (d.branchId) await tx.externalBranchMap.create({ data: { tenantId: ctx.tenantId, source: SOURCE, externalCode: d.externalCode, branchId: d.branchId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'external_map.branch', entity: 'external_branch_map', entityId: null, data: { source: SOURCE, ...d } } });
      return { ok: true };
    });
  }

  async setPaymentMap(ctx: AuthContext, d: z.infer<typeof PaymentMapDto>) {
    return this.db.tx(ctx, async (tx) => {
      if (d.branchId && !(await tx.branch.findUnique({ where: { id: d.branchId } }))) throw new DomainError('Şubeyi listeden seçin', 'INVALID_REFERENCE');
      if (d.mode === 'ACCOUNT') {
        const a = await tx.moneyAccount.findUnique({ where: { id: d.moneyAccountId! } });
        if (!a || !a.active || !['CASH', 'BANK', 'POS_PENDING'].includes(a.kind)) throw new DomainError('Kasa, banka ya da bekleyen POS hesabı seçin', 'ACCOUNT_INVALID');
        if (d.branchId) {
          const biz = await businessOfBranch(tx, d.branchId, core.todayInTz());
          if (biz && a.businessId !== biz) throw new DomainError('Hesap, şubenin bağlı olduğu işletmeye ait olmalı', 'ACCOUNT_INVALID');
        }
      }
      await tx.externalPaymentMap.deleteMany({ where: { source: SOURCE, externalCode: d.externalCode, branchId: d.branchId } });
      if (d.mode) await tx.externalPaymentMap.create({ data: { tenantId: ctx.tenantId, source: SOURCE, externalCode: d.externalCode, branchId: d.branchId, mode: d.mode, moneyAccountId: d.mode === 'ACCOUNT' ? d.moneyAccountId! : null } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'external_map.payment', entity: 'external_payment_map', entityId: null, data: { source: SOURCE, ...d } } });
      return { ok: true };
    });
  }

  /** Yeni anahtar: eskisi iptal edilir, yenisi yalnız bu yanıtta bir kez gösterilir. */
  async rotateKey(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      await tx.externalSourceKey.updateMany({ where: { source: SOURCE, revokedAt: null }, data: { revokedAt: new Date(), revokedById: ctx.userId } });
      const key = `hcm_${randomBytes(32).toString('base64url')}`;
      const k = await tx.externalSourceKey.create({ data: { tenantId: ctx.tenantId, source: SOURCE, keyHash: hashKey(key), keyPrefix: key.slice(0, 10), createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'external_key.created', entity: 'external_source_key', entityId: k.id, data: { source: SOURCE, prefix: k.keyPrefix } } });
      return { key, prefix: k.keyPrefix };
    });
  }

  async revokeKey(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const n = await tx.externalSourceKey.updateMany({ where: { source: SOURCE, revokedAt: null }, data: { revokedAt: new Date(), revokedById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'external_key.revoked', entity: 'external_source_key', entityId: null, data: { source: SOURCE, count: n.count } } });
      return { revoked: n.count };
    });
  }
}
