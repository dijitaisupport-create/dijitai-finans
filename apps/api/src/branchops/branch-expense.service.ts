import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext, inScope } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { BranchCashService } from './branch-cash.service';
import { TransactionsController } from '../transactions/transactions.controller';
import { storeBranchDocument } from '../documents/doc-store';
import { AppConfig, CONFIG } from '../config';
import { BranchCtx, branchCash, branchPostingCtx, branchSetting } from './common';

export const EXPENSE_STATUS_LABEL: Record<string, string> = { PENDING: 'Onay bekliyor', APPROVED: 'Onaylandı', REJECTED: 'Reddedildi', CANCELLED: 'İptal edildi' };
const BACKDATE_DAYS = 7;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export interface SubmitInput {
  idempotencyKey: string;
  date: string;
  amount: string;
  categoryId: string;
  description: string;
  paidFrom: core.PaidFrom;
  employeeId?: string;
  docType?: core.DocType;
  /** Paket 05: belgeden taslak. DOCUMENT kaynağı hiçbir zaman kendiliğinden onaylanmaz. */
  source?: 'MANUAL' | 'DOCUMENT';
  counterpartyId?: string | null;
  documentNo?: string | null;
  /** Taslakta zaten yüklenmiş belge: masrafa bağlanır */
  existingDocumentId?: string;
}

export const DOCUMENT_DRAFT_REASON = 'Belgeden okunan taslak: merkez onayı gerekir';

/**
 * Şube masrafı ve merkez onayı. Masraf, onaylanana kadar deftere yazılmaz. Kendiliğinden onay yalnız şube ayarındaki
 * limitlerle olur (tutar, günlük toplam, belge, personel cebi, benzer belge). Defter kaydı her zaman aynı gelir/gider
 * motoruyla ve tekil anahtarla yapılır: aynı masraf ikinci kez gider oluşturmaz.
 */
@Injectable()
export class BranchExpenseService {
  private readonly entries: TransactionsController;

  constructor(
    private readonly db: PrismaService,
    ledger: LedgerService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly cashOps: BranchCashService,
  ) {
    this.entries = new TransactionsController(db, ledger);
  }

