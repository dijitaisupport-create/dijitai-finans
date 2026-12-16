import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const pct = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) <= 100, 'Pay 0–100 arasında olmalı');
const CreateDto = z.object({ businessId: uuid, name: z.string().trim().min(2).max(80), sharePct: pct.nullable().optional(), note: z.string().trim().max(300).optional() });
const PatchDto = z.object({ name: z.string().trim().min(2).max(80).optional(), sharePct: pct.nullable().optional(), note: z.string().trim().max(300).nullable().optional(), active: z.boolean().optional() });
const MoveDto = z.object({
  type: z.enum(core.PARTNER_MOVES),
  date: isoDate,
  amount,
  accountId: uuid.optional(),
  idempotencyKey: z.string().min(8).max(80),
});

export const PARTNER_MOVE_LABEL: Record<core.PartnerMove, string> = {
  PARTNER_CAPITAL: 'Sermaye girişi',
  PARTNER_DEPOSIT: 'Ortaktan para girişi',
  PARTNER_WITHDRAWAL: 'Ortağa para çıkışı',
  PROFIT_DISTRIBUTION: 'Kâr dağıtımı kararı',
};

type Balances = { capital: core.Decimal; current: core.Decimal; deposits: core.Decimal; withdrawals: core.Decimal; distributions: core.Decimal };

/**
 * Ortaklar ve sermaye. Ortak hareketleri yalnız doğrulanmış dört türle deftere yazılır (sermaye, ortak cari giriş/çıkış,
 * kâr dağıtımı); hiçbiri faaliyet geliri/gideri değildir (EQUITY/PARTNER satırları sonuç hesabına girmez).
 * Ayrıntı "Ortaklar ve sermaye" izni ister; patron ve şube rolleri erişemez. Kayıt açıklamasına ortak adı yazılmaz.
 */
