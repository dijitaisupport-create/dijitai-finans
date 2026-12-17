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
}

export const DRAFT_STATUS_LABEL: Record<string, string> = { READING: 'Okunuyor', READY: 'Kontrol bekliyor', MANUAL: 'Elle doldurulacak', SUBMITTED: 'Merkeze gönderildi', DISCARDED: 'Vazgeçildi' };

/** Okunan metinden taslak alanları ve öneriler (müşteri bağlamında, yalnız mevcut başlık ve carilerden) */
export async function buildDraft(tx: Tx, text: string): Promise<{ read: core.ReceiptRead; suggestion: DraftSuggestion }> {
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
    },
  };
}

/** Okuma bitince belgeye bağlı açık taslağı doldurur (yalnız READING durumundaki taslak; gönderilmiş taslak değişmez) */
export async function fillDraftFromText(tx: Tx, documentId: string, text: string, validation?: core.ValidationResult) {
  const d = await tx.expenseDraft.findFirst({ where: { documentId, status: 'READING' } });
  if (!d) return;
  const { read, suggestion } = await buildDraft(tx, text);
  await tx.expenseDraft.update({ where: { id: d.id }, data: { status: 'READY', readResult: read as unknown as Prisma.InputJsonValue, suggestion: { ...suggestion, ...(validation ? { validation } : {}) } as unknown as Prisma.InputJsonValue, readNote: null } });
}

/** Okuma yapılamadıysa taslak elle doldurulur (neden kaydedilir) */
export async function draftToManual(tx: Tx, documentId: string, note: string) {
  await tx.expenseDraft.updateMany({ where: { documentId, status: 'READING' }, data: { status: 'MANUAL', readNote: note.slice(0, 300) } });
}
