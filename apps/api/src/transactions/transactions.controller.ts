import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { assertApprovalLimit } from '../common/approval-limit';
import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { amount, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff } from '../auth/decorators';
import { AuthContext, canSeeInformal, hasPermission, informalFilter, inScope, scopeFilter } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { normalizeName } from '@dijitai-finans/core/import';

export const ENTRY_TYPES = [
  'CASH_SALE', // nakit/havale satış (kafe nakit, otopark günlük hasılat)
  'CARD_SALE', // kartlı satış → bekleyen POS
  'CREDIT_SALE', // vadeli satış → alacak
  'RETURN', // iade/indirim (net satıştan bir kez düşülür)
  'EXPENSE_PAID', // peşin gider
  'EXPENSE_ACCRUED', // vadeli gider (borç)
  'COST_PAID', // peşin satılan ürün/hizmet maliyeti
  'COST_ACCRUED', // vadeli maliyet
  'PAYABLE_PAYMENT', // borç ödemesi
  'RENT_ACCRUAL', // kira tahakkuku
  'COLLECTION', // alacak tahsilatı (kısmi olabilir)
  'OPENING', // açılış bakiyesi (gelir değildir)
  'OWNER_DRAW', // elden nakit çıkışı (gider değildir)
  'OWNER_CONTRIBUTION', // elden nakit girişi (gelir değildir)
] as const;

/** Alacak/borç satırı oluşturan türler: cari bağlanabilir */
const CP_TYPES: string[] = ['CASH_SALE', 'CARD_SALE', 'RETURN', 'CREDIT_SALE', 'EXPENSE_ACCRUED', 'COST_ACCRUED', 'EXPENSE_PAID', 'COST_PAID', 'PAYABLE_PAYMENT', 'RENT_ACCRUAL', 'COLLECTION'];
const LIMIT_TYPES: string[] = ['EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED', 'PAYABLE_PAYMENT', 'OWNER_DRAW'];
const DUE_TYPES: string[] = ['CREDIT_SALE', 'EXPENSE_ACCRUED', 'COST_ACCRUED', 'RENT_ACCRUAL'];

const EntryDto = z
  .object({
    type: z.enum(ENTRY_TYPES),
    idempotencyKey: z.string().min(8).max(100),
    businessId: uuid,
    branchId: uuid.nullable().optional(),
    allocation: z.enum(['CENTER', 'UNALLOCATED']).optional(),
    activityId: uuid.nullable().optional(),
    date: isoDate,
    amount,
    accountId: uuid.optional(),
    category: z.string().trim().min(2).max(60).optional(),
    memo: z.string().trim().max(300).optional(),
    leaseId: uuid.optional(),
    employeeId: uuid.optional(),
    vehicleCount: z.number().int().min(0).max(100000).optional(),
    counterpartyId: uuid.nullable().optional(),
    dueDate: isoDate.nullable().optional(),
    /** Gelir kaynağı (yönetilen liste): satış satırının kalemi olur */
    incomeSourceId: uuid.optional(),
    /** Faturasız/belgesiz hareket. Verilmezse belgesiz kasada faturasız sayılır. */
    invoiceless: z.boolean().optional(),
    /** Fatura ve irsaliye numarası (gider/maliyet kayıtlarında) */
    documentNo: z.string().trim().max(40).optional(),
    waybillNo: z.string().trim().max(40).optional(),
  })
  .superRefine((v, c) => {
    const needsAccount = ['CASH_SALE', 'CARD_SALE', 'RETURN', 'EXPENSE_PAID', 'COST_PAID', 'PAYABLE_PAYMENT', 'COLLECTION', 'OPENING', 'OWNER_DRAW', 'OWNER_CONTRIBUTION'];
    if (needsAccount.includes(v.type) && !v.accountId) c.addIssue({ code: 'custom', path: ['accountId'], message: 'Hesap seçin' });
    if (['EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED'].includes(v.type) && !v.category) c.addIssue({ code: 'custom', path: ['category'], message: 'Gider/maliyet türünü seçin' });
    if (v.type === 'CREDIT_SALE' && !v.counterpartyId) c.addIssue({ code: 'custom', path: ['counterpartyId'], message: 'Vadeli satış için müşteri (cari) seçin' });
    if (v.dueDate && v.dueDate < v.date) c.addIssue({ code: 'custom', path: ['dueDate'], message: 'Vade tarihi kayıt tarihinden önce olamaz' });
    if (v.counterpartyId && !CP_TYPES.includes(v.type)) c.addIssue({ code: 'custom', path: ['counterpartyId'], message: 'Bu işlem türü cariye bağlanmaz' });
    if (v.dueDate && !DUE_TYPES.includes(v.type)) c.addIssue({ code: 'custom', path: ['dueDate'], message: 'Vade yalnız vadeli satış, tahakkuk ve kira tahakkukunda girilir' });
    if (v.incomeSourceId && !['CASH_SALE', 'CARD_SALE', 'CREDIT_SALE'].includes(v.type)) c.addIssue({ code: 'custom', path: ['incomeSourceId'], message: 'Gelir kaynağı yalnız satış ve hasılat kayıtlarında seçilir' });
    if ((v.documentNo || v.waybillNo) && !['EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED'].includes(v.type)) c.addIssue({ code: 'custom', path: ['documentNo'], message: 'Fatura ve irsaliye numarası yalnız gider ve maliyet kayıtlarında girilir' });
    if (v.type === 'RENT_ACCRUAL' && !v.leaseId) c.addIssue({ code: 'custom', path: ['leaseId'], message: 'Kira sözleşmesi seçin' });
  });

