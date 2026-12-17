import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission } from '../auth/decorators';
import { AuthContext, canSeeBusiness, inScope } from '../auth/context';
import { normalizeName } from '@dijitai-finans/core/import';
import { LedgerService } from '../ledger/ledger.service';

const pct = z.union([z.string(), z.number()]).transform((v) => String(v).trim().replace(',', '.')).refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) <= 100, 'Pay 0–100 arasında olmalı');
const CreateDto = z.object({ businessId: uuid, name: z.string().trim().min(2).max(80), sharePct: pct.nullable().optional(), note: z.string().trim().max(300).optional() });
const PatchDto = z.object({ name: z.string().trim().min(2).max(80).optional(), sharePct: pct.nullable().optional(), note: z.string().trim().max(300).nullable().optional(), active: z.boolean().optional() });
const MoveDto = z.object({
  type: z.enum(core.PARTNER_MOVES),
  date: isoDate,
  amount,
  accountId: uuid.optional(),
  /** Ortak adına ödemede ödeme yapılan üçüncü kişi; ortağın şirket adına ödemesinde borcu kapatılan tedarikçi (cari) */
  counterpartyId: uuid.optional(),
  /** Ortağın şirket adına ödemesi: GİDER/MALİYET kalemi (şirketin gerçek gideri) veya TEDARİKÇİ borcu */
  target: z.enum(['EXPENSE', 'COST', 'PAYABLE']).optional(),
  category: z.string().trim().min(2).max(60).optional(),
  branchId: uuid.optional(),
  idempotencyKey: z.string().min(8).max(80),
});
const ReportQuery = z.object({
  from: isoDate,
  to: isoDate,
  grain: z.enum(['day', 'month', 'year']).default('month'),
  businessId: uuid.optional(),
  partnerId: uuid.optional(),
});

