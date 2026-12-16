import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { normalizeName } from '@dijitai-finans/core/import';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, month, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';

const PAYROLL = 'Personel maaşı';
const CashGroupEnum = z.enum(core.CASH_GROUPS);
const CategoryDto = z.object({ name: z.string().trim().min(2, 'Kalem adı en az 2 karakter').max(60), kind: z.enum(['OPEX', 'COGS']), cashGroup: CashGroupEnum.optional() });
const SourceDto = z.object({ name: z.string().trim().min(2, 'Kaynak adı en az 2 karakter').max(60) });
const CardBase = z.object({
  name: z.string().trim().min(2, 'Ad en az 2 karakter').max(120),
  businessId: uuid,
  branchId: uuid.nullable().optional(),
  allocation: z.enum(['CENTER', 'UNALLOCATED']).optional(),
  activityId: uuid.nullable().optional(),
  categoryId: uuid,
  counterpartyId: uuid.nullable().optional(),
  intervalMonths: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(6), z.literal(12)]).optional(),
  dueDay: z.number().int().min(1, 'Gün 1–28 olmalı').max(28, 'Gün 1–28 olmalı (her ayda bulunan gün)'),
  amountMode: z.enum(['FIXED', 'ESTIMATED']),
  amount: amount.nullable().optional(),
  startMonth: month,
  endMonth: month.nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
type CardShape = { amountMode?: string; amount?: string | null; startMonth?: string; endMonth?: string | null };
const cardRule = (v: CardShape, c: z.RefinementCtx) => {
  if (v.amountMode === 'FIXED' && !v.amount) c.addIssue({ code: 'custom', path: ['amount'], message: 'Sabit tutarlı kartta tutar girin' });
  if (v.startMonth && v.endMonth && v.endMonth < v.startMonth) c.addIssue({ code: 'custom', path: ['endMonth'], message: 'Bitiş ayı başlangıçtan önce olamaz' });
};
const CardDto = CardBase.superRefine(cardRule);
const CardUpdateDto = CardBase.partial().extend({ active: z.boolean().optional() }).superRefine(cardRule);
const RecordDto = z
  .object({
    period: month,
    date: isoDate,
    amount,
    mode: z.enum(['PAID', 'ACCRUED']),
    accountId: uuid.optional(),
    dueDate: isoDate.nullable().optional(),
    idempotencyKey: z.string().min(8).max(100),
    memo: z.string().trim().max(300).optional(),
    /** Faturasız/belgesiz ödeme (verilmezse belgesiz kasada faturasız sayılır) */
    invoiceless: z.boolean().optional(),
    /** Fatura ve irsaliye numarası */
    documentNo: z.string().trim().max(40).optional(),
    waybillNo: z.string().trim().max(40).optional(),
  })
  .superRefine((v, c) => {
    if (v.mode === 'PAID' && !v.accountId) c.addIssue({ code: 'custom', path: ['accountId'], message: 'Ödemenin yapıldığı kasa/banka hesabını seçin' });
    if (v.dueDate && v.dueDate < v.date) c.addIssue({ code: 'custom', path: ['dueDate'], message: 'Vade tarihi kayıt tarihinden önce olamaz' });
  });

export type RecordInput = z.infer<typeof RecordDto>;
export { RecordDto };
const maxDate = (a: string, b: string) => (a > b ? a : b);
type Card = Prisma.RecurringExpenseGetPayload<object>;

