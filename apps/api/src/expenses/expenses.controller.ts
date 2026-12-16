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
import { openLines } from '../counterparties/counterparties.controller';

const PAYROLL = 'Personel maaşı';
const CashGroupEnum = z.enum(core.CASH_GROUPS);
const CategoryDto = z.object({ name: z.string().trim().min(2, 'Kalem adı en az 2 karakter').max(60), kind: z.enum(['OPEX', 'COGS']).optional(), cashGroup: CashGroupEnum.optional(), parentId: uuid.nullable().optional() }).refine((d) => d.kind || d.parentId, { message: 'Gider veya maliyet türünü seçin', path: ['kind'] });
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
  cardKind: z.enum(['GENERAL', 'SUBSCRIPTION', 'CONTRACT']).optional(),
  contractNo: z.string().trim().max(60).nullable().optional(),
  contractEnd: isoDate.nullable().optional(),
  responsible: z.string().trim().max(80).nullable().optional(),
  invoiceDay: z.number().int().min(1, 'Gün 1–28 olmalı').max(28, 'Gün 1–28 olmalı').nullable().optional(),
  defaultAccountId: uuid.nullable().optional(),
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
    /** Fatura numarası (cari ekstresinde görünür) */
    documentNo: z.string().trim().max(40).optional(),
  })
  .superRefine((v, c) => {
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
        items: list.map((c) => ({ id: c.id, name: c.name, kind: c.kind, cashGroup: c.cashGroup, active: c.active, parentId: c.parentId, parent: c.parentId ? (list.find((p) => p.id === c.parentId)?.name ?? null) : null })),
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
      // Alt kalem: türü ve başlığı üst kalemden alır (tek seviye)
      const parent = dto.parentId ? await tx.expenseCategory.findUnique({ where: { id: dto.parentId } }) : null;
      if (dto.parentId && (!parent || !parent.active)) throw new DomainError('Üst kalem bulunamadı veya pasif', 'INVALID_REFERENCE');
      if (parent?.parentId) throw new DomainError('Alt kalemin altına kalem açılamaz; üst kalemi seçin', 'NESTED_CATEGORY');
      if (parent?.name === PAYROLL) throw new DomainError('Personel maaşı kalemine alt kalem açılmaz', 'LOCKED');
      const kind = parent?.kind ?? dto.kind!;
      const c = await tx.expenseCategory.create({ data: { tenantId: ctx.tenantId, name: dto.name, kind, parentId: parent?.id ?? null, cashGroup: parent?.cashGroup ?? dto.cashGroup ?? core.suggestCashGroup(dto.name, kind) } });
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
      if (c.parentId && dto.cashGroup !== undefined) throw new DomainError('Alt kalemin başlığı üst kalemden gelir; üst kalemin başlığını değiştirin', 'SUB_CATEGORY_GROUP');
      await tx.expenseCategory.update({ where: { id }, data: dto });
      // Üst kalemin başlığı değişince alt kalemler de aynı başlığa geçer
      if (dto.cashGroup !== undefined) await tx.expenseCategory.updateMany({ where: { parentId: id }, data: { cashGroup: dto.cashGroup } });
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
    if (v.defaultAccountId) {
      const a = await tx.moneyAccount.findUnique({ where: { id: v.defaultAccountId } });
      if (!a || !a.active || (a.kind !== 'BANK' && a.kind !== 'CASH')) throw new DomainError('Varsayılan hesap etkin bir kasa veya banka olmalı', 'ACCOUNT_KIND');
      if (a.businessId !== v.businessId) throw new DomainError(`${a.name} bu işletmenin hesabı değil`, 'ACCOUNT_BUSINESS');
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
      categoryId: c.categoryId, category: cats.get(c.categoryId)?.name ?? '—', kind: cats.get(c.categoryId)?.kind ?? 'OPEX', heading: cats.get(c.categoryId)?.cashGroup ?? 'OTHER',
      counterpartyId: c.counterpartyId, counterparty: c.counterpartyId ? (cps.get(c.counterpartyId) ?? null) : null,
      intervalMonths: c.intervalMonths, dueDay: c.dueDay, amountMode: c.amountMode, amount: c.amount?.toFixed(2) ?? null,
      startMonth: c.startMonth, endMonth: c.endMonth, note: c.note, active: c.active,
      cardKind: c.cardKind, contractNo: c.contractNo, contractEnd: fmtDate(c.contractEnd), responsible: c.responsible, invoiceDay: c.invoiceDay, defaultAccountId: c.defaultAccountId,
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
          cardKind: dto.cardKind ?? 'GENERAL', contractNo: dto.contractNo ?? null, contractEnd: dto.contractEnd ? new Date(`${dto.contractEnd}T00:00:00Z`) : null, responsible: dto.responsible ?? null, invoiceDay: dto.invoiceDay ?? null, defaultAccountId: dto.defaultAccountId ?? null,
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
      if (dto.businessId !== undefined || dto.branchId !== undefined || dto.categoryId !== undefined || dto.counterpartyId !== undefined || dto.defaultAccountId !== undefined) {
        await this.validateCard(tx, ctx, { businessId: merged.businessId, branchId: merged.branchId, categoryId: merged.categoryId, counterpartyId: merged.counterpartyId, defaultAccountId: merged.defaultAccountId });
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
          cardKind: dto.cardKind, contractNo: dto.contractNo, contractEnd: dto.contractEnd === undefined ? undefined : dto.contractEnd ? new Date(`${dto.contractEnd}T00:00:00Z`) : null,
          responsible: dto.responsible, invoiceDay: dto.invoiceDay, defaultAccountId: dto.defaultAccountId,
        },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'recurring_expense.update', entity: 'recurring_expense', entityId: id, data: dto as Prisma.InputJsonValue } });
      return { ok: true };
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
          const variance = rec && exp.value ? core.money(rec.amount).minus(exp.value) : null;
          const variancePct = variance && !core.money(exp.value!).isZero() ? variance.div(exp.value!).times(100).toDecimalPlaces(1).toFixed(1) : null;
          return { card: this.view(c, cats, cps), period: m, dueDate, status: core.occurrenceStatus(dueDate, today, !!rec), expected: exp, recorded: rec, variance: variance?.toFixed(2) ?? null, variancePct };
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
          dueSoon: list.filter((i) => i.status === 'DUE_SOON').length,
          recordedAmount: sum(list.map((i) => i.recorded?.amount)),
          /** Kaydedilmemiş kalemlerin beklenen tutarı (tahmin) */
          pendingExpected: sum(list.filter((i) => !i.recorded).map((i) => i.expected.value)),
          pendingUnknown: list.filter((i) => !i.recorded && !i.expected.value).length,
        },
      };
    });
  }

  /**
   * Kart ve hareket görünümü: her kartın bu ay, geçen ay, son 3 ay ortalaması, 12 aylık seri;
   * tahakkuk eden (gider), ödenen ve kalan (vadeli kayıtların açık borcu, cari ve işletme bazında FIFO).
   */
  @CenterStaff()
  @Get('masraf-kartlari/analiz')
  analysis(@Auth() ctx: AuthContext, @Query() query: unknown) {
    const today = core.todayInTz();
    const q = z.object({ month: month.optional(), businessId: uuid.optional(), branchId: uuid.optional() }).parse(query);
    const m = q.month ?? today.slice(0, 7);
    const months = Array.from({ length: 12 }, (_, i) => core.addMonths(m, i - 11));
    return this.db.tx(ctx, async (tx) => {
      const cards = (await tx.recurringExpense.findMany({ where: { ...(q.businessId ? { businessId: q.businessId } : {}), ...(q.branchId ? { branchId: q.branchId } : {}) }, orderBy: { name: 'asc' } })).filter((c) => inScope(ctx.scope, c.businessId, c.branchId));
      const { cats, cps } = await this.lookups(tx);
      const ids = cards.map((c) => c.id);
      const rows = ids.length
        ? await tx.$queryRaw<{ id: string; cardId: string; period: string; date: Date; businessId: string; documentNo: string | null; amount: Prisma.Decimal; paid: Prisma.Decimal; payable: Prisma.Decimal }[]>`
            SELECT j.id, j."recurringExpenseId" AS "cardId", j."recurringPeriod" AS period, j.date, j."businessId", j."documentNo",
              COALESCE(SUM(l.amount) FILTER (WHERE l.kind IN ('OPEX','COGS')), 0) AS amount,
              COALESCE(-SUM(l.amount) FILTER (WHERE l.kind IN ('CASH','BANK')), 0) AS paid,
              COALESCE(-SUM(l.amount) FILTER (WHERE l.kind = 'PAYABLE'), 0) AS payable
            FROM journal j JOIN journal_line l ON l."tenantId" = j."tenantId" AND l."journalId" = j.id
            WHERE j."recurringExpenseId" = ANY(${ids}::uuid[]) AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
              AND j."recurringPeriod" >= ${months[0]} AND j."recurringPeriod" <= ${m}
            GROUP BY j.id ORDER BY j.date DESC`
        : [];
      // Vadeli kayıtların kalan borcu: ilgili işletme + cari grubunda FIFO; ödeme en eski kaleme mahsup edilir
      const accruedIds = new Set(rows.filter((r) => r.payable.gt(0)).map((r) => r.id));
      const remaining = new Map<string, Prisma.Decimal>();
      if (accruedIds.size) {
        const lines = (await openLines(tx, ctx, today)).filter((l) => l.kind === 'PAYABLE');
        const groups = new Map<string, typeof lines>();
        for (const l of lines) groups.set(`${l.businessId}|${l.counterpartyId ?? ''}`, [...(groups.get(`${l.businessId}|${l.counterpartyId ?? ''}`) ?? []), l]);
        for (const g of groups.values()) {
          if (!g.some((l) => accruedIds.has(l.journalId))) continue;
          const qd = core.openQueue(g.map((l) => ({ date: fmtDate(l.date)!, dueDate: fmtDate(l.dueDate), amount: l.amount.neg().toString(), ref: l.journalId })), today);
          for (const it of qd.items) if (it.ref && accruedIds.has(it.ref)) remaining.set(it.ref, (remaining.get(it.ref) ?? new Prisma.Decimal(0)).plus(it.rest.toString()));
        }
      }
      const rem = (id: string) => remaining.get(id) ?? new Prisma.Decimal(0);
      const sumOf = (xs: Prisma.Decimal[]) => xs.reduce((a, b) => a.plus(b), new Prisma.Decimal(0));
      const byCard = new Map<string, typeof rows>();
      for (const r of rows) byCard.set(r.cardId, [...(byCard.get(r.cardId) ?? []), r]);
      const cardOut = cards.map((c) => {
        const own = byCard.get(c.id) ?? [];
        const at = (mm: string) => own.filter((r) => r.period === mm);
        const amt = (mm: string) => (at(mm).length ? sumOf(at(mm).map((r) => r.amount)) : null);
        const last3 = [1, 2, 3].map((i) => amt(core.addMonths(m, -i))).filter(Boolean) as Prisma.Decimal[];
        const accrued = sumOf(own.map((r) => r.amount));
        const left = sumOf(own.map((r) => rem(r.id)));
        return {
          ...this.view(c, cats, cps),
          current: amt(m)?.toFixed(2) ?? null,
          previous: amt(core.addMonths(m, -1))?.toFixed(2) ?? null,
          avg3: last3.length ? sumOf(last3).div(last3.length).toFixed(2) : null,
          avg3Months: last3.length,
          series: months.map((mm) => ({ month: mm, amount: amt(mm)?.toFixed(2) ?? null })),
          accrued: accrued.toFixed(2),
          paid: accrued.minus(left).toFixed(2),
          remaining: left.toFixed(2),
        };
      });
      const cardName = new Map(cards.map((c) => [c.id, c.name]));
      const movements = rows.map((r) => ({
        journalId: r.id, cardId: r.cardId, card: cardName.get(r.cardId) ?? '—', period: r.period, date: fmtDate(r.date), businessId: r.businessId, documentNo: r.documentNo,
        amount: r.amount.toFixed(2), mode: r.payable.gt(0) ? 'ACCRUED' : 'PAID', remaining: rem(r.id).toFixed(2),
      }));
      // İşletme ve şube kırılımı (bu ay / geçen ay)
      const units = new Map<string, { businessId: string; branchId: string | null; current: Prisma.Decimal; previous: Prisma.Decimal; remaining: Prisma.Decimal; cards: number }>();
      for (const c of cards) {
        const k = `${c.businessId}|${c.branchId ?? ''}`;
        const u = units.get(k) ?? { businessId: c.businessId, branchId: c.branchId, current: new Prisma.Decimal(0), previous: new Prisma.Decimal(0), remaining: new Prisma.Decimal(0), cards: 0 };
        const own = byCard.get(c.id) ?? [];
        u.current = u.current.plus(sumOf(own.filter((r) => r.period === m).map((r) => r.amount)));
        u.previous = u.previous.plus(sumOf(own.filter((r) => r.period === core.addMonths(m, -1)).map((r) => r.amount)));
        u.remaining = u.remaining.plus(sumOf(own.map((r) => rem(r.id))));
        u.cards += 1;
        units.set(k, u);
      }
      const tot = (f: (c: (typeof cardOut)[number]) => string | null) => sumOf(cardOut.map(f).filter(Boolean).map((x) => new Prisma.Decimal(x!))).toFixed(2);
      return {
        month: m,
        months,
        cards: cardOut,
        movements,
        units: [...units.values()].map((u) => ({ ...u, current: u.current.toFixed(2), previous: u.previous.toFixed(2), remaining: u.remaining.toFixed(2) })),
        totals: { current: tot((c) => c.current), previous: tot((c) => c.previous), accrued: tot((c) => c.accrued), paid: tot((c) => c.paid), remaining: tot((c) => c.remaining) },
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
        // Hesap seçilmezse kartın varsayılan ödeme hesabı kullanılır
        const accountId = dto.accountId ?? c.defaultAccountId;
        if (!accountId) throw new DomainError('Ödemenin yapıldığı kasa/banka hesabını seçin (kartta varsayılan hesap yok)', 'ACCOUNT_REQUIRED');
        const acc = await tx.moneyAccount.findUnique({ where: { id: accountId } });
        if (!acc || (acc.kind !== 'CASH' && acc.kind !== 'BANK')) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
        draft = core.expensePaid({ ...dim, moneyAccount: { key: acc.id, kind: acc.kind }, amount: dto.amount, kind: cat.kind, category: cat.name });
      } else {
        draft = core.expenseAccrued({ ...dim, amount: dto.amount, kind: cat.kind, category: cat.name });
      }
      const r = await this.ledger.post(tx, ctx, draft, {
        idempotencyKey: `recurring:${dto.idempotencyKey}`,
        memo: [c.name, dto.memo].filter(Boolean).join(' · ').slice(0, 300),
        allocation: (c.allocation as 'CENTER' | 'UNALLOCATED' | null) ?? undefined,
        counterpartyId: dto.mode === 'ACCRUED' ? c.counterpartyId : null,
        partyId: c.counterpartyId,
        dueDate: dto.mode === 'ACCRUED' ? (dto.dueDate ?? maxDate(core.dueDateOf(c, dto.period), dto.date)) : null,
        recurringExpenseId: c.id,
        recurringPeriod: dto.period,
        invoiceless: dto.invoiceless,
        documentNo: dto.documentNo || null,
      });
      return r;
    }
  }
}
