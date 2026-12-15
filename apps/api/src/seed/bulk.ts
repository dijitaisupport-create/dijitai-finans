import { randomUUID } from 'node:crypto';
import { assertBalanced, JournalDraft } from '@dijitai-finans/core';
import { PrismaClient, LedgerKind } from '../generated/prisma/client';

const MONEY = new Set(['CASH', 'BANK', 'POS_PENDING', 'BLOCKED']);

export interface BulkJournal {
  draft: JournalDraft;
  memo?: string;
  allocation?: 'CENTER' | 'UNALLOCATED';
  leaseId?: string;
  employeeId?: string;
  transferId?: string;
  /** Cari (RECEIVABLE/PAYABLE satırlarına) ve vade */
  counterpartyId?: string;
  dueDate?: string;
  recurringExpenseId?: string;
  recurringPeriod?: string;
  rentPeriod?: string;
  /** Faturasız/belgesiz hareket */
  invoiceless?: boolean;
  key: string;
}

/** Sentetik veri için toplu kayıt: her kayıt core.assertBalanced ile doğrulanır, DB tetikleyicileri yine çalışır */
export async function bulkPost(db: PrismaClient, tenantId: string, items: BulkJournal[], accountBranch: Map<string, string | null>) {
  const keys = new Set<string>();
  for (const it of items) {
    if (keys.has(it.key)) throw new Error(`Yinelenen sentetik anahtar: ${it.key}`);
    keys.add(it.key);
  }
  const journals: object[] = [];
  const lines: object[] = [];
  for (const it of items) {
    assertBalanced(it.draft);
    const id = randomUUID();
    const date = new Date(`${it.draft.date}T00:00:00Z`);
    journals.push({ id, tenantId, businessId: it.draft.lines[0].businessId, type: it.draft.type, date, memo: it.memo ?? null, idempotencyKey: `seed:${it.key}`, leaseId: it.leaseId ?? null, employeeId: it.employeeId ?? null, transferId: it.transferId ?? null, dueDate: it.dueDate ? new Date(`${it.dueDate}T00:00:00Z`) : null, recurringExpenseId: it.recurringExpenseId ?? null, recurringPeriod: it.recurringPeriod ?? null, rentPeriod: it.rentPeriod ?? null, invoiceless: it.invoiceless ?? false });
    for (const l of it.draft.lines) {
      const isMoney = MONEY.has(l.kind);
      const branchId = l.branchId ?? (isMoney ? accountBranch.get(l.accountKey) ?? null : null);
      lines.push({ id: randomUUID(), tenantId, journalId: id, businessId: l.businessId, date, kind: l.kind as LedgerKind, moneyAccountId: isMoney ? l.accountKey : null, branchId, activityId: l.activityId ?? null, counterpartyBusinessId: l.counterpartyBusinessId ?? null, counterpartyId: (l.kind === 'RECEIVABLE' || l.kind === 'PAYABLE') ? (l.counterpartyId ?? it.counterpartyId ?? null) : null, category: l.category ?? null, allocation: branchId ? null : (it.allocation ?? 'CENTER'), amount: l.amount });
    }
  }
  const CH = 2000;
  // Tüm satırlar tek işlemde: denge tetikleyicisi işlem sonunda (DEFERRED) çalışır
  await db.$transaction(
    async (tx) => {
      for (let i = 0; i < journals.length; i += CH) await tx.journal.createMany({ data: journals.slice(i, i + CH) as never });
      for (let i = 0; i < lines.length; i += CH * 3) await tx.journalLine.createMany({ data: lines.slice(i, i + CH * 3) as never });
    },
    { timeout: 900_000, maxWait: 30_000 },
  );
  return { journals: journals.length, lines: lines.length };
}