/** Yönetilen gider kalemleri ve masraf kartları (düzenli giderler). Patron rolüne kapalıdır. */
@Controller()
export class ExpensesController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  // ---------- Gider kalemleri ----------
  @CenterStaff()
  @Get('gider-kalemleri')
  categories(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.expenseCategory.findMany({ orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
      // Defterde kullanılmış ama listede olmayan kalemler (geçmiş veriler, aktarım): eklenmesi için gösterilir
      const used = await tx.$queryRaw<{ category: string; kind: 'OPEX' | 'COGS'; n: number }[]>`
        SELECT category, kind::text AS kind, count(*)::int AS n FROM journal_line
        WHERE kind IN ('OPEX','COGS') AND category IS NOT NULL GROUP BY category, kind`;
      const names = new Set(list.map((c) => normalizeName(c.name)));
      return {
        items: list.map((c) => ({ id: c.id, name: c.name, kind: c.kind, cashGroup: c.cashGroup, active: c.active })),
        unlisted: used.filter((u) => !names.has(normalizeName(u.category))).map((u) => ({ name: u.category, kind: u.kind, lineCount: u.n })),
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('gider-kalemleri')
  createCategory(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CategoryDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const all = await tx.expenseCategory.findMany({ select: { name: true } });
      const hit = all.find((c) => normalizeName(c.name) === normalizeName(dto.name));
      if (hit) throw new DomainError(`"${hit.name}" kalemi zaten var`, 'DUPLICATE', 409);
      const c = await tx.expenseCategory.create({ data: { tenantId: ctx.tenantId, name: dto.name, kind: dto.kind, cashGroup: dto.cashGroup ?? core.suggestCashGroup(dto.name, dto.kind) } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expense_category.create', entity: 'expense_category', entityId: c.id, data: dto } });
      return { id: c.id, name: c.name, kind: c.kind, cashGroup: c.cashGroup };
    });
  }

  /** Kalem adı değiştirilmez (geçmiş raporlar bozulmasın); yalnız pasife alınır/etkinleştirilir */
  @Roles('CENTER_ADMIN')
  @Put('gider-kalemleri/:id')
  updateCategory(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ active: z.boolean().optional(), cashGroup: CashGroupEnum.optional() }).refine((d) => d.active !== undefined || d.cashGroup !== undefined, { message: 'Değişiklik yok' }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.expenseCategory.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ message: 'Kalem bulunamadı', code: 'NOT_FOUND' });
      if (c.name === PAYROLL && dto.active === false) throw new DomainError('Personel maaşı kalemi pasife alınamaz', 'LOCKED');
      await tx.expenseCategory.update({ where: { id }, data: dto });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'expense_category.update', entity: 'expense_category', entityId: id, data: dto } });
      return { ok: true };
    });
  }

  // ---------- Gelir kaynakları ----------
  /** Gelen paranın nereden geldiği (otopark hasılatı, abonelik…). Satış satırının kalemi olur; ad değiştirilmez. */
  @CenterStaff()
  @Get('gelir-kaynaklari')
  sources(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const list = await tx.incomeSource.findMany({ orderBy: { name: 'asc' } });
      return { items: list.map((s) => ({ id: s.id, name: s.name, active: s.active })) };
    });
  }

  @Roles('CENTER_ADMIN')
  @Post('gelir-kaynaklari')
  createSource(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = SourceDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const all = await tx.incomeSource.findMany({ select: { name: true } });
      const hit = all.find((c) => normalizeName(c.name) === normalizeName(dto.name));
      if (hit) throw new DomainError(`"${hit.name}" gelir kaynağı zaten var`, 'DUPLICATE', 409);
      const s = await tx.incomeSource.create({ data: { tenantId: ctx.tenantId, name: dto.name } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'income_source.create', entity: 'income_source', entityId: s.id, data: dto } });
      return { id: s.id, name: s.name };
    });
  }

  @Roles('CENTER_ADMIN')
  @Put('gelir-kaynaklari/:id')
  updateSource(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ active: z.boolean() }).parse(body);
    return this.db.tx(ctx, async (tx) => {
      const s = await tx.incomeSource.findUnique({ where: { id } });
      if (!s) throw new NotFoundException({ message: 'Gelir kaynağı bulunamadı', code: 'NOT_FOUND' });
      await tx.incomeSource.update({ where: { id }, data: { active: dto.active } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'income_source.update', entity: 'income_source', entityId: id, data: dto } });
      return { ok: true };
    });
  }

  // ---------- Masraf kartları ----------
  private async validateCard(tx: Tx, ctx: AuthContext, v: Partial<z.infer<typeof CardBase>> & { businessId: string; categoryId: string }) {
    if (!inScope(ctx.scope, v.businessId, v.branchId)) throw new ForbiddenException({ message: 'Bu işletme/şube için yetkiniz yok', code: 'OUT_OF_SCOPE' });
    const [biz, cat] = await Promise.all([tx.business.findUnique({ where: { id: v.businessId } }), tx.expenseCategory.findUnique({ where: { id: v.categoryId } })]);
    if (!biz) throw new DomainError('İşletme bulunamadı', 'INVALID_REFERENCE');
    if (!cat || !cat.active) throw new DomainError('Gider kalemi bulunamadı veya pasif', 'INVALID_REFERENCE');
    if (cat.name === PAYROLL) throw new DomainError('Maaş ödemeleri personel kaydıyla girilir, masraf kartına bağlanmaz', 'PAYROLL_CARD');
    if (v.branchId) {
      const a = await tx.branchAssignment.findFirst({ where: { branchId: v.branchId, validTo: null } });
      if (a?.businessId !== v.businessId) throw new DomainError('Şube bu işletmeye bağlı değil', 'BRANCH_BUSINESS');
    }
    if (v.counterpartyId) {
      const cp = await tx.counterparty.findUnique({ where: { id: v.counterpartyId } });
      if (!cp || !cp.active) throw new DomainError('Cari bulunamadı veya pasif', 'INVALID_REFERENCE');
      if (cp.kind === 'CUSTOMER') throw new DomainError(`${cp.name} müşteri olarak tanımlı; masraf kartında tedarikçi seçin`, 'COUNTERPARTY_KIND');
    }
    return cat;
  }

  /** Son 3 gerçekleşen tutarın ortalaması (tahmini tutar girilmemiş kartlar için) */
  private async actuals(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, { period: string; amount: string; journalId: string; type: string; date: string }[]>();
    const rows = await tx.$queryRaw<{ cardId: string; period: string; journalId: string; type: string; date: Date; amount: Prisma.Decimal }[]>`
      SELECT j."recurringExpenseId" AS "cardId", j."recurringPeriod" AS period, j.id AS "journalId", j.type, j.date,
        (SELECT SUM(l.amount) FROM journal_line l WHERE l."journalId" = j.id AND l.kind IN ('OPEX','COGS')) AS amount
      FROM journal j
      WHERE j."recurringExpenseId" = ANY(${ids}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
      ORDER BY j."recurringPeriod" DESC`;
    const m = new Map<string, { period: string; amount: string; journalId: string; type: string; date: string }[]>();
    for (const r of rows) m.set(r.cardId, [...(m.get(r.cardId) ?? []), { period: r.period, amount: r.amount.toFixed(2), journalId: r.journalId, type: r.type, date: fmtDate(r.date)! }]);
    return m;
  }

  private expected(c: Card, hist: { amount: string }[]): { value: string | null; basis: 'FIXED' | 'ESTIMATE' | 'AVERAGE' | 'NONE' } {
    if (c.amountMode === 'FIXED') return { value: c.amount!.toFixed(2), basis: 'FIXED' };
    if (c.amount) return { value: c.amount.toFixed(2), basis: 'ESTIMATE' };
    const last = hist.slice(0, 3);
    if (!last.length) return { value: null, basis: 'NONE' };
    const avg = core.sum(last.map((h) => h.amount)).div(last.length);
    return { value: avg.toFixed(2), basis: 'AVERAGE' };
  }

  private view(c: Card, cats: Map<string, { name: string; kind: string; cashGroup: string }>, cps: Map<string, string>) {
    return {
      id: c.id, name: c.name, businessId: c.businessId, branchId: c.branchId, allocation: c.allocation, activityId: c.activityId,
      categoryId: c.categoryId, category: cats.get(c.categoryId)?.name ?? '—', kind: cats.get(c.categoryId)?.kind ?? 'OPEX', head: cats.get(c.categoryId)?.cashGroup ?? 'OTHER',
      counterpartyId: c.counterpartyId, counterparty: c.counterpartyId ? (cps.get(c.counterpartyId) ?? null) : null,
      intervalMonths: c.intervalMonths, dueDay: c.dueDay, amountMode: c.amountMode, amount: c.amount?.toFixed(2) ?? null,
      startMonth: c.startMonth, endMonth: c.endMonth, note: c.note, active: c.active,
    };
  }

  private async lookups(tx: Tx) {
    const [cats, cps] = await Promise.all([tx.expenseCategory.findMany(), tx.counterparty.findMany({ select: { id: true, name: true } })]);
    return { cats: new Map(cats.map((c) => [c.id, { name: c.name, kind: c.kind, cashGroup: c.cashGroup }])), cps: new Map(cps.map((c) => [c.id, c.name])) };
  }

  @CenterStaff()
  @Get('masraf-kartlari')
  list(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const cards = (await tx.recurringExpense.findMany({ orderBy: [{ active: 'desc' }, { name: 'asc' }] })).filter((c) => inScope(ctx.scope, c.businessId, c.branchId));
      const { cats, cps } = await this.lookups(tx);
      const hist = await this.actuals(tx, cards.map((c) => c.id));
      return cards.map((c) => {
        const h = hist.get(c.id) ?? [];
        return { ...this.view(c, cats, cps), lastRecorded: h[0] ?? null, expected: this.expected(c, h) };
      });
    });
  }

  @CenterStaff()
  @Post('masraf-kartlari')
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = CardDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      await this.validateCard(tx, ctx, dto);
      const c = await tx.recurringExpense.create({
        data: {
          tenantId: ctx.tenantId, businessId: dto.businessId, branchId: dto.branchId ?? null, allocation: dto.branchId ? null : (dto.allocation ?? 'CENTER'), activityId: dto.activityId ?? null,
          categoryId: dto.categoryId, counterpartyId: dto.counterpartyId ?? null, name: dto.name, intervalMonths: dto.intervalMonths ?? 1, dueDay: dto.dueDay,
          amountMode: dto.amountMode, amount: dto.amount ?? null, startMonth: dto.startMonth, endMonth: dto.endMonth ?? null, note: dto.note ?? null,
        },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'recurring_expense.create', entity: 'recurring_expense', entityId: c.id, data: { name: c.name, amountMode: c.amountMode, amount: c.amount?.toFixed(2) ?? null } } });
      return { id: c.id, name: c.name };
    });
  }

  @CenterStaff()
  @Put('masraf-kartlari/:id')
  update(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = CardUpdateDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.recurringExpense.findUnique({ where: { id } });
      if (!c || !inScope(ctx.scope, c.businessId, c.branchId)) throw new NotFoundException({ message: 'Masraf kartı bulunamadı', code: 'NOT_FOUND' });
      const merged = { ...c, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) } as Card & { amount: unknown };
      if (dto.businessId !== undefined || dto.branchId !== undefined || dto.categoryId !== undefined || dto.counterpartyId !== undefined) {
        await this.validateCard(tx, ctx, { businessId: merged.businessId, branchId: merged.branchId, categoryId: merged.categoryId, counterpartyId: merged.counterpartyId });
      }
      if (merged.amountMode === 'FIXED' && !merged.amount) throw new DomainError('Sabit tutarlı kartta tutar girin', 'AMOUNT_REQUIRED');
      if (merged.endMonth && merged.endMonth < merged.startMonth) throw new DomainError('Bitiş ayı başlangıçtan önce olamaz', 'MONTHS');
      const branchId = dto.branchId === undefined ? c.branchId : dto.branchId;
      await tx.recurringExpense.update({
        where: { id },
        data: {
          name: dto.name, businessId: dto.businessId, branchId: dto.branchId, allocation: branchId ? null : (dto.allocation ?? c.allocation ?? 'CENTER'), activityId: dto.activityId,
          categoryId: dto.categoryId, counterpartyId: dto.counterpartyId, intervalMonths: dto.intervalMonths, dueDay: dto.dueDay, amountMode: dto.amountMode,
          amount: dto.amount === undefined ? undefined : dto.amount, startMonth: dto.startMonth, endMonth: dto.endMonth, note: dto.note, active: dto.active,
        },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'recurring_expense.update', entity: 'recurring_expense', entityId: id, data: dto as Prisma.InputJsonValue } });
      return { ok: true };
    });
  }

  /**
   * Masraf başlıkları: tüm giderler (kartlı veya rastgele girilen) başlığa göre toplanır; bu ay (bugüne kadar) ile geçen ayın
   * aynı gün aralığı ve geçen ayın tamamı; başlık içinde kalemler ve firma/şube kırılımı. Tutarlar gider dönemine (kayıt tarihi) göredir.
   */
  @CenterStaff()
  @Get('masraf-basliklari')
  heads(@Auth() ctx: AuthContext, @Query() query: unknown) {
    const q = z.object({ month: month.optional(), businessId: uuid.optional(), branchId: uuid.optional(), today: isoDate.optional() }).parse(query);
    const today = q.today ?? core.todayInTz();
    const m = q.month ?? core.monthOf(today);
    if (m > core.monthOf(today)) throw new DomainError('Gelecek ay seçilemez', 'FUTURE_PERIOD', 422);
    const isCurrent = m === core.monthOf(today);
    const cmp = isCurrent ? core.monthToDateComparison(today) : core.fullMonthComparison(m);
    const prevFull = core.monthRange(core.addMonths(m, -1));
    return this.db.tx(ctx, async (tx) => {
      const [cats, rows] = await Promise.all([
        tx.expenseCategory.findMany({ select: { name: true, cashGroup: true, kind: true } }),
        tx.$queryRaw<{ businessId: string; branchId: string | null; category: string | null; kind: string; date: Date; amount: Prisma.Decimal }[]>`
          SELECT l."businessId", l."branchId", l.category, l.kind::text AS kind, l.date, l.amount
          FROM journal_line l
          WHERE l.kind IN ('OPEX', 'COGS') AND l.date BETWEEN ${prevFull.from}::date AND ${cmp.current.to}::date`,
      ]);
      const headOf = new Map(cats.map((c) => [c.name, c.cashGroup as core.CashGroup]));
      const within = (d: string, r: core.DateRange) => d >= r.from && d <= r.to;
      const lines = rows
        .filter((r) => inScope(ctx.scope, r.businessId, r.branchId) && (!q.businessId || r.businessId === q.businessId) && (!q.branchId || r.branchId === q.branchId))
        .map((r) => {
          const name = r.category || (r.kind === 'COGS' ? 'Maliyet' : 'Gider');
          return { ...r, name, head: headOf.get(name) ?? (r.kind === 'COGS' ? 'SUPPLY' : 'OTHER'), day: fmtDate(r.date)!, value: core.money(r.amount.toString()) };
        });
      const tot = (xs: typeof lines, r: core.DateRange) => xs.filter((x) => within(x.day, r)).reduce((a, x) => a.plus(x.value), core.money(0));
      const cmpRow = (xs: typeof lines) => {
        const c = tot(xs, cmp.current);
        const p = tot(xs, cmp.previous);
        return { current: c.toFixed(2), previous: p.toFixed(2), previousFull: tot(xs, prevFull).toFixed(2), difference: c.minus(p).toFixed(2), percent: p.isZero() ? null : core.percentChange(c, p) };
      };
      const heads = core.EXPENSE_HEADS.map((h) => {
        const xs = lines.filter((x) => x.head === h.key);
        const names = Array.from(new Set(xs.map((x) => x.name)));
        const units = Array.from(new Set(xs.map((x) => `${x.businessId}|${x.branchId ?? ''}`)));
        return {
          key: h.key,
          label: h.label,
          ...cmpRow(xs),
          items: names.map((n) => ({ name: n, ...cmpRow(xs.filter((x) => x.name === n)) })).sort((a, b) => Number(b.current) - Number(a.current) || Number(b.previous) - Number(a.previous)),
          units: units
            .map((u) => {
              const [businessId, branchId] = u.split('|');
              return { businessId, branchId: branchId || null, ...cmpRow(xs.filter((x) => x.businessId === businessId && (x.branchId ?? '') === branchId)) };
            })
            .sort((a, b) => Number(b.current) - Number(a.current)),
        };
      }).filter((h) => h.items.length);
      return { month: m, today, isCurrentMonth: isCurrent, periods: { current: cmp.current, previous: cmp.previous, previousFull: prevFull, label: cmp.label }, total: cmpRow(lines), heads };
    });
  }

  /**
   * Ayın masraf takvimi: vadesi o aya düşen kartlar, beklenen tutar (tahmin — gerçekleşmiş gider değildir),
   * kayıt durumu ve gerçekleşen tutarla fark.
   */
  @CenterStaff()
  @Get('masraf-kartlari/takvim')
  calendar(@Auth() ctx: AuthContext, @Query() query: unknown) {
    const today = core.todayInTz();
    const q = z.object({ month: month.optional(), businessId: uuid.optional() }).parse(query);
    const m = q.month ?? today.slice(0, 7);
    return this.db.tx(ctx, async (tx) => {
      const cards = (await tx.recurringExpense.findMany({ where: q.businessId ? { businessId: q.businessId } : {}, orderBy: { name: 'asc' } })).filter((c) => inScope(ctx.scope, c.businessId, c.branchId));
      const { cats, cps } = await this.lookups(tx);
      const hist = await this.actuals(tx, cards.map((c) => c.id));
      const items = cards
        .filter((c) => core.isDueInMonth(c, m))
        .map((c) => {
          const h = hist.get(c.id) ?? [];
          const rec = h.find((x) => x.period === m) ?? null;
          if (!c.active && !rec) return null;
          const exp = this.expected(c, h.filter((x) => x.period < m));
          const dueDate = core.dueDateOf(c, m);
          // Önceki dönemin gerçekleşen tutarı ve fiyat sıçraması (önceki faturaya göre %25+ ve 100 TL+ artış)
          const prev = h.find((x) => x.period < m) ?? null;
          const change = rec && prev && !core.money(prev.amount).isZero() ? core.money(rec.amount).minus(prev.amount) : null;
          const changePct = change ? change.div(prev!.amount).times(100).toDecimalPlaces(1).toFixed(1) : null;
          const priceJump = !!(change && changePct && Number(changePct) >= 25 && change.gte(100));
          const variance = rec && exp.value ? core.money(rec.amount).minus(exp.value) : null;
          const variancePct = variance && !core.money(exp.value!).isZero() ? variance.div(exp.value!).times(100).toDecimalPlaces(1).toFixed(1) : null;
          return { card: this.view(c, cats, cps), period: m, dueDate, status: core.occurrenceStatus(dueDate, today, !!rec), expected: exp, recorded: rec, variance: variance?.toFixed(2) ?? null, variancePct, previous: prev ? { period: prev.period, amount: prev.amount } : null, changePct, priceJump };
        })
        .filter(Boolean) as NonNullable<unknown>[];
      const list = items as { status: string; expected: { value: string | null }; recorded: { amount: string } | null }[];
      const sum = (xs: (string | null | undefined)[]) => core.sum(xs.filter(Boolean) as string[]).toFixed(2);
      return {
        month: m,
        today,
        items,
        totals: {
          count: list.length,
          recorded: list.filter((i) => i.recorded).length,
          overdue: list.filter((i) => i.status === 'OVERDUE').length,
          priceJumps: (items as { priceJump: boolean }[]).filter((i) => i.priceJump).length,
          dueSoon: list.filter((i) => i.status === 'DUE_SOON').length,
          recordedAmount: sum(list.map((i) => i.recorded?.amount)),
          /** Kaydedilmemiş kalemlerin beklenen tutarı (tahmin) */
          pendingExpected: sum(list.filter((i) => !i.recorded).map((i) => i.expected.value)),
          pendingUnknown: list.filter((i) => !i.recorded && !i.expected.value).length,
        },
      };
    });
  }

  /** Faturayı/ödemeyi gerçek tutarla kaydeder: peşin ödendiyse gider + nakit çıkışı, vadeliyse gider + borç (karttaki cariyle) */
  @CenterStaff()
  @Post('masraf-kartlari/:id/kaydet')
  record(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = RecordDto.parse(body);
    return this.db.tx(ctx, (tx) => this.recordCard(tx, ctx, id, dto));
  }

  async recordCard(tx: Tx, ctx: AuthContext, id: string, dto: RecordInput) {
    {
      const c = await tx.recurringExpense.findUnique({ where: { id } });
      if (!c || !inScope(ctx.scope, c.businessId, c.branchId)) throw new NotFoundException({ message: 'Masraf kartı bulunamadı', code: 'NOT_FOUND' });
      if (!c.active) throw new DomainError('Pasif masraf kartına kayıt girilemez', 'CARD_INACTIVE');
      if (!core.isDueInMonth(c, dto.period)) throw new DomainError('Bu kartın seçilen ayda ödemesi yok', 'NOT_DUE');
      const cat = await tx.expenseCategory.findUniqueOrThrow({ where: { id: c.categoryId } });
      const existing = await tx.journal.findFirst({ where: { recurringExpenseId: id, recurringPeriod: dto.period, reversedById: null, reversalOfId: null }, select: { id: true, idempotencyKey: true } });
      if (existing) {
        if (existing.idempotencyKey === `recurring:${dto.idempotencyKey}`) return { id: existing.id, created: false };
        throw new DomainError(`${c.name} için ${dto.period} dönemi zaten kaydedilmiş. Yanlışsa kaydı ters çevirip yeniden girin.`, 'ALREADY_RECORDED', 409);
      }
      if (c.branchId) {
        const a = await tx.$queryRaw<{ businessId: string }[]>`
          SELECT "businessId" FROM branch_assignment WHERE "branchId" = ${c.branchId}::uuid
            AND "validFrom" <= ${dto.date}::date AND ("validTo" IS NULL OR "validTo" >= ${dto.date}::date)`;
        if (a[0]?.businessId !== c.businessId) throw new DomainError('Şube bu tarihte kartın işletmesine bağlı değil', 'BRANCH_BUSINESS');
      }
      const dim = { businessId: c.businessId, branchId: c.branchId, activityId: c.activityId, date: dto.date };
      let draft: core.JournalDraft;
      if (dto.mode === 'PAID') {
        const acc = await tx.moneyAccount.findUnique({ where: { id: dto.accountId! } });
        if (!acc || (acc.kind !== 'CASH' && acc.kind !== 'BANK')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
        draft = core.expensePaid({ ...dim, moneyAccount: { key: acc.id, kind: acc.kind }, amount: dto.amount, kind: cat.kind, category: cat.name });
      } else {
        draft = core.expenseAccrued({ ...dim, amount: dto.amount, kind: cat.kind, category: cat.name });
      }
      const r = await this.ledger.post(tx, ctx, draft, {
        idempotencyKey: `recurring:${dto.idempotencyKey}`,
        memo: [c.name, dto.memo].filter(Boolean).join(' · ').slice(0, 300),
        documentNo: dto.documentNo || null,
        waybillNo: dto.waybillNo || null,
        allocation: (c.allocation as 'CENTER' | 'UNALLOCATED' | null) ?? undefined,
        counterpartyId: dto.mode === 'ACCRUED' ? c.counterpartyId : null,
        dueDate: dto.mode === 'ACCRUED' ? (dto.dueDate ?? maxDate(core.dueDateOf(c, dto.period), dto.date)) : null,
        recurringExpenseId: c.id,
        recurringPeriod: dto.period,
        invoiceless: dto.invoiceless,
      });
      return r;
    }
  }
}