  async submit(tx: Tx, ctx: AuthContext, b: BranchCtx, d: SubmitInput, file?: Express.Multer.File) {
    const same = await tx.branchExpense.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: d.idempotencyKey } } });
    if (same) {
      if (same.createdById !== ctx.userId) throw new DomainError('İstek anahtarı çakıştı; sayfayı yenileyip tekrar deneyin', 'IDEMPOTENCY_CONFLICT', 409);
      return { id: same.id, status: same.status, autoApproved: same.autoApproved, reasons: same.approvalReason ? same.approvalReason.split('; ') : [], document: null, repeated: true };
    }
    if (d.date > b.today) throw new DomainError('İleri tarihli masraf girilemez', 'FUTURE_DATE');
    if (d.date < addDays(b.today, -BACKDATE_DAYS)) throw new DomainError(`${BACKDATE_DAYS} günden eski masraf şubeden girilemez; merkeze bildirin`, 'TOO_OLD');
    const cat = await tx.expenseCategory.findUnique({ where: { id: d.categoryId } });
    if (!cat || !cat.active || cat.kind !== 'OPEX') throw new DomainError('Gider başlığını listeden seçin', 'UNKNOWN_CATEGORY');
    if (d.paidFrom === 'EMPLOYEE') {
      const e = await tx.employee.findUnique({ where: { id: d.employeeId! } });
      if (!e || !e.active || e.branchId !== b.branchId) throw new DomainError('Masrafı ödeyen personel bu şubenin etkin personeli olmalı', 'EMPLOYEE_SCOPE');
    } else if (d.paidFrom === 'CASH' && !b.cash) throw new DomainError('Şubenin kasası tanımlı değil. Merkez yöneticisine bildirin.', 'BRANCH_CASH_MISSING');
    // Günlük kendiliğinden onay toplamı için şube bazında sıralı işlem
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`branch-expense:${b.branchId}`}))`;
    const shift = b.cash ? await tx.shift.findFirst({ where: { moneyAccountId: b.cash.id, status: 'OPEN', openedById: ctx.userId }, select: { id: true } }) : null;
    const e = await tx.branchExpense.create({
      data: { tenantId: ctx.tenantId, businessId: b.businessId, branchId: b.branchId, shiftId: shift?.id ?? null, createdById: ctx.userId, date: dateOf(d.date), amount: core.money(d.amount).toFixed(2), categoryId: cat.id, description: d.description, paidFrom: d.paidFrom, employeeId: d.paidFrom === 'EMPLOYEE' ? d.employeeId! : null, idempotencyKey: d.idempotencyKey, source: d.source ?? 'MANUAL', counterpartyId: d.counterpartyId ?? null, documentNo: d.documentNo?.trim() || null },
    });
    if (d.existingDocumentId) await tx.document.update({ where: { id: d.existingDocumentId }, data: { branchExpenseId: e.id, shiftId: shift?.id ?? undefined } });
    const doc = file ? await storeBranchDocument(tx, { tenantId: ctx.tenantId, userId: ctx.userId, businessId: b.businessId, branchId: b.branchId, branchExpenseId: e.id, userType: d.docType ?? null, ocrEnabled: this.config.OCR_ENABLED === 'on' }, file) : null;
    const today = await tx.$queryRaw<{ s: string | null }[]>`
      SELECT sum(amount)::text s FROM branch_expense WHERE "branchId" = ${b.branchId}::uuid AND date = ${d.date}::date AND status = 'APPROVED' AND "autoApproved" AND id <> ${e.id}::uuid`;
    const control = await tx.controlSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { branchAutoApprove: true } });
    const decision = core.approvalDecision({
      autoApproveEnabled: control?.branchAutoApprove ?? false,
      amount: d.amount,
      autoApproveLimit: b.setting.autoApproveLimit,
      dailyAutoLimit: b.setting.dailyAutoLimit,
      autoApprovedToday: today[0]?.s ?? '0',
      documentRequiredAbove: b.setting.documentRequiredAbove,
      hasDocument: !!doc || !!d.existingDocumentId,
      paidFrom: d.paidFrom,
      duplicateSuspect: false,
    });
    if (d.source === 'DOCUMENT') {
      // OCR sonucu merkez onayı olmadan kesin hareket oluşturmaz
      decision.auto = false;
      decision.reasons = [DOCUMENT_DRAFT_REASON, ...decision.reasons.filter((r) => r !== DOCUMENT_DRAFT_REASON)];
    }
    if (e.documentNo && e.counterpartyId) {
      const same = await tx.branchExpense.findFirst({ where: { id: { not: e.id }, businessId: e.businessId, documentNo: e.documentNo, counterpartyId: e.counterpartyId, status: { in: ['PENDING', 'APPROVED'] } }, select: { id: true } });
      if (same) {
        decision.auto = false;
        decision.reasons.push(`Aynı belge no (${e.documentNo}) ile başka şube masrafı var`);
      }
    }
    if (decision.auto) {
      const journalId = await this.post(tx, branchPostingCtx(ctx, b), e.id, b.cash!.id, cat.name);
      await tx.branchExpense.update({ where: { id: e.id }, data: { status: 'APPROVED', autoApproved: true, approvalReason: 'Şube limiti içinde kendiliğinden onaylandı', decidedAt: new Date(), journalId } });
    } else {
      await tx.branchExpense.update({ where: { id: e.id }, data: { approvalReason: decision.reasons.join('; ') } });
    }
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_expense.submit', entity: 'branch_expense', entityId: e.id, data: { auto: decision.auto, paidFrom: d.paidFrom, hasDocument: !!doc || !!d.existingDocumentId, source: d.source ?? 'MANUAL' } } });
    return { id: e.id, status: decision.auto ? 'APPROVED' : 'PENDING', autoApproved: decision.auto, reasons: decision.reasons, document: doc, repeated: false };
  }

  /** Defter kaydı: kasadan ödenen masraf gider + kasa çıkışı; personel cebinden ödenen gider + personele borç */
  private async post(tx: Tx, ctx: AuthContext, expenseId: string, cashAccountId: string | null, categoryName: string) {
    const e = await tx.branchExpense.findUniqueOrThrow({ where: { id: expenseId } });
    const docs = await tx.document.findMany({ where: { branchExpenseId: e.id, removedAt: null }, select: { id: true } });
    const emp = e.employeeId ? await tx.employee.findUnique({ where: { id: e.employeeId }, select: { fullName: true } }) : null;
    // Yalnız şube kasasından ödenen masraf kasadan çıkar. Şirket kartı, personel cebi ve veresiye gider + borçtur:
    // şube kasası değişmez (kart borcu, personele iade veya tedarikçiye ödeme ayrı ödeme kaydıyla kapanır).
    const memo =
      e.paidFrom === 'EMPLOYEE' ? `Şube masrafı (personel cebinden, iade edilecek: ${emp?.fullName ?? ''}): ${e.description}`
      : e.paidFrom === 'COMPANY_CARD' ? `Şube masrafı (şirket kartıyla): ${e.description}`
      : e.paidFrom === 'CREDIT' ? `Şube masrafı (veresiye alım): ${e.description}`
      : `Şube masrafı: ${e.description}`;
    const r = await this.entries.createEntry(tx, ctx, {
      type: e.paidFrom === 'CASH' ? 'EXPENSE_PAID' : 'EXPENSE_ACCRUED',
      idempotencyKey: `branch-expense:${e.id}`,
      businessId: e.businessId,
      branchId: e.branchId,
      date: fmtDate(e.date)!,
      amount: e.amount.toFixed(2),
      ...(e.paidFrom === 'CASH' ? { accountId: cashAccountId! } : {}),
      category: categoryName,
      memo: memo.slice(0, 300),
      ...(e.counterpartyId ? { counterpartyId: e.counterpartyId } : {}),
      // Belge no deftere yalnız cariyle birlikte yazılır: carisiz fiş numaraları (ör. 0042) farklı dükkânlarda tekrar eder
      ...(e.documentNo && e.counterpartyId ? { documentNo: e.documentNo.slice(0, 40) } : {}),
    } as Parameters<TransactionsController['createEntry']>[2]);
    if (docs.length) await tx.document.updateMany({ where: { id: { in: docs.map((x) => x.id) } }, data: { journalId: r.id } });
    return r.id;
  }

  async listForStaff(tx: Tx, userId: string, branchId: string) {
    const rows = await tx.branchExpense.findMany({ where: { createdById: userId, branchId }, orderBy: { createdAt: 'desc' }, take: 20 });
    const cats = new Map((await tx.expenseCategory.findMany({ where: { id: { in: rows.map((r) => r.categoryId) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const docs = await tx.document.findMany({ where: { branchExpenseId: { in: rows.map((r) => r.id) }, removedAt: null }, select: { branchExpenseId: true, docType: true } });
    return rows.map((r) => ({
      id: r.id,
      date: fmtDate(r.date),
      amount: r.amount.toFixed(2),
      category: cats.get(r.categoryId) ?? '—',
      description: r.description,
      paidFrom: r.paidFrom,
      status: r.status,
      statusLabel: EXPENSE_STATUS_LABEL[r.status],
      autoApproved: r.autoApproved,
      reason: r.status === 'PENDING' ? r.approvalReason : r.status === 'REJECTED' ? r.decisionNote : null,
      documents: docs.filter((d) => d.branchExpenseId === r.id).map((d) => d.docType),
      reimbursed: r.paidFrom === 'EMPLOYEE' ? r.reimbursedAmount.toFixed(2) : null,
    }));
  }

  /** Merkez listesi: kapsam içindeki şube masrafları, belgeler, okunan öneriler ve benzer belge uyarısı */
  async listForCenter(tx: Tx, ctx: AuthContext, f: { status?: string; branchId?: string; reimbursement?: boolean }) {
    const rows = await tx.branchExpense.findMany({
      where: {
        ...(f.status && f.status !== 'ALL' ? { status: f.status } : {}),
        ...(f.branchId ? { branchId: f.branchId } : {}),
        ...(f.reimbursement ? { paidFrom: 'EMPLOYEE', status: 'APPROVED' } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const visible = rows.filter((r) => inScope(ctx.scope, r.businessId, r.branchId) && (!f.reimbursement || r.reimbursedAmount.lt(r.amount)));
    const ids = visible.map((r) => r.id);
    const [cats, branches, users, emps, docs] = await Promise.all([
      tx.expenseCategory.findMany({ where: { id: { in: visible.map((r) => r.categoryId) } }, select: { id: true, name: true } }),
      tx.branch.findMany({ where: { id: { in: visible.map((r) => r.branchId) } }, select: { id: true, name: true } }),
      tx.user.findMany({ where: { id: { in: visible.flatMap((r) => [r.createdById, r.decidedById]).filter(Boolean) as string[] } }, select: { id: true, name: true } }),
      tx.employee.findMany({ where: { id: { in: visible.map((r) => r.employeeId).filter(Boolean) as string[] } }, select: { id: true, fullName: true } }),
      tx.document.findMany({ where: { branchExpenseId: { in: ids }, removedAt: null }, select: { id: true, branchExpenseId: true, docType: true, docTypeSource: true, docTypeConfidence: true, extracted: true, duplicateOfId: true, fileName: true } }),
    ]);
    const jobs = await tx.ocrJob.findMany({ where: { documentId: { in: docs.map((d) => d.id) } }, select: { documentId: true, status: true } });
    const drafts = await tx.expenseDraft.findMany({ where: { branchExpenseId: { in: ids } }, select: { branchExpenseId: true, readResult: true, suggestion: true } });
    const cps = await tx.counterparty.findMany({ where: { id: { in: visible.map((r) => r.counterpartyId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
    const name = <T extends { id: string }>(xs: T[], id: string | null, k: keyof T) => (id ? ((xs.find((x) => x.id === id)?.[k] as string | undefined) ?? '—') : null);
    return visible.map((r) => ({
      id: r.id,
      date: fmtDate(r.date),
      createdAt: r.createdAt.toISOString(),
      branchId: r.branchId,
      businessId: r.businessId,
      branch: name(branches, r.branchId, 'name'),
      amount: r.amount.toFixed(2),
      categoryId: r.categoryId,
      category: name(cats, r.categoryId, 'name'),
      description: r.description,
      paidFrom: r.paidFrom,
      employee: name(emps, r.employeeId, 'fullName'),
      createdBy: name(users, r.createdById, 'name'),
      status: r.status,
      statusLabel: EXPENSE_STATUS_LABEL[r.status],
      autoApproved: r.autoApproved,
      reasons: r.approvalReason ? r.approvalReason.split('; ') : [],
      decidedBy: name(users, r.decidedById, 'name'),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      journalId: r.journalId,
      reimbursed: r.reimbursedAmount.toFixed(2),
      remaining: r.paidFrom === 'EMPLOYEE' ? r.amount.minus(r.reimbursedAmount).toFixed(2) : null,
      source: r.source,
      documentNo: r.documentNo,
      counterpartyId: r.counterpartyId,
      counterparty: name(cps, r.counterpartyId, 'name'),
      read: (drafts.find((x) => x.branchExpenseId === r.id)?.readResult as core.ReceiptRead | null) ?? null,
      documents: docs
        .filter((d) => d.branchExpenseId === r.id)
        .map((d) => ({ id: d.id, fileName: d.fileName, docType: d.docType, source: d.docTypeSource, confidence: d.docTypeConfidence, extracted: d.extracted as core.Extracted | null, duplicateOfId: d.duplicateOfId, ocr: jobs.find((j) => j.documentId === d.id)?.status ?? null })),
    }));
  }

  private async lockOwn(tx: Tx, ctx: AuthContext, id: string) {
    await tx.$queryRaw`SELECT id FROM branch_expense WHERE id = ${id}::uuid FOR UPDATE`;
    const e = await tx.branchExpense.findUnique({ where: { id } });
    if (!e || !inScope(ctx.scope, e.businessId, e.branchId)) throw new NotFoundException({ message: 'Masraf bulunamadı', code: 'NOT_FOUND' });
    return e;
  }

  /** Merkez onayı: gider başlığı düzeltilebilir; tutar değişecekse reddedilip şubeden yeniden girilir (iz kalır) */
  async approve(ctx: AuthContext, id: string, d: { note?: string; categoryId?: string; counterpartyId?: string | null; documentNo?: string | null }) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.lockOwn(tx, ctx, id);
      if (e.status !== 'PENDING') throw new DomainError(`Bu masraf zaten sonuçlandı (${EXPENSE_STATUS_LABEL[e.status]})`, 'EXPENSE_NOT_PENDING', 409);
      const catId = d.categoryId ?? e.categoryId;
      const cat = await tx.expenseCategory.findUnique({ where: { id: catId } });
      if (!cat || !cat.active || cat.kind !== 'OPEX') throw new DomainError('Gider başlığını listeden seçin', 'UNKNOWN_CATEGORY');
      let cashId: string | null = null;
      if (e.paidFrom === 'CASH') {
        const s = await branchSetting(tx, e.branchId);
        const c = await branchCash(tx, e.branchId, e.businessId, s.cashAccountId);
        if (!c) throw new DomainError('Şubenin kasası tanımlı değil; Şube ayarlarından kasa seçin', 'BRANCH_CASH_MISSING');
        cashId = c.id;
      }
      // Merkez düzeltmesi: başlık, cari ve belge no (tutar değişecekse reddedilip yeniden girilir)
      const fix: { categoryId?: string; counterpartyId?: string | null; documentNo?: string | null } = {};
      if (catId !== e.categoryId) fix.categoryId = catId;
      if (d.counterpartyId !== undefined && d.counterpartyId !== e.counterpartyId) {
        if (d.counterpartyId) {
          const cp = await tx.counterparty.findUnique({ where: { id: d.counterpartyId } });
          if (!cp || !cp.active) throw new DomainError('Cariyi listeden seçin', 'UNKNOWN_COUNTERPARTY');
        }
        fix.counterpartyId = d.counterpartyId;
      }
      if (d.documentNo !== undefined && (d.documentNo?.trim() || null) !== e.documentNo) fix.documentNo = d.documentNo?.trim() || null;
      if (e.paidFrom === 'CREDIT' && !(fix.counterpartyId !== undefined ? fix.counterpartyId : e.counterpartyId)) throw new DomainError('Veresiye alımda borcun yazılacağı tedarikçiyi (cari) seçin', 'COUNTERPARTY_REQUIRED');
      if (Object.keys(fix).length) await tx.branchExpense.update({ where: { id }, data: fix });
      const journalId = await this.post(tx, ctx, id, cashId, cat.name);
      await tx.branchExpense.update({ where: { id }, data: { status: 'APPROVED', decidedById: ctx.userId, decidedAt: new Date(), decisionNote: d.note ?? null, journalId } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_expense.approve', entity: 'branch_expense', entityId: id, data: { categoryChanged: catId !== e.categoryId, corrected: Object.keys(fix) } } });
      // Paket 08: bu masraf yüzünden bekletilen gün sonu sayımı varsa artık kaydedilir
      await this.cashOps.settleCountsFor(tx, ctx, e.branchId, e.date);
      return { id, status: 'APPROVED', journalId };
    });
  }

  async reject(ctx: AuthContext, id: string, note: string) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.lockOwn(tx, ctx, id);
      if (e.status !== 'PENDING') throw new DomainError(`Bu masraf zaten sonuçlandı (${EXPENSE_STATUS_LABEL[e.status]})`, 'EXPENSE_NOT_PENDING', 409);
      await tx.branchExpense.update({ where: { id }, data: { status: 'REJECTED', decidedById: ctx.userId, decidedAt: new Date(), decisionNote: note } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'branch_expense.reject', entity: 'branch_expense', entityId: id, data: { note } } });
      await this.cashOps.settleCountsFor(tx, ctx, e.branchId, e.date);
      return { id, status: 'REJECTED' };
    });
  }

  /** Personel masraf iadesi ödemesi: kısmi olabilir, kalanı aşamaz; her ödeme borç ödemesi kaydıdır (gider tekrar oluşmaz) */
  async reimburse(ctx: AuthContext, id: string, d: { accountId: string; amount: string; date: string; idempotencyKey: string }) {
    return this.db.tx(ctx, async (tx) => {
      const e = await this.lockOwn(tx, ctx, id);
      if (e.paidFrom !== 'EMPLOYEE' || e.status !== 'APPROVED') throw new DomainError('Yalnız onaylanmış, personelin cebinden ödenen masraf iade edilir', 'NOT_REIMBURSABLE');
      const remaining = e.amount.minus(e.reimbursedAmount);
      const amt = core.money(d.amount);
      if (amt.gt(remaining.toString())) throw new DomainError(`İade kalan tutarı (${remaining.toFixed(2)}) aşamaz`, 'OVERPAY');
      if (d.date < fmtDate(e.date)!) throw new DomainError('İade tarihi masraf tarihinden önce olamaz', 'DATE_ORDER');
      const emp = e.employeeId ? await tx.employee.findUnique({ where: { id: e.employeeId }, select: { fullName: true } }) : null;
      const r = await this.entries.createEntry(tx, ctx, {
        type: 'PAYABLE_PAYMENT',
        idempotencyKey: `reimburse:${d.idempotencyKey}`,
        businessId: e.businessId,
        branchId: e.branchId,
        date: d.date,
        amount: amt.toFixed(2),
        accountId: d.accountId,
        memo: `Personel masraf iadesi: ${emp?.fullName ?? ''} — ${e.description}`.slice(0, 300),
      } as Parameters<TransactionsController['createEntry']>[2]);
      const dup = await tx.expenseReimbursement.findFirst({ where: { journalId: r.id } });
      if (dup) return { id, reimbursed: e.reimbursedAmount.toFixed(2), repeated: true };
      await tx.expenseReimbursement.create({ data: { tenantId: ctx.tenantId, branchExpenseId: id, journalId: r.id, amount: amt.toFixed(2), date: dateOf(d.date), createdById: ctx.userId } });
      const total = e.reimbursedAmount.plus(amt.toFixed(2));
      await tx.branchExpense.update({ where: { id }, data: { reimbursedAmount: total } });
      return { id, reimbursed: total.toFixed(2), remaining: e.amount.minus(total).toFixed(2), repeated: false };
    });
  }
}