export const PARTNER_MOVE_LABEL: Record<core.PartnerMove, string> = {
  PARTNER_CAPITAL: 'Sermaye girişi',
  PARTNER_DEPOSIT: 'Şirkete para yatırma',
  PARTNER_WITHDRAWAL: 'Şirketten para çekişi',
  PROFIT_DISTRIBUTION: 'Kâr dağıtımı kararı',
  PARTNER_DEBT_REPAYMENT: 'Ortağa borç geri ödemesi',
  PAID_FOR_PARTNER: 'Ortak adına üçüncü kişiye ödeme',
  PARTNER_PAID_FOR_COMPANY: 'Ortağın şirket adına ödemesi',
  EXPENSE_REIMBURSEMENT: 'Ortağa masraf iadesi',
  PARTNER_ADVANCE: 'Ortağa avans',
  DIVIDEND_PAYMENT: 'Kâr payı ödemesi',
};
const FLOW_LABEL: Record<core.PartnerCashFlow, string> = { OUT_DIRECT: 'Ortağa doğrudan ödeme', OUT_THIRD_PARTY: 'Ortak adına üçüncü kişiye', IN: 'Ortaktan gelen', NONE: 'Nakit hareketi yok' };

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
        moveTypes: core.PARTNER_MOVES.map((id) => ({ id, label: PARTNER_MOVE_LABEL[id], needsAccount: needsAccount(id), flow: core.PARTNER_MOVE_FLOW[id], flowLabel: FLOW_LABEL[core.PARTNER_MOVE_FLOW[id]] })),
      };
    });
  }

  /**
   * Paket 09.17: hangi şirketten hangi ortağa ne kadar para çıktı (gün/ay/yıl/özel aralık). Ortağa doğrudan ödemeler ile
   * ortak adına üçüncü kişilere ödemeler ayrı; ortaktan gelen para ayrı. Tutar kasa/banka satırlarından (gerçekleşen nakit);
   * ters kayıtlar düşülür. Ortak cari bakiyesi ve faaliyet gideri ayrı alanlardır. Hassas veri: "Ortaklar ve sermaye" izni.
   */
  @CenterStaff()
  @RequirePermission('partners')
  @Get('rapor')
  report(@Auth() ctx: AuthContext, @Query() q: unknown) {
    const f = ReportQuery.parse(q);
    if (f.to < f.from) throw new DomainError('Bitiş tarihi başlangıçtan önce olamaz', 'RANGE');
    if (core.daysBetween(f.from, f.to) > 3660) throw new DomainError('En fazla 10 yıllık aralık seçilebilir', 'RANGE');
    return this.db.tx(ctx, async (tx) => {
      const partners = (await tx.partner.findMany({ where: { ...(f.businessId ? { businessId: f.businessId } : {}), ...(f.partnerId ? { id: f.partnerId } : {}) } })).filter((p) => canSeeBusiness(ctx.scope, p.businessId));
      const rows = await flowRows(tx, partners.map((p) => p.id), f.from, f.to);
      const businesses = new Map((await tx.business.findMany({ where: { id: { in: [...new Set(partners.map((p) => p.businessId))] } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
      const key = (d: string) => (f.grain === 'day' ? d : f.grain === 'month' ? d.slice(0, 7) : d.slice(0, 4));
      const zero = () => ({ direct: core.money(0), thirdParty: core.money(0), inflow: core.money(0), expense: core.money(0) });
      const add = (t: ReturnType<typeof zero>, r: FlowRow) => {
        const flow = core.PARTNER_MOVE_FLOW[r.type as core.PartnerMove];
        if (flow === 'OUT_DIRECT') t.direct = t.direct.plus(r.cashOut);
        if (flow === 'OUT_THIRD_PARTY') t.thirdParty = t.thirdParty.plus(r.cashOut);
        if (flow === 'IN') t.inflow = t.inflow.minus(r.cashOut);
        t.expense = t.expense.plus(r.expense);
      };
      const fmt = (t: ReturnType<typeof zero>) => ({ toPartnerDirect: t.direct.toFixed(2), onBehalfThirdParty: t.thirdParty.toFixed(2), totalOut: t.direct.plus(t.thirdParty).toFixed(2), fromPartner: t.inflow.toFixed(2), netCashOut: t.direct.plus(t.thirdParty).minus(t.inflow).toFixed(2), expenseRecognized: t.expense.toFixed(2) });
      const bal = await balances(tx, partners.map((p) => p.id));
      const byPartner = partners.map((p) => {
        const t = zero();
        const series = new Map<string, ReturnType<typeof zero>>();
        for (const r of rows.filter((x) => x.partnerId === p.id)) {
          add(t, r);
          const k = key(r.date);
          const s = series.get(k) ?? zero();
          add(s, r);
          series.set(k, s);
        }
        return { partnerId: p.id, name: p.name, businessId: p.businessId, business: businesses.get(p.businessId) ?? null, ...fmt(t), currentBalance: (bal.get(p.id)?.current ?? core.money(0)).toFixed(2), series: [...series.entries()].sort().map(([period, s]) => ({ period, ...fmt(s) })) };
      });
      const total = zero();
      for (const r of rows) add(total, r);
      return { from: f.from, to: f.to, grain: f.grain, totals: fmt(total), rows: byPartner.filter((r) => r.series.length || !core.money(r.currentBalance).isZero()) };
    });
  }

  /** Paket 09.17: finans paneli kartı (yalnız "Ortaklar ve sermaye" izni olan kullanıcı). Ad ve ayrıntı içermez. */
  @CenterStaff()
  @RequirePermission('partners')
  @Get('ozet')
  summary(@Auth() ctx: AuthContext, @Query() q: unknown) {
    const f = z.object({ from: isoDate, to: isoDate, businessId: uuid.optional() }).parse(q);
    return this.db.tx(ctx, async (tx) => {
      const partners = (await tx.partner.findMany({ where: f.businessId ? { businessId: f.businessId } : {}, select: { id: true, businessId: true } })).filter((p) => canSeeBusiness(ctx.scope, p.businessId));
      const rows = await flowRows(tx, partners.map((p) => p.id), f.from, f.to);
      let out = core.money(0);
      let inflow = core.money(0);
      for (const r of rows) {
        const flow = core.PARTNER_MOVE_FLOW[r.type as core.PartnerMove];
        if (flow === 'OUT_DIRECT' || flow === 'OUT_THIRD_PARTY') out = out.plus(r.cashOut);
        if (flow === 'IN') inflow = inflow.minus(r.cashOut);
      }
      return { from: f.from, to: f.to, partners: partners.length, paidToPartners: out.toFixed(2), receivedFromPartners: inflow.toFixed(2), netCashOut: out.minus(inflow).toFixed(2) };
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
      const cps = new Map((await tx.counterparty.findMany({ where: { id: { in: js.map((j) => j.counterpartyId).filter(Boolean) as string[] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      return {
        ...view(p, bal),
        moves: js.map((j) => {
          const cash = j.lines.find((l) => l.moneyAccountId);
          const amt = j.lines.filter((l) => core.money(l.amount.toString()).gt(0)).reduce((s, l) => s.plus(l.amount.toString()), core.money(0));
          const flow = core.PARTNER_MOVE_FLOW[j.type as core.PartnerMove] ?? 'NONE';
          return { journalId: j.id, date: fmtDate(j.date), type: j.type, label: PARTNER_MOVE_LABEL[j.type as core.PartnerMove] ?? (j.reversalOfId ? 'Ters kayıt' : j.type), flow, flowLabel: FLOW_LABEL[flow], amount: amt.toFixed(2), accountId: cash?.moneyAccountId ?? null, counterparty: j.counterpartyId ? (cps.get(j.counterpartyId) ?? null) : null, expenseCategory: j.lines.find((l) => l.kind === 'OPEX' || l.kind === 'COGS')?.category ?? null, reversed: !!j.reversedById, isReversal: !!j.reversalOfId };
        }),
        byType: core.PARTNER_MOVES.map((t) => {
          const own = js.filter((j) => j.type === t && !j.reversedById && !j.reversalOfId);
          const total = own.reduce((s, j) => s.plus(j.lines.filter((l) => core.money(l.amount.toString()).gt(0)).reduce((x, l) => x.plus(l.amount.toString()), core.money(0))), core.money(0));
          return { type: t, label: PARTNER_MOVE_LABEL[t], flow: core.PARTNER_MOVE_FLOW[t], count: own.length, total: total.toFixed(2) };
        }).filter((x) => x.count),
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
      if (needsAccount(dto.type)) {
        if (!dto.accountId) throw new DomainError('Kasa veya banka hesabını seçin', 'ACCOUNT_REQUIRED');
        const a = await tx.moneyAccount.findUnique({ where: { id: dto.accountId } });
        if (!a || (a.kind !== 'CASH' && a.kind !== 'BANK')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
        if (a.businessId !== p.businessId) throw new DomainError('Ortak hareketi ortağın bağlı olduğu işletmenin hesabıyla yapılır', 'PARTNER_CROSS_BUSINESS');
        if (a.informal) throw new DomainError('Ortak hareketi belgesiz kasadan yapılamaz', 'INFORMAL_NOT_ALLOWED');
        acc = { key: a.id, kind: a.kind };
      } else if (dto.accountId) {
        throw new DomainError(dto.type === 'PROFIT_DISTRIBUTION' ? 'Kâr dağıtımı kararı para hareketi değildir; ödeme ayrıca "Kâr payı ödemesi" ile girilir' : 'Ortağın şirket adına ödemesinde şirket kasası değişmez; hesap seçilmez', 'NO_ACCOUNT');
      }
      let target: Parameters<typeof core.partnerMove>[0]['target'] = null;
      let counterpartyId: string | null = null;
      if (dto.type === 'PARTNER_PAID_FOR_COMPANY') {
        if (!dto.target) throw new DomainError('Ortağın ne ödediğini seçin: gider, maliyet veya tedarikçi borcu', 'TARGET_REQUIRED');
        if (dto.target === 'PAYABLE') {
          if (!dto.counterpartyId) throw new DomainError('Borcu kapatılan tedarikçiyi seçin', 'COUNTERPARTY_REQUIRED');
          counterpartyId = await this.checkCounterparty(tx, dto.counterpartyId);
          target = { kind: 'PAYABLE' };
        } else {
          if (!dto.category) throw new DomainError('Gider veya maliyet kalemini seçin', 'CATEGORY_REQUIRED');
          const want = normalizeName(dto.category);
          const cat = (await tx.expenseCategory.findMany({ where: { active: true } })).find((c) => normalizeName(c.name) === want);
          if (!cat) throw new DomainError(`"${dto.category}" kalemi listede yok`, 'UNKNOWN_CATEGORY');
          const kind = dto.target === 'COST' ? 'COGS' : 'OPEX';
          if (cat.kind !== kind) throw new DomainError(kind === 'COGS' ? 'Maliyet (SMM) kalemi seçin' : 'Gider kalemi seçin', 'CATEGORY_KIND');
          if (dto.branchId && !inScope(ctx.scope, p.businessId, dto.branchId)) throw new DomainError('Kapsam dışı şube', 'OUT_OF_SCOPE', 403);
          target = { kind, category: cat.name, branchId: dto.branchId ?? null };
          if (dto.counterpartyId) counterpartyId = await this.checkCounterparty(tx, dto.counterpartyId);
        }
      } else if (dto.target || dto.category || dto.branchId) {
        throw new DomainError('Gider/maliyet seçimi yalnız "Ortağın şirket adına ödemesi" için', 'TARGET_NOT_ALLOWED');
      } else if (dto.counterpartyId) {
        if (dto.type !== 'PAID_FOR_PARTNER') throw new DomainError('Üçüncü kişi yalnız "Ortak adına üçüncü kişiye ödeme" için seçilir', 'COUNTERPARTY_NOT_ALLOWED');
        counterpartyId = await this.checkCounterparty(tx, dto.counterpartyId);
      }
      const draft = core.partnerMove({ type: dto.type, businessId: p.businessId, date: dto.date, amount: dto.amount, moneyAccount: acc, target });
      if (target && target.kind === 'PAYABLE') draft.lines = draft.lines.map((l) => (l.kind === 'PAYABLE' ? { ...l, counterpartyId } : l));
      const r = await this.ledger.post(tx, ctx, draft, { idempotencyKey: `partner:${dto.idempotencyKey}`, partnerId: p.id, memo: PARTNER_MOVE_LABEL[dto.type], allocation: 'CENTER', invoiceless: dto.type !== 'PARTNER_PAID_FOR_COMPANY', counterpartyId });
      if (r.created) await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'partner.move', entity: 'journal', entityId: r.id, data: { partnerId: p.id, type: dto.type } } });
      return r;
    });
  }

  private async checkCounterparty(tx: Tx, id: string) {
    const c = await tx.counterparty.findUnique({ where: { id }, select: { id: true, active: true } });
    if (!c || !c.active) throw new DomainError('Cari bulunamadı veya pasif', 'INVALID_REFERENCE');
    return c.id;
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

const needsAccount = (t: core.PartnerMove) => t !== 'PROFIT_DISTRIBUTION' && t !== 'PARTNER_PAID_FOR_COMPANY';

interface FlowRow {
  partnerId: string;
  type: string;
  date: string;
  /** Kasa/banka çıkışı + (giriş −); ters kayıt dahil net */
  cashOut: core.Decimal;
  /** Şirket adına ödemede tanınan gider/maliyet */
  expense: core.Decimal;
}

/** Ortak kayıtlarının nakit ve gider etkisi (ters kayıt asıl türüyle düşülür) */
async function flowRows(tx: Tx, ids: string[], from: string, to: string): Promise<FlowRow[]> {
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<{ partnerId: string; type: string; date: Date; cash: core.Decimal; expense: core.Decimal }[]>`
    SELECT j."partnerId", COALESCE(o.type, j.type) AS type, j.date,
      COALESCE(SUM(l.amount) FILTER (WHERE l.kind IN ('CASH','BANK')), 0) AS cash,
      COALESCE(SUM(l.amount) FILTER (WHERE l.kind IN ('OPEX','COGS')), 0) AS expense
    FROM journal j JOIN journal_line l ON l."journalId" = j.id
    LEFT JOIN journal o ON o.id = j."reversalOfId"
    WHERE j."partnerId" = ANY(${ids}::uuid[]) AND j.date BETWEEN ${from}::date AND ${to}::date
    GROUP BY j.id, o.type`;
  return rows.map((r) => ({ partnerId: r.partnerId, type: r.type, date: fmtDate(r.date)!, cashOut: core.money(r.cash.toString()).neg(), expense: core.money(r.expense.toString()) }));
}

async function assertShares(tx: Tx, businessId: string, exceptId: string | null, share: string | null) {
  if (share === null) return;
  const others = await tx.partner.findMany({ where: { businessId, active: true, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { sharePct: true } });
  const total = others.reduce((s, o) => s.plus(o.sharePct?.toString() ?? 0), core.money(share));
  if (total.gt(100)) throw new DomainError(`Ortaklık payları toplamı %100'ü aşamaz (şu an %${total.toFixed(2)})`, 'SHARE_TOTAL');
}