@Controller('ortaklar')
export class PartnersController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @RequirePermission('partners')
  @Get()
  list(@Auth() ctx: AuthContext, @Query() q: Record<string, string>) {
    const f = z.object({ businessId: uuid.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const partners = (await tx.partner.findMany({ where: f.businessId ? { businessId: f.businessId } : {}, orderBy: [{ active: 'desc' }, { name: 'asc' }] })).filter((p) => canSeeBusiness(ctx.scope, p.businessId));
      const bal = await balances(tx, partners.map((p) => p.id));
      const items = partners.map((p) => view(p, bal.get(p.id)));
      const t = (k: keyof Balances) => partners.reduce((s, p) => s.plus(bal.get(p.id)?.[k] ?? 0), core.money(0));
      const cur = t('current');
      return {
        items,
        totals: {
          capital: t('capital').toFixed(2),
          /** Ortakların işletmeye borcu (alacak) ve işletmenin ortaklara borcu ayrı gösterilir */
          receivableFromPartners: partners.reduce((s, p) => { const c = bal.get(p.id)?.current ?? core.money(0); return c.gt(0) ? s.plus(c) : s; }, core.money(0)).toFixed(2),
          payableToPartners: partners.reduce((s, p) => { const c = bal.get(p.id)?.current ?? core.money(0); return c.lt(0) ? s.plus(c.neg()) : s; }, core.money(0)).toFixed(2),
          net: cur.toFixed(2),
          distributions: t('distributions').toFixed(2),
        },
        moveTypes: core.PARTNER_MOVES.map((id) => ({ id, label: PARTNER_MOVE_LABEL[id], needsAccount: id !== 'PROFIT_DISTRIBUTION' })),
      };
    });
  }

  @CenterStaff()
  @RequirePermission('partners')
  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.load(tx, ctx, id);
      const bal = (await balances(tx, [p.id])).get(p.id);
      const js = await tx.journal.findMany({ where: { partnerId: p.id }, include: { lines: true }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 300 });
      return {
        ...view(p, bal),
        moves: js.map((j) => {
          const cash = j.lines.find((l) => l.moneyAccountId);
          const amt = j.lines.filter((l) => core.money(l.amount.toString()).gt(0)).reduce((s, l) => s.plus(l.amount.toString()), core.money(0));
          return { journalId: j.id, date: fmtDate(j.date), type: j.type, label: PARTNER_MOVE_LABEL[j.type as core.PartnerMove] ?? (j.reversalOfId ? 'Ters kayıt' : j.type), amount: amt.toFixed(2), accountId: cash?.moneyAccountId ?? null, reversed: !!j.reversedById, isReversal: !!j.reversalOfId };
        }),
      };
    });
  }

  @CenterStaff()
  @RequirePermission('partners')
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CreateDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (ctx.role !== 'CENTER_ADMIN') throw new DomainError('Ortak kartını merkez yöneticisi açar', 'ROLE_REQUIRED', 403);
      if (!canSeeBusiness(ctx.scope, dto.businessId)) throw new DomainError('Kapsam dışı işletme', 'OUT_OF_SCOPE', 403);
      const biz = await tx.business.findUnique({ where: { id: dto.businessId } });
      if (!biz) throw new DomainError('İşletme bulunamadı', 'NOT_FOUND', 404);
      await assertShares(tx, dto.businessId, null, dto.sharePct ?? null);
      const dup = await tx.partner.findFirst({ where: { businessId: dto.businessId, name: { equals: dto.name, mode: 'insensitive' } } });
      if (dup) throw new DomainError('Bu işletmede aynı adla ortak kartı var', 'DUPLICATE', 409);
      const p = await tx.partner.create({ data: { tenantId: ctx.tenantId, businessId: dto.businessId, name: dto.name, sharePct: dto.sharePct ?? null, note: dto.note || null, createdById: ctx.userId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'partner.create', entity: 'partner', entityId: p.id, data: { businessId: dto.businessId } } });
      return { id: p.id };
    });
  }

  @CenterStaff()
  @RequirePermission('partners')
  @Patch(':id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = PatchDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      if (ctx.role !== 'CENTER_ADMIN') throw new DomainError('Ortak kartını merkez yöneticisi düzenler', 'ROLE_REQUIRED', 403);
      const p = await this.load(tx, ctx, id);
      if (dto.sharePct !== undefined) await assertShares(tx, p.businessId, p.id, dto.sharePct);
      await tx.partner.update({ where: { id: p.id }, data: { name: dto.name, sharePct: dto.sharePct, note: dto.note, active: dto.active } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'partner.update', entity: 'partner', entityId: p.id, data: { fields: Object.keys(dto) } } });
      return { ok: true };
    });
  }

  /** Ortak hareketi: yalnız doğrulanmış türler; ödeme/tahsilat işletmenin kendi kasa/banka hesabıyla */
  @CenterStaff()
  @RequirePermission('partners')
  @Post(':id/hareket')
  move(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = MoveDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const p = await this.load(tx, ctx, id);
      if (!p.active) throw new DomainError('Pasif ortak için hareket girilemez', 'INACTIVE');
      let acc: { key: string; kind: 'CASH' | 'BANK' } | null = null;
      if (dto.type !== 'PROFIT_DISTRIBUTION') {
        if (!dto.accountId) throw new DomainError('Kasa veya banka hesabını seçin', 'ACCOUNT_REQUIRED');
        const a = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
        if (!a || (a.kind !== 'CASH' && a.kind !== 'BANK')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
        if (a.businessId !== p.businessId) throw new DomainError('Ortak hareketi ortağın bağlı olduğu işletmenin hesabıyla yapılır', 'PARTNER_CROSS_BUSINESS');
        if (a.informal) throw new DomainError('Ortak hareketi belgesiz kasadan yapılamaz', 'INFORMAL_NOT_ALLOWED');
        acc = { key: a.id, kind: a.kind };
      } else if (dto.accountId) throw new DomainError('Kâr dağıtımı kararı para hareketi değildir; ödeme ayrıca "Ortağa para çıkışı" ile girilir', 'NO_ACCOUNT');
      const draft = core.partnerMove({ type: dto.type, businessId: p.businessId, date: dto.date, amount: dto.amount, moneyAccount: acc });
      const r = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `partner:${dto.idempotencyKey}`, partnerId: p.id, memo: PARTNER_MOVE_LABEL[dto.type], allocation: 'CENTER', invoiceless: true });
      if (r.created) await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'partner.move', entity: 'journal', entityId: r.id, data: { partnerId: p.id, type: dto.type } } });
      return r;
    });
  }

  private async load(tx: Tx, ctx: AuthContext, id: string) {
    const p = await tx.partner.findUnique({ where: { id } });
    if (!p || !canSeeBusiness(ctx.scope, p.businessId)) throw new NotFoundException({ message: 'Ortak bulunamadı', code: 'NOT_FOUND' });
    return p;
  }
}

