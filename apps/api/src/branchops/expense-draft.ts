import * as core from '@dijitai-finans/core';
import { Prisma } from '../generated/prisma/client';
import { Tx } from '../common/prisma.service';

/** Taslak önerileri: kategori, cari, ödeme kaynağı. Hepsi gerekçeli ve düzenlenebilir; eşleşme yoksa boş. */
export interface DraftSuggestion {
  amount: string | null;
  date: string | null;
  documentNo: string | null;
  description: string | null;
  category: core.CategorySuggestion | null;
  counterparty: (core.CounterpartyMatch & { name: string }) | null;
  paidFrom: 'CASH' | null;
  paidFromHint: string | null;
  /** Paket 09.3: alan doğrulaması (sarı uyarılar, kullanıcı doğrulaması gereken alanlar) */
  validation?: core.ValidationResult;
  /** Paket 09.7: ürün satırları ve satır başlık önerileri (kullanıcı değiştirebilir) */
  lines?: core.ExpenseLine[];
  /** Paket 09.7: düzenli masraf (masraf kartı) önerisi */
  card?: (core.CardSuggestion & { categoryId: string; period: string; recorded: boolean }) | null;
}

export const DRAFT_STATUS_LABEL: Record<string, string> = { READING: 'Okunuyor', READY: 'Kontrol bekliyor', MANUAL: 'Elle doldurulacak', SUBMITTED: 'Merkeze gönderildi', DISCARDED: 'Vazgeçildi' };

/** Okunan metinden taslak alanları ve öneriler (müşteri bağlamında, yalnız mevcut başlık ve carilerden) */
export async function buildDraft(tx: Tx, text: string, at?: { businessId: string; branchId: string; date: string }): Promise<{ read: core.ReceiptRead; suggestion: DraftSuggestion }> {
  const read = core.extractReceipt(text);
  const categories = await tx.expenseCategory.findMany({ where: { active: true, kind: 'OPEX' }, select: { id: true, name: true } });
  const cps = await tx.counterparty.findMany({ where: { active: true }, select: { id: true, name: true, taxId: true } });
  const history = await tx.$queryRaw<{ taxId: string; categoryId: string; count: bigint }[]>`
    SELECT c."taxId", e."categoryId", count(*) AS count FROM branch_expense e JOIN counterparty c ON c.id = e."counterpartyId"
    WHERE e.status = 'APPROVED' AND c."taxId" IS NOT NULL GROUP BY 1, 2`;
  const category = core.suggestCategory(read, text, categories, history.map((h) => ({ taxId: h.taxId, categoryId: h.categoryId, count: Number(h.count) })));
  const cp = core.matchCounterparty(read, cps);
  const pf = core.suggestPaidFrom(read.paymentMethod);
  const catName = category ? categories.find((c) => c.id === category.categoryId)?.name : null;
  // Paket 09.7: ürün satırları — aynı ürün adının önceki onaylanmış başlığı, sözcük ipuçları, yoksa belgenin başlığı
  const lineHistory = await tx.$queryRaw<{ name: string; categoryId: string }[]>`
    SELECT DISTINCT ON (lower(l.name)) l.name, l."categoryId" FROM branch_expense_line l JOIN branch_expense e ON e.id = l."expenseId"
    WHERE e.status = 'APPROVED' ORDER BY lower(l.name), e."decidedAt" DESC NULLS LAST LIMIT 2000`;
  const stockItems = await tx.stockItem.findMany({ where: { active: true }, select: { id: true, name: true } });
  const lines = core.buildExpenseLines(read.lines.value ?? [], categories, { history: lineHistory, fallbackCategoryId: category?.categoryId ?? null, stockItems });
  const card = at ? await suggestCard(tx, text, read, at) : null;
  return {
    read,
    suggestion: {
      amount: read.total.value,
      date: read.date.value,
      documentNo: read.documentNo.value,
      description: (read.vendorName.value ?? catName ?? null)?.slice(0, 120) ?? null,
      category,
      counterparty: cp ? { ...cp, name: cps.find((c) => c.id === cp.counterpartyId)!.name } : null,
      paidFrom: pf.value,
      paidFromHint: pf.hint,
      lines,
      card,
    },
  };
}