export type EntryInput = z.infer<typeof EntryDto>;
export { EntryDto };

const ListQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  businessId: uuid.optional(),
  branchId: z.union([uuid, z.literal('none')]).optional(),
  activityId: uuid.optional(),
  accountId: uuid.optional(),
  type: z.string().max(40).optional(),
  kind: z.string().max(40).optional(),
  category: z.string().max(60).optional(),
  page: z.coerce.number().int().min(1).default(1),
});

const PAYROLL_CATEGORY = 'Personel maaşı';

@Controller('hareketler')
export class TransactionsController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query() q: unknown) {
    const f = ListQuery.parse(q);
    return this.db.tx(ctx, async (tx) => {
      const conds: Prisma.Sql[] = [scopeFilter(ctx.scope, 'l')];
      if (f.from) conds.push(Prisma.sql`l.date >= ${f.from}::date`);
      if (f.to) conds.push(Prisma.sql`l.date <= ${f.to}::date`);
      if (f.businessId) conds.push(Prisma.sql`l."businessId" = ${f.businessId}::uuid`);
      if (f.branchId === 'none') conds.push(Prisma.sql`l."branchId" IS NULL`);
      else if (f.branchId) conds.push(Prisma.sql`l."branchId" = ${f.branchId}::uuid`);
      if (f.activityId) conds.push(Prisma.sql`l."activityId" = ${f.activityId}::uuid`);
      if (f.accountId) conds.push(Prisma.sql`l."moneyAccountId" = ${f.accountId}::uuid`);
      if (f.kind) conds.push(Prisma.sql`l.kind::text = ${f.kind}`);
      if (f.category) conds.push(Prisma.sql`l.category = ${f.category}`);
      if (f.type) conds.push(Prisma.sql`j.type = ${f.type}`);
      const where = Prisma.join(conds, ' AND ');
      const pageSize = 50;
      const rows = await tx.$queryRaw<{ id: string; date: Date; type: string; memo: string | null; businessId: string; total: string; reversed: boolean; isReversal: boolean; categories: string | null; branchIds: string | null; invoiceless: boolean; counterpartyId: string | null; employeeId: string | null; partnerId: string | null; loanInstallmentId: string | null; transferId: string | null; otherBusinessId: string | null }[]>`
        SELECT j.id, j.date, j.type, j.memo, j."businessId", j.invoiceless, j."counterpartyId", j."employeeId", j."partnerId", j."loanInstallmentId", j."transferId",
          (SELECT x."counterpartyBusinessId" FROM journal_line x WHERE x."journalId" = j.id AND x."counterpartyBusinessId" IS NOT NULL LIMIT 1) AS "otherBusinessId",
          (SELECT COALESCE(SUM(x.amount),0) FROM journal_line x WHERE x."journalId" = j.id AND x.amount > 0)::text AS total,
          (j."reversedById" IS NOT NULL) AS reversed, (j."reversalOfId" IS NOT NULL) AS "isReversal",
          (SELECT string_agg(DISTINCT x.category, ', ') FROM journal_line x WHERE x."journalId" = j.id) AS categories,
          (SELECT string_agg(DISTINCT x."branchId"::text, ',') FROM journal_line x WHERE x."journalId" = j.id) AS "branchIds"
        FROM journal j
        WHERE EXISTS (SELECT 1 FROM journal_line l WHERE l."journalId" = j.id AND ${where}) AND ${informalFilter(ctx, 'j')}
        ORDER BY j.date DESC, j."createdAt" DESC
        LIMIT ${pageSize + 1} OFFSET ${(f.page - 1) * pageSize}`;
      const page = rows.slice(0, pageSize);
      const parties = await resolveParties(tx, ctx, page);
      return {
        page: f.page,
        hasMore: rows.length > pageSize,
        items: page.map(({ counterpartyId: _c, employeeId: _e, partnerId: _p, loanInstallmentId: _l, transferId: _t, otherBusinessId: _o, ...r }) => ({ ...r, memo: _e && !hasPermission(ctx, 'payroll') ? null : r.memo, date: fmtDate(r.date), branchIds: r.branchIds ? r.branchIds.split(',') : [], party: parties.get(r.id)! })),
      };
    });
  }

  @CenterStaff()
  @Get(':id')
  detail(@Auth() ctx: AuthContext, @Param('id') id: string) {
    uuid.parse(id);
    return this.db.tx(ctx, async (tx) => {
      const j = await tx.journal.findUnique({ where: { id }, include: { lines: true } });
      if (!j) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
      if (!j.lines.every((l) => inScope(ctx.scope, l.businessId, l.branchId))) throw new ForbiddenException({ message: 'Bu kaydı görme yetkiniz yok', code: 'OUT_OF_SCOPE' });
      const accounts = await tx.moneyAccount.findMany({ where: { id: { in: j.lines.map((l) => l.moneyAccountId).filter(Boolean) as string[] } } });
      if (j.partnerId && !hasPermission(ctx, 'partners')) throw new ForbiddenException({ message: 'Ortak hareketinin ayrıntısı "Ortaklar ve sermaye" izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'partners' } });
      if (accounts.some((a) => a.informal) && !canSeeInformal(ctx)) throw new ForbiddenException({ message: 'Belgesiz kasa kaydı "Belgesiz kasalar" izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'informal_cash' } });
      const importRow = j.importRowId ? await tx.importRow.findUnique({ where: { id: j.importRowId }, include: { batch: { select: { id: true, fileName: true, fileSha256: true, sourceLabel: true, createdAt: true } } } }) : null;
      const transfer = j.transferId ? await tx.transfer.findUnique({ where: { id: j.transferId } }) : null;
      const audit = await tx.auditLog.findMany({ where: { entity: 'journal', entityId: id }, orderBy: { createdAt: 'asc' } });
      const users = await tx.user.findMany({ where: { id: { in: [j.createdById, ...audit.map((a) => a.userId)].filter(Boolean) as string[] } }, select: { id: true, name: true } });
      const canSeePayroll = hasPermission(ctx, 'payroll');
      return {
        id: j.id,
        type: j.type,
        date: fmtDate(j.date),
        memo: j.employeeId && !canSeePayroll ? null : j.memo,
        idempotencyKey: j.idempotencyKey,
        createdAt: j.createdAt,
        createdBy: users.find((u) => u.id === j.createdById)?.name ?? 'Sistem',
        reversalOfId: j.reversalOfId,
        reversedById: j.reversedById,
        correctionReason: j.correctionReason,
        leaseId: j.leaseId,
        invoiceless: j.invoiceless,
        documentNo: j.documentNo,
        waybillNo: j.waybillNo,
        dueDate: fmtDate(j.dueDate),
        counterparties: await tx.counterparty.findMany({ where: { id: { in: j.lines.map((l) => l.counterpartyId).filter(Boolean) as string[] } }, select: { id: true, name: true } }),
        lines: j.lines.map((l) => ({
          id: l.id,
          kind: l.kind,
          businessId: l.businessId,
          branchId: l.branchId,
          allocation: l.allocation,
          activityId: l.activityId,
          counterpartyBusinessId: l.counterpartyBusinessId,
          counterpartyId: l.counterpartyId,
          category: l.category,
          account: accounts.find((a) => a.id === l.moneyAccountId)?.name ?? null,
          amount: l.amount.toFixed(2),
        })),
        source: importRow
          ? { kind: 'import', batchId: importRow.batch.id, fileName: importRow.batch.fileName, fileSha256: importRow.batch.fileSha256, sourceLabel: importRow.batch.sourceLabel, rowNumber: importRow.rowNumber, reference: importRow.reference }
          : transfer
            ? { kind: 'transfer', transferId: transfer.id, verificationStatus: transfer.verificationStatus }
            : { kind: 'manual' },
        history: audit.map((a) => ({ action: a.action, at: a.createdAt, by: users.find((u) => u.id === a.userId)?.name ?? 'Sistem', data: a.data })),
      };
    });
  }

  @CenterStaff()
  @Post()
  create(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = EntryDto.parse(body);
    return this.db.tx(ctx, async (tx) => {
      // F10: gider, maliyet, borç ödemesi ve elden çıkış onay limitine tabidir (limit yoksa sınırsız)
      if (LIMIT_TYPES.includes(dto.type)) await assertApprovalLimit(tx, ctx, dto.amount, 'Bu kayıt');
      return this.createEntry(tx, ctx, dto);
    });
  }

  async createEntry(tx: Tx, ctx: AuthContext, dto: z.infer<typeof EntryDto>) {
    if (!inScope(ctx.scope, dto.businessId, dto.branchId)) throw new ForbiddenException({ message: 'Bu işletme/şube için kayıt yetkiniz yok', code: 'OUT_OF_SCOPE' });
    if (dto.branchId) {
      // Şube, kayıt tarihinde bu işletmeye bağlı olmalı
      const a = await tx.$queryRaw<{ businessId: string }[]>`
        SELECT "businessId" FROM branch_assignment WHERE "branchId" = ${dto.branchId}::uuid
          AND "validFrom" <= ${dto.date}::date AND ("validTo" IS NULL OR "validTo" >= ${dto.date}::date)`;
      if (a[0]?.businessId !== dto.businessId) throw new DomainError('Şube bu tarihte seçilen işletmeye bağlı değil', 'BRANCH_BUSINESS');
    }
    const acc = dto.accountId ? await tx.moneyAccount.findUnique({ where: { id: dto.accountId } }) : null;
    if (dto.accountId && !acc) throw new DomainError('Hesap bulunamadı', 'INVALID_REFERENCE');
    const money = acc && (acc.kind === 'CASH' || acc.kind === 'BANK') ? { key: acc.id, kind: acc.kind as 'CASH' | 'BANK' } : null;
    const needMoney = () => {
      if (!money) throw new DomainError('Kasa veya banka hesabı seçin', 'ACCOUNT_KIND');
      return money;
    };
    const dim = { businessId: dto.businessId, branchId: dto.branchId ?? null, activityId: dto.activityId ?? null, date: dto.date };
    let memo = dto.memo ?? null;
    let draft: core.JournalDraft;
    let leaseId: string | undefined;
    let rentPeriod: string | undefined;
    let leaseCounterparty: string | null = null;
    let employeeId: string | undefined;

    if (dto.category === PAYROLL_CATEGORY || dto.employeeId) {
      if (!hasPermission(ctx, 'payroll')) throw new ForbiddenException({ message: 'Maaş kaydı bordro izni gerektirir', code: 'PERMISSION_REQUIRED' });
      if (!dto.employeeId) throw new DomainError('Maaş ödemesi için personel seçin', 'EMPLOYEE_REQUIRED');
      const e = await tx.employee.findUnique({ where: { id: dto.employeeId } });
      if (!e) throw new DomainError('Personel bulunamadı', 'INVALID_REFERENCE');
      if (e.businessId !== dto.businessId) throw new DomainError('Başka işletmenin çalışanına maaş ödenemez (pilot kuralı)', 'PAYROLL_CROSS_BUSINESS');
      employeeId = e.id;
    }

    // Gider/maliyet kalemi yönetilen listeden olmalı (ad farkları raporu bölmesin)
    if (['EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED'].includes(dto.type)) {
      const want = normalizeName(dto.category!);
      const cat = (await tx.expenseCategory.findMany({ where: { active: true } })).find((c) => normalizeName(c.name) === want);
      if (!cat) throw new DomainError(`"${dto.category}" gider kalemi listede yok. Listeden seçin; yeni kalemi merkez yöneticisi Gider kalemleri sayfasından ekler.`, 'UNKNOWN_CATEGORY');
      const isCost = dto.type.startsWith('COST');
      if (isCost && cat.kind !== 'COGS') throw new DomainError(`"${cat.name}" bir gider kalemi; maliyet (SMM) için maliyet kalemi seçin`, 'CATEGORY_KIND');
      if (!isCost && cat.kind !== 'OPEX') throw new DomainError(`"${cat.name}" bir maliyet (SMM) kalemi; gider için gider kalemi seçin`, 'CATEGORY_KIND');
      dto.category = cat.name;
    }

    // Gelen paranın kaynağı yönetilen listeden: satış satırının kalemi olur
    if (dto.incomeSourceId) {
      const src = await tx.incomeSource.findUnique({ where: { id: dto.incomeSourceId } });
      if (!src || !src.active) throw new DomainError('Gelir kaynağı bulunamadı veya pasif', 'INVALID_REFERENCE');
      dto.category = src.name;
    }

    switch (dto.type) {
      case 'OWNER_DRAW':
        draft = core.ownerDraw({ ...dim, moneyAccount: needMoney(), amount: dto.amount });
        break;
      case 'OWNER_CONTRIBUTION':
        draft = core.ownerContribution({ ...dim, moneyAccount: needMoney(), amount: dto.amount });
        break;
      case 'CASH_SALE':
        draft = core.cashSale({ ...dim, moneyAccount: needMoney(), amount: dto.amount, category: dto.category ?? 'Satış' });
        if (dto.vehicleCount !== undefined) memo = [memo, `Araç sayısı: ${dto.vehicleCount}`].filter(Boolean).join(' · ');
        break;
      case 'CARD_SALE':
        if (acc?.kind !== 'POS_PENDING') throw new DomainError('Kartlı satış için bekleyen POS hesabı seçin', 'ACCOUNT_KIND');
        draft = core.cardSale({ ...dim, posKey: acc.id, amount: dto.amount });
        if (dto.category) draft.lines = draft.lines.map((l) => (l.kind === 'REVENUE' ? { ...l, category: dto.category } : l));
        break;
      case 'CREDIT_SALE':
        draft = core.creditSale({ ...dim, amount: dto.amount, category: dto.category ?? 'Vadeli satış' });
        break;
      case 'RETURN': {
        const m = needMoney();
        draft = {
          type: 'RETURN',
          date: dto.date,
          lines: [
            { accountKey: 'CONTRA_REVENUE', kind: 'CONTRA_REVENUE', ...dim, amount: core.money(dto.amount).toFixed(2), category: dto.category ?? 'İade ve indirim' },
            { accountKey: m.key, kind: m.kind, ...dim, amount: core.money(dto.amount).neg().toFixed(2) },
          ],
        };
        break;
      }
      case 'EXPENSE_PAID':
      case 'COST_PAID':
        draft = core.expensePaid({ ...dim, moneyAccount: needMoney(), amount: dto.amount, kind: dto.type === 'COST_PAID' ? 'COGS' : 'OPEX', category: dto.category! });
        break;
      case 'EXPENSE_ACCRUED':
      case 'COST_ACCRUED':
        draft = core.expenseAccrued({ ...dim, amount: dto.amount, kind: dto.type === 'COST_ACCRUED' ? 'COGS' : 'OPEX', category: dto.category! });
        break;
      case 'PAYABLE_PAYMENT':
        draft = core.payablePayment({ ...dim, moneyAccount: needMoney(), amount: dto.amount });
        break;
      case 'RENT_ACCRUAL': {
        const lease = await tx.leaseContract.findUnique({ where: { id: dto.leaseId! } });
        if (!lease || lease.businessId !== dto.businessId) throw new DomainError('Kira sözleşmesi bu işletmeye ait değil', 'INVALID_REFERENCE');
        leaseId = lease.id;
        rentPeriod = dto.date.slice(0, 7);
        leaseCounterparty = lease.counterpartyId;
        const done = await tx.journal.findFirst({ where: { leaseId, rentPeriod, reversedById: null, reversalOfId: null }, select: { idempotencyKey: true } });
        if (done && done.idempotencyKey !== `entry:${dto.idempotencyKey}`) throw new DomainError(`Bu sözleşmenin ${rentPeriod} kirası zaten tahakkuk ettirildi. Yanlışsa kaydı ters çevirip yeniden girin.`, 'ALREADY_ACCRUED', 409);
        draft = core.rentAccrual({ ...dim, activityId: lease.activityId, amount: dto.amount });
        break;
      }
      case 'COLLECTION': {
        if (dto.leaseId) {
          const lease = await tx.leaseContract.findUnique({ where: { id: dto.leaseId } });
          if (!lease || lease.businessId !== dto.businessId) throw new DomainError('Kira sözleşmesi bu işletmeye ait değil', 'INVALID_REFERENCE');
          leaseId = lease.id;
          leaseCounterparty = lease.counterpartyId;
          dim.activityId = lease.activityId;
        }
        draft = core.collection({ ...dim, moneyAccount: needMoney(), amount: dto.amount });
        break;
      }
      case 'OPENING':
        if (!hasPermission(ctx, 'approve')) throw new ForbiddenException({ message: 'Açılış bakiyesi onay izni gerektirir', code: 'PERMISSION_REQUIRED' });
        draft = core.openingBalance({ businessId: dto.businessId, branchId: dto.branchId, date: dto.date, account: needMoney(), amount: dto.amount });
        break;
    }
    return this.ledger.post(tx, ctx, draft, { idempotencyKey: `entry:${dto.idempotencyKey}`, invoiceless: dto.invoiceless, documentNo: dto.documentNo || null, waybillNo: dto.waybillNo || null, memo, leaseId, rentPeriod, employeeId, allocation: dto.allocation, counterpartyId: dto.counterpartyId ?? leaseCounterparty, dueDate: dto.dueDate ?? null });
  }

  /** Gerekçeli düzeltme: ters kayıt oluşturur */
  @CenterStaff()
  @Post(':id/ters-kayit')
  reverse(@Auth() ctx: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    uuid.parse(id);
    const dto = z.object({ reason: z.string().trim().min(5, 'Gerekçe en az 5 karakter'), date: isoDate.optional() }).parse(body);
    return this.db.tx(ctx, (tx) => this.ledger.reverse(tx, ctx, id, dto.reason, dto.date));
  }
}

/**
 * Paket 09.16: hareketin karşı tarafı (tür + görünen ad). Personel adı bordro, ortak adı "Ortaklar ve sermaye" izni ister;
 * izin yoksa yalnız tür gösterilir. İç transferde karşı taraf yoktur (cari oluşturulmaz).
 */
export async function resolveParties(
  tx: Tx,
  ctx: AuthContext,
  rows: { id: string; counterpartyId: string | null; employeeId: string | null; partnerId: string | null; loanInstallmentId: string | null; transferId: string | null; otherBusinessId: string | null; type: string }[],
) {
  const ids = (k: 'counterpartyId' | 'employeeId' | 'partnerId' | 'otherBusinessId') => [...new Set(rows.map((r) => r[k]).filter(Boolean) as string[])];
  const cps = new Map((await tx.counterparty.findMany({ where: { id: { in: ids('counterpartyId') } }, select: { id: true, name: true, kind: true, partyClass: true } })).map((c) => [c.id, c]));
  const emps = hasPermission(ctx, 'payroll') ? new Map((await tx.employee.findMany({ where: { id: { in: ids('employeeId') } }, select: { id: true, fullName: true } })).map((e) => [e.id, e.fullName])) : new Map<string, string>();
  const parts = hasPermission(ctx, 'partners') ? new Map((await tx.partner.findMany({ where: { id: { in: ids('partnerId') } }, select: { id: true, name: true } })).map((p) => [p.id, p.name])) : new Map<string, string>();
  const bizs = new Map((await tx.business.findMany({ where: { id: { in: ids('otherBusinessId') } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
  const SALE_TYPES = ['SALE', 'CASH_SALE', 'CARD_SALE', 'CREDIT_SALE', 'COLLECTION', 'RENT_ACCRUAL', 'RETURN'];
  const out = new Map<string, { type: core.PartyType; label: string; name: string | null; id: string | null }>();
  for (const r of rows) {
    const cp = r.counterpartyId ? cps.get(r.counterpartyId) : null;
    const type = core.partyTypeOf({
      counterparty: cp ? { kind: cp.kind, class: cp.partyClass } : null,
      side: SALE_TYPES.includes(r.type) ? 'CUSTOMER' : 'SUPPLIER',
      employeeId: r.employeeId,
      partnerId: r.partnerId,
      loanId: r.loanInstallmentId ?? (r.type.startsWith('LOAN_') ? r.id : null),
      counterpartyBusinessId: r.otherBusinessId,
      internalTransfer: !!r.transferId,
    });
    const name =
      type === 'PARTNER' ? (parts.get(r.partnerId!) ?? null)
      : type === 'EMPLOYEE' ? (emps.get(r.employeeId!) ?? null)
      : type === 'GROUP_COMPANY' ? (bizs.get(r.otherBusinessId!) ?? null)
      : cp ? cp.name : null;
    const id = type === 'PARTNER' ? (parts.has(r.partnerId!) ? r.partnerId : null) : type === 'GROUP_COMPANY' ? r.otherBusinessId : cp ? cp.id : null;
    out.set(r.id, { type, label: core.PARTY_LABEL[type], name, id });
  }
  return out;
}