function view(p: { id: string; businessId: string; name: string; sharePct: core.Decimal | { toString(): string } | null; note: string | null; active: boolean }, b?: Balances) {
  const cur = b?.current ?? core.money(0);
  return {
    id: p.id, businessId: p.businessId, name: p.name, sharePct: p.sharePct === null ? null : core.money(p.sharePct.toString()).toFixed(2), note: p.note, active: p.active,
    capital: (b?.capital ?? core.money(0)).toFixed(2),
    deposits: (b?.deposits ?? core.money(0)).toFixed(2),
    withdrawals: (b?.withdrawals ?? core.money(0)).toFixed(2),
    distributions: (b?.distributions ?? core.money(0)).toFixed(2),
    /** + ortak işletmeye borçlu (ortaktan alacak), − işletme ortağa borçlu */
    current: cur.toFixed(2),
    receivable: cur.gt(0) ? cur.toFixed(2) : '0.00',
    payable: cur.lt(0) ? cur.neg().toFixed(2) : '0.00',
  };
}

/** Ters kayıtlar dahil net bakiye (ters kayıt journal.partnerId'yi taşır) */
async function balances(tx: Tx, ids: string[]) {
  const m = new Map<string, Balances>();
  if (!ids.length) return m;
  const rows = await tx.$queryRaw<{ partnerId: string; kind: string; category: string | null; type: string; amount: core.Decimal }[]>`
    SELECT j."partnerId", l.kind::text AS kind, l.category, COALESCE(o.type, j.type) AS type, SUM(l.amount) AS amount
    FROM journal j JOIN journal_line l ON l."journalId" = j.id
    LEFT JOIN journal o ON o.id = j."reversalOfId"
    WHERE j."partnerId" = ANY(${ids}::uuid[]) AND l.kind IN ('EQUITY','PARTNER')
    GROUP BY 1, 2, 3, 4`;
  for (const r of rows) {
    const b = m.get(r.partnerId) ?? { capital: core.money(0), current: core.money(0), deposits: core.money(0), withdrawals: core.money(0), distributions: core.money(0) };
    const a = core.money(r.amount.toString());
    if (r.kind === 'EQUITY' && r.category === 'Sermaye') b.capital = b.capital.minus(a);
    if (r.kind === 'EQUITY' && r.category === 'Dağıtılan kâr') b.distributions = b.distributions.plus(a);
    if (r.kind === 'PARTNER') {
      b.current = b.current.plus(a);
      if (r.type === 'PARTNER_DEPOSIT') b.deposits = b.deposits.minus(a);
      if (r.type === 'PARTNER_WITHDRAWAL') b.withdrawals = b.withdrawals.plus(a);
    }
    m.set(r.partnerId, b);
  }
  return m;
}

async function assertShares(tx: Tx, businessId: string, exceptId: string | null, share: string | null) {
  if (share === null) return;
  const others = await tx.partner.findMany({ where: { businessId, active: true, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { sharePct: true } });
  const total = others.reduce((s, o) => s.plus(o.sharePct?.toString() ?? 0), core.money(share));
  if (total.gt(100)) throw new DomainError(`Ortaklık payları toplamı %100'ü aşamaz (şu an %${total.toFixed(2)})`, 'SHARE_TOTAL');
}