/** Paket 09.7: firma, şube, abone no, tedarikçi ve önceki eşleşmelerden masraf kartı önerisi (yalnız bu işletmenin kartları) */
async function suggestCard(tx: Tx, text: string, read: core.ReceiptRead, at: { businessId: string; branchId: string; date: string }) {
  const period = core.monthOf(at.date);
  const cards = await tx.recurringExpense.findMany({ where: { active: true, businessId: at.businessId, OR: [{ branchId: null }, { branchId: at.branchId }] } });
  if (!cards.length) return null;
  const cps = await tx.counterparty.findMany({ where: { id: { in: cards.map((c) => c.counterpartyId).filter(Boolean) as string[] } }, select: { id: true, name: true, taxId: true } });
  const done = await tx.journal.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: period, reversedById: null, reversalOfId: null }, select: { recurringExpenseId: true } });
  const waiting = await tx.branchExpense.findMany({ where: { recurringExpenseId: { in: cards.map((c) => c.id) }, recurringPeriod: period, status: { in: ['PENDING', 'APPROVED'] } }, select: { recurringExpenseId: true } });
  const prev = await tx.branchExpense.groupBy({ by: ['recurringExpenseId'], where: { recurringExpenseId: { in: cards.map((c) => c.id) }, status: 'APPROVED' }, _count: { _all: true } });
  const taken = new Set([...done, ...waiting].map((x) => x.recurringExpenseId));
  const s = core.suggestExpenseCard(
    { text, vendorName: read.vendorName.value, taxId: read.taxId.confidence >= 60 ? read.taxId.value : null, businessId: at.businessId, branchId: at.branchId },
    cards
      .filter((c) => core.isDueInMonth(c, period))
      .map((c) => {
        const cp = cps.find((x) => x.id === c.counterpartyId);
        return { id: c.id, name: c.name, businessId: c.businessId, branchId: c.branchId, categoryId: c.categoryId, contractNo: c.contractNo, counterpartyName: cp?.name ?? null, counterpartyTaxId: cp?.taxId ?? null, pendingThisPeriod: !taken.has(c.id), previousMatches: prev.find((p) => p.recurringExpenseId === c.id)?._count._all ?? 0 };
      }),
  );
  // Kartın bu ayki kaydı zaten varsa bağlanmaz: olası mükerrer masraf olarak gösterilir
  return s ? { ...s, categoryId: cards.find((c) => c.id === s.cardId)!.categoryId, period, recorded: taken.has(s.cardId) } : null;
}

/** Okuma bitince belgeye bağlı açık taslağı doldurur (yalnız READING durumundaki taslak; gönderilmiş taslak değişmez) */
export async function fillDraftFromText(tx: Tx, documentId: string, text: string, validation?: core.ValidationResult) {
  const d = await tx.expenseDraft.findFirst({ where: { documentId, status: 'READING' } });
  if (!d) return;
  const doc = await tx.document.findUnique({ where: { id: documentId }, select: { createdAt: true } });
  const { read, suggestion } = await buildDraft(tx, text, { businessId: d.businessId, branchId: d.branchId, date: (doc?.createdAt ?? new Date()).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }) });
  await tx.expenseDraft.update({ where: { id: d.id }, data: { status: 'READY', readResult: read as unknown as Prisma.InputJsonValue, suggestion: { ...suggestion, ...(validation ? { validation } : {}) } as unknown as Prisma.InputJsonValue, readNote: null } });
}

/** Okuma yapılamadıysa taslak elle doldurulur (neden kaydedilir) */
export async function draftToManual(tx: Tx, documentId: string, note: string) {
  await tx.expenseDraft.updateMany({ where: { documentId, status: 'READING' }, data: { status: 'MANUAL', readNote: note.slice(0, 300) } });
}
