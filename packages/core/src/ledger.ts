import { Decimal, money, MoneyInput, sum } from './money';

/**
 * Hesap türleri. İşaret kuralı: satır tutarı pozitifse borç (debit),
 * negatifse alacak (credit). Her yevmiye kaydı sıfıra dengelenir.
 */
export const LEDGER_KINDS = [
  'CASH', // kasa (kullanılabilir nakit)
  'BANK', // banka (kullanılabilir nakit)
  'POS_PENDING', // bekleyen POS (henüz bankaya geçmemiş kart satışı)
  'BLOCKED', // bloke tutarlar (kullanılabilir nakde dahil değil)
  'RECEIVABLE', // alacak
  'PAYABLE', // borç
  'INTERCO', // grup içi cari (işletmeler arası)
  'LOAN', // kredi anaparası (faaliyet sonucuna girmez)
  'ADVANCE', // personel avansı (faaliyet sonucuna girmez)
  'OPENING_EQUITY', // açılış bakiyesi karşılığı (gelir değildir)
  'OWNER', // elden nakit hesabı: kasadan elden çıkan veya kasaya elden giren para (gelir/gider değildir)
  'EQUITY', // sermaye ve dağıtılacak kâr (özkaynak; gelir/gider değildir)
  'PARTNER', // ortak cari hesabı: + ortaktan alacak, − ortağa borç (gelir/gider değildir)
  'REVENUE', // faaliyet geliri
  'CONTRA_REVENUE', // iade ve indirim
  'COGS', // satılan ürün/hizmet maliyeti
  'OPEX', // faaliyet gideri
  'VAT', // KDV (yönetimsel izleme; beyan için değildir, faaliyet sonucuna girmez)
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export const CASH_KINDS: LedgerKind[] = ['CASH', 'BANK'];
export const RESULT_KINDS: LedgerKind[] = ['REVENUE', 'CONTRA_REVENUE', 'COGS', 'OPEX'];

export interface LineDraft {
  /** Hesap anahtarı: para hesapları için hesap kimliği, diğerleri için tür + kategori */
  accountKey: string;
  kind: LedgerKind;
  businessId: string;
  amount: string;
  branchId?: string | null;
  activityId?: string | null;
  counterpartyBusinessId?: string | null;
  /** Cari (yalnız RECEIVABLE/PAYABLE satırlarında) */
  counterpartyId?: string | null;
  category?: string | null;
}

export interface JournalDraft {
  type: string;
  date: string;
  lines: LineDraft[];
  memo?: string;
}

export class UnbalancedJournalError extends Error {}

/** Her işletmenin satırları kendi içinde dengelenmeli (işletmeler arası işlemlerde INTERCO ile). */
export function assertBalanced(j: JournalDraft): void {
  if (j.lines.length < 2) throw new UnbalancedJournalError('Kayıt en az iki satır içermeli');
  const byBiz = new Map<string, Decimal>();
  for (const l of j.lines) {
    const a = money(l.amount);
    if (a.isZero()) throw new UnbalancedJournalError('Sıfır tutarlı satır olamaz');
    if (a.decimalPlaces() > 2) throw new UnbalancedJournalError('Tutar en fazla 2 ondalık içerebilir');
    byBiz.set(l.businessId, (byBiz.get(l.businessId) ?? new Decimal(0)).plus(a));
  }
  for (const [biz, total] of byBiz) {
    if (!total.isZero()) throw new UnbalancedJournalError(`Kayıt dengesiz (işletme ${biz}): ${total.toFixed(2)}`);
  }
}

const pos = (v: MoneyInput) => {
  const d = money(v);
  if (d.lte(0)) throw new Error('Tutar sıfırdan büyük olmalı');
  return d;
};

interface Dim {
  businessId: string;
  branchId?: string | null;
  activityId?: string | null;
}

/** Nakit satış: kasa/banka borç, gelir alacak */
export function cashSale(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput; category?: string }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'SALE',
    date: p.date,
    lines: [
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2) },
      { accountKey: 'REVENUE', kind: 'REVENUE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2), category: p.category ?? 'Satış' },
    ],
  };
}

/** Kartlı satış: bekleyen POS borç, gelir alacak */
export function cardSale(p: Dim & { date: string; posKey: string; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'SALE',
    date: p.date,
    lines: [
      { accountKey: p.posKey, kind: 'POS_PENDING', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2) },
      { accountKey: 'REVENUE', kind: 'REVENUE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2), category: 'Kartlı satış' },
    ],
  };
}

/**
 * POS banka geçişi: banka borç (net), komisyon gideri borç (bir kez),
 * bekleyen POS alacak (brüt). İkinci satış geliri oluşmaz.
 */
export function posSettlement(p: Dim & { date: string; posKey: string; bankKey: string; gross: MoneyInput; net: MoneyInput }): JournalDraft {
  const g = pos(p.gross);
  const n = pos(p.net);
  if (n.gt(g)) throw new Error('Banka girişi brüt POS tutarından büyük olamaz');
  const commission = g.minus(n);
  const lines: LineDraft[] = [
    { accountKey: p.bankKey, kind: 'BANK', businessId: p.businessId, branchId: p.branchId, amount: n.toFixed(2) },
    { accountKey: p.posKey, kind: 'POS_PENDING', businessId: p.businessId, branchId: p.branchId, amount: g.neg().toFixed(2) },
  ];
  if (!commission.isZero()) {
    lines.push({ accountKey: 'OPEX', kind: 'OPEX', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: commission.toFixed(2), category: 'POS komisyonu' });
  }
  return { type: 'POS_SETTLEMENT', date: p.date, lines };
}

/** Peşin gider ödemesi veya maliyet */
export function expensePaid(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput; kind?: 'OPEX' | 'COGS'; category: string }): JournalDraft {
  const a = pos(p.amount);
  const k = p.kind ?? 'OPEX';
  return {
    type: k === 'COGS' ? 'COST' : 'EXPENSE',
    date: p.date,
    lines: [
      { accountKey: k, kind: k, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2), category: p.category },
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: a.neg().toFixed(2) },
    ],
  };
}

/** Vadeli gider tahakkuku: gider borç, borçlar alacak */
export function expenseAccrued(p: Dim & { date: string; amount: MoneyInput; kind?: 'OPEX' | 'COGS'; category: string }): JournalDraft {
  const a = pos(p.amount);
  const k = p.kind ?? 'OPEX';
  return {
    type: k === 'COGS' ? 'COST_ACCRUAL' : 'EXPENSE_ACCRUAL',
    date: p.date,
    lines: [
      { accountKey: k, kind: k, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2), category: p.category },
      { accountKey: 'PAYABLE', kind: 'PAYABLE', businessId: p.businessId, branchId: p.branchId, amount: a.neg().toFixed(2) },
    ],
  };
}

/**
 * Paket 09.7: çok kategorili masraf. Ödeme (kasa/banka) veya borç TEK satırdır; gider her başlık için ayrı satır.
 * Böylece 500 + 300 + 450 TL'lik fiş kasadan bir kez 1.250 TL düşer, gider üç başlığa ayrı yansır.
 */
export function expenseSplit(p: Dim & { date: string; moneyAccount?: { key: string; kind: 'CASH' | 'BANK' } | null; parts: { category: string; amount: MoneyInput }[]; kind?: 'OPEX' | 'COGS' }): JournalDraft {
  if (!p.parts.length) throw new Error('En az bir gider satırı gerekir');
  const k = p.kind ?? 'OPEX';
  const total = p.parts.reduce((s, x) => s.plus(pos(x.amount)), new Decimal(0));
  const paid = !!p.moneyAccount;
  return {
    type: paid ? (k === 'COGS' ? 'COST' : 'EXPENSE') : k === 'COGS' ? 'COST_ACCRUAL' : 'EXPENSE_ACCRUAL',
    date: p.date,
    lines: [
      ...p.parts.map((x) => ({ accountKey: k, kind: k, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: pos(x.amount).toFixed(2), category: x.category })),
      paid
        ? { accountKey: p.moneyAccount!.key, kind: p.moneyAccount!.kind, businessId: p.businessId, branchId: p.branchId, amount: total.neg().toFixed(2) }
        : { accountKey: 'PAYABLE', kind: 'PAYABLE', businessId: p.businessId, branchId: p.branchId, amount: total.neg().toFixed(2) },
    ],
  };
}

/** Borç ödemesi */
export function payablePayment(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'PAYMENT',
    date: p.date,
    lines: [
      { accountKey: 'PAYABLE', kind: 'PAYABLE', businessId: p.businessId, branchId: p.branchId, amount: a.toFixed(2) },
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: a.neg().toFixed(2) },
    ],
  };
}

/** Dönemsel kira tahakkuku: alacak borç, kira geliri alacak */
export function rentAccrual(p: Dim & { date: string; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'RENT_ACCRUAL',
    date: p.date,
    lines: [
      { accountKey: 'RECEIVABLE', kind: 'RECEIVABLE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2) },
      { accountKey: 'REVENUE', kind: 'REVENUE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2), category: 'Kira geliri' },
    ],
  };
}

/** Vadeli satış: alacak borç, gelir alacak. Tahsilat ayrıca kaydedilir (ikinci gelir oluşmaz). */
export function creditSale(p: Dim & { date: string; amount: MoneyInput; category?: string }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'CREDIT_SALE',
    date: p.date,
    lines: [
      { accountKey: 'RECEIVABLE', kind: 'RECEIVABLE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2) },
      { accountKey: 'REVENUE', kind: 'REVENUE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2), category: p.category ?? 'Vadeli satış' },
    ],
  };
}

/**
 * Gelen e-Fatura (alış): gider/maliyet KDV hariç tutarla, KDV ayrı satırda,
 * tedarikçiye borç ödenecek tutarla (KDV dahil, tevkifat düşülmüş). Vergi tutarları karışmaz.
 */
export function purchaseInvoice(p: Dim & { date: string; kind: 'OPEX' | 'COGS'; category: string; net: MoneyInput; payable: MoneyInput }): JournalDraft {
  const net = pos(p.net);
  const payable = pos(p.payable);
  const vat = payable.minus(net);
  const lines: LineDraft[] = [{ accountKey: p.kind, kind: p.kind, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: net.toFixed(2), category: p.category }];
  if (!vat.isZero()) lines.push({ accountKey: 'VAT', kind: 'VAT', businessId: p.businessId, branchId: p.branchId, amount: vat.toFixed(2), category: 'İndirilecek KDV (yönetimsel)' });
  lines.push({ accountKey: 'PAYABLE', kind: 'PAYABLE', businessId: p.businessId, branchId: p.branchId, amount: payable.neg().toFixed(2) });
  return { type: p.kind === 'COGS' ? 'COST_ACCRUAL' : 'EXPENSE_ACCRUAL', date: p.date, lines };
}

/** Giden e-Fatura (vadeli satış): alacak KDV dahil, gelir KDV hariç, KDV ayrı satırda */
export function salesInvoice(p: Dim & { date: string; category?: string; net: MoneyInput; receivable: MoneyInput }): JournalDraft {
  const net = pos(p.net);
  const rec = pos(p.receivable);
  const vat = rec.minus(net);
  const lines: LineDraft[] = [
    { accountKey: 'RECEIVABLE', kind: 'RECEIVABLE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: rec.toFixed(2) },
    { accountKey: 'REVENUE', kind: 'REVENUE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: net.neg().toFixed(2), category: p.category ?? 'Faturalı satış' },
  ];
  if (!vat.isZero()) lines.push({ accountKey: 'VAT', kind: 'VAT', businessId: p.businessId, branchId: p.branchId, amount: vat.neg().toFixed(2), category: 'Hesaplanan KDV (yönetimsel)' });
  return { type: 'CREDIT_SALE', date: p.date, lines };
}

/** Alacak tahsilatı (kısmi olabilir) */
export function collection(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'COLLECTION',
    date: p.date,
    lines: [
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2) },
      { accountKey: 'RECEIVABLE', kind: 'RECEIVABLE', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2) },
    ],
  };
}

/** Aynı işletmede hesaplar arası transfer: karşılıklı iki hareket */
export function internalTransfer(p: { businessId: string; date: string; from: { key: string; kind: 'CASH' | 'BANK' }; to: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput; branchId?: string | null; toBranchId?: string | null }): JournalDraft {
  const a = pos(p.amount);
  if (p.from.key === p.to.key) throw new Error('Kaynak ve hedef hesap aynı olamaz');
  return {
    type: 'TRANSFER',
    date: p.date,
    lines: [
      { accountKey: p.to.key, kind: p.to.kind, businessId: p.businessId, branchId: p.toBranchId ?? null, amount: a.toFixed(2) },
      { accountKey: p.from.key, kind: p.from.kind, businessId: p.businessId, branchId: p.branchId ?? null, amount: a.neg().toFixed(2) },
    ],
  };
}

/**
 * İşletmeler arası fon transferi: her iki işletmede ayrı dengeli satırlar,
 * grup içi cari (INTERCO) karşı taraf bilgisiyle. Gelir oluşmaz.
 */
export function intercoTransfer(p: { date: string; fromBusinessId: string; toBusinessId: string; from: { key: string; kind: 'CASH' | 'BANK' }; to: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  if (p.fromBusinessId === p.toBusinessId) throw new Error('İşletmeler arası transferde iki farklı işletme gerekir');
  return {
    type: 'INTERCO_TRANSFER',
    date: p.date,
    lines: [
      { accountKey: p.from.key, kind: p.from.kind, businessId: p.fromBusinessId, amount: a.neg().toFixed(2) },
      { accountKey: 'INTERCO', kind: 'INTERCO', businessId: p.fromBusinessId, counterpartyBusinessId: p.toBusinessId, amount: a.toFixed(2) },
      { accountKey: p.to.key, kind: p.to.kind, businessId: p.toBusinessId, amount: a.toFixed(2) },
      { accountKey: 'INTERCO', kind: 'INTERCO', businessId: p.toBusinessId, counterpartyBusinessId: p.fromBusinessId, amount: a.neg().toFixed(2) },
    ],
  };
}

/**
 * İşletmeler arası transferin tek bacağı: iki işletmenin banka/kasa hareketleri farklı günlerde
 * göründüğünde her taraf kendi gününde kayda alınır. signed < 0 çıkış (gönderen), > 0 giriş (alan).
 * Para hesabının karşılığı grup içi cari (INTERCO) olur; gelir veya gider oluşmaz.
 */
export function intercoTransferLeg(p: { date: string; businessId: string; counterpartyBusinessId: string; account: { key: string; kind: 'CASH' | 'BANK' }; branchId?: string | null; signed: MoneyInput }): JournalDraft {
  const a = money(p.signed);
  if (a.isZero()) throw new Error('Tutar sıfır olamaz');
  if (p.businessId === p.counterpartyBusinessId) throw new Error('İşletmeler arası transferde iki farklı işletme gerekir');
  return {
    type: 'INTERCO_TRANSFER',
    date: p.date,
    lines: [
      { accountKey: p.account.key, kind: p.account.kind, businessId: p.businessId, branchId: p.branchId ?? null, amount: a.toFixed(2) },
      { accountKey: 'INTERCO', kind: 'INTERCO', businessId: p.businessId, counterpartyBusinessId: p.counterpartyBusinessId, amount: a.neg().toFixed(2) },
    ],
  };
}

/** Açılış bakiyesi: gelir değildir, açılış özkaynağı karşılığıyla girilir */
export function openingBalance(p: { businessId: string; date: string; account: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput; branchId?: string | null }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'OPENING',
    date: p.date,
    lines: [
      { accountKey: p.account.key, kind: p.account.kind, businessId: p.businessId, branchId: p.branchId ?? null, amount: a.toFixed(2) },
      { accountKey: 'OPENING_EQUITY', kind: 'OPENING_EQUITY', businessId: p.businessId, amount: a.neg().toFixed(2) },
    ],
  };
}

/**
 * Açılıştaki açık borç / alacak (sisteme başlangıç tarihindeki devreden bakiye). Gider veya gelir değildir:
 * o dönemin gideri/geliri önceki sistemde (Luca vb.) zaten yazıldı; burada yalnız ödenecek/tahsil edilecek tutar açılır.
 */
export function openingOpenItem(p: { businessId: string; date: string; side: 'PAYABLE' | 'RECEIVABLE'; counterpartyId: string; amount: MoneyInput; branchId?: string | null }): JournalDraft {
  const a = pos(p.amount);
  const item = p.side === 'PAYABLE' ? a.neg() : a;
  return {
    type: p.side === 'PAYABLE' ? 'OPENING_PAYABLE' : 'OPENING_RECEIVABLE',
    date: p.date,
    lines: [
      { accountKey: p.side, kind: p.side, businessId: p.businessId, branchId: p.branchId ?? null, counterpartyId: p.counterpartyId, amount: item.toFixed(2) },
      { accountKey: 'OPENING_EQUITY', kind: 'OPENING_EQUITY', businessId: p.businessId, amount: item.neg().toFixed(2) },
    ],
  };
}

/** Kasa sayım farkı: sayım − beklenen. Eksikse gider, fazlaysa gider azalışı olarak kaydedilir. */
export function cashCountDifference(p: Dim & { date: string; cashKey: string; expected: MoneyInput; counted: MoneyInput }): { difference: string; journal: JournalDraft | null } {
  const diff = money(p.counted).minus(money(p.expected));
  if (diff.isZero()) return { difference: '0.00', journal: null };
  return {
    difference: diff.toFixed(2),
    journal: {
      type: 'CASH_COUNT_DIFF',
      date: p.date,
      lines: [
        { accountKey: p.cashKey, kind: 'CASH', businessId: p.businessId, branchId: p.branchId, amount: diff.toFixed(2) },
        { accountKey: 'OPEX', kind: 'OPEX', businessId: p.businessId, branchId: p.branchId, amount: diff.neg().toFixed(2), category: 'Kasa sayım farkı' },
      ],
    },
  };
}

/** Ters kayıt: kesinleşmiş kayıt silinmez, işaretleri ters çevrilmiş yeni kayıt oluşur */
export function reversal(original: JournalDraft, date: string): JournalDraft {
  return {
    type: 'REVERSAL',
    date,
    lines: original.lines.map((l) => ({ ...l, amount: money(l.amount).neg().toFixed(2) })),
  };
}

/** Basit bellek içi defter: testlerde ve doğrulamada kullanılır */
export class MemoryLedger {
  readonly journals: JournalDraft[] = [];
  post(j: JournalDraft): void {
    assertBalanced(j);
    this.journals.push(j);
  }
  lines(filter: (l: LineDraft, j: JournalDraft) => boolean = () => true): LineDraft[] {
    return this.journals.flatMap((j) => j.lines.filter((l) => filter(l, j)));
  }
  balance(filter: (l: LineDraft, j: JournalDraft) => boolean): Decimal {
    return sum(this.lines(filter).map((l) => l.amount));
  }
}

/** Personel avansı: avans alacağı (faaliyet sonucuna girmez) + kasa/banka çıkışı */
export function employeeAdvance(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'EMPLOYEE_ADVANCE',
    date: p.date,
    lines: [
      { accountKey: 'ADVANCE', kind: 'ADVANCE', businessId: p.businessId, branchId: p.branchId, amount: a.toFixed(2), category: 'Personel avansı' },
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: a.neg().toFixed(2) },
    ],
  };
}

/** Avansın nakit iadesi: kasa/banka girişi, avans alacağı kapanır (gelir değildir) */
export function advanceRepayment(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'ADVANCE_REPAYMENT',
    date: p.date,
    lines: [
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: a.toFixed(2) },
      { accountKey: 'ADVANCE', kind: 'ADVANCE', businessId: p.businessId, branchId: p.branchId, amount: a.neg().toFixed(2), category: 'Personel avansı' },
    ],
  };
}

/**
 * Maaş ödemesi ve avans kesintisi: gider brüt maaş kadar bir kez yazılır; ödenen = maaş − kesinti, kesinti avans alacağını kapatır.
 * Kesinti maaşı aşamaz. Kesinti yoksa sıradan ödenmiş gider kaydıyla aynıdır.
 */
/** Maaşın resmi (bordrolu) ve elden ödenen kısımlarının para satırlarındaki etiketi */
export const SALARY_OFFICIAL_LABEL = 'Resmi maaş ödemesi';
export const SALARY_CASH_LABEL = 'Elden maaş ödemesi';

/**
 * Maaş ödemesi: gider brüt tutar (personelin şubesi), avans kesintisi avans alacağını kapatır, kalan net tutar ödenir.
 * Net tutar iki kısma ayrılabilir: resmi (genelde bankadan) ve elden (genelde kasadan). Toplam gider değişmez.
 */
export function salaryPaid(
  p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; gross: MoneyInput; deduction?: MoneyInput | null; category: string; cash?: { moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput } | null },
): JournalDraft {
  const g = pos(p.gross);
  const d = money(p.deduction ?? 0);
  if (d.lt(0) || d.gt(g)) throw new Error('Kesinti sıfırdan küçük veya maaştan büyük olamaz');
  const net = g.minus(d);
  const cash = money(p.cash?.amount ?? 0);
  if (cash.lt(0) || cash.gt(net)) throw new Error('Elden ödenen kısım sıfırdan küçük veya net maaştan büyük olamaz');
  const official = net.minus(cash);
  const lines: LineDraft[] = [{ accountKey: 'OPEX', kind: 'OPEX', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: g.toFixed(2), category: p.category }];
  if (official.gt(0)) lines.push({ accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: official.neg().toFixed(2), category: SALARY_OFFICIAL_LABEL });
  if (cash.gt(0)) lines.push({ accountKey: p.cash!.moneyAccount.key, kind: p.cash!.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: cash.neg().toFixed(2), category: SALARY_CASH_LABEL });
  if (d.gt(0)) lines.push({ accountKey: 'ADVANCE', kind: 'ADVANCE', businessId: p.businessId, branchId: p.branchId, amount: d.neg().toFixed(2), category: 'Avans kesintisi' });
  return { type: 'EXPENSE', date: p.date, lines };
}

/** Kredi kullanımı: banka/kasa girişi, kredi borcu (LOAN). Gelir değildir. */
export function loanDisbursement(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'LOAN_DISBURSEMENT',
    date: p.date,
    lines: [
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: a.toFixed(2) },
      { accountKey: 'LOAN', kind: 'LOAN', businessId: p.businessId, branchId: p.branchId, amount: a.neg().toFixed(2), category: 'Kredi anaparası' },
    ],
  };
}

/** Kredi taksiti: anapara borcu azaltır (sonuca girmez), faiz faaliyet gideri; hesaptan toplam çıkar */
export function loanInstallmentPaid(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; principal: MoneyInput; interest: MoneyInput }): JournalDraft {
  const pr = money(p.principal);
  const it = money(p.interest);
  if (pr.lt(0) || it.lt(0) || pr.plus(it).lte(0)) throw new Error('Taksit tutarı sıfırdan büyük olmalı');
  const lines: LineDraft[] = [];
  if (pr.gt(0)) lines.push({ accountKey: 'LOAN', kind: 'LOAN', businessId: p.businessId, branchId: p.branchId, amount: pr.toFixed(2), category: 'Kredi anaparası' });
  if (it.gt(0)) lines.push({ accountKey: 'OPEX', kind: 'OPEX', businessId: p.businessId, branchId: p.branchId, amount: it.toFixed(2), category: 'Kredi faizi' });
  lines.push({ accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, amount: pr.plus(it).neg().toFixed(2) });
  return { type: 'LOAN_PAYMENT', date: p.date, lines };
}

/** Sisteme sonradan girilen, devam eden kredinin kalan anaparası: açılış kaydı (gelir ve nakit hareketi değildir) */
export function loanOpening(p: { businessId: string; date: string; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'OPENING',
    date: p.date,
    lines: [
      { accountKey: 'OPENING_EQUITY', kind: 'OPENING_EQUITY', businessId: p.businessId, amount: a.toFixed(2) },
      { accountKey: 'LOAN', kind: 'LOAN', businessId: p.businessId, amount: a.neg().toFixed(2), category: 'Kredi anaparası (açılış)' },
    ],
  };
}

/** Elden nakit çıkışı: kasadan elden alınan para. Gider değildir, elden nakit hesabına yazılır */
export function ownerDraw(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'OWNER_DRAW',
    date: p.date,
    lines: [
      { accountKey: 'OWNER', kind: 'OWNER', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2), category: 'Elden nakit çıkışı' },
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2) },
    ],
  };
}

/** Elden nakit girişi: kasaya elden konan para. Gelir değildir */
export function ownerContribution(p: Dim & { date: string; moneyAccount: { key: string; kind: 'CASH' | 'BANK' }; amount: MoneyInput }): JournalDraft {
  const a = pos(p.amount);
  return {
    type: 'OWNER_CONTRIBUTION',
    date: p.date,
    lines: [
      { accountKey: p.moneyAccount.key, kind: p.moneyAccount.kind, businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.toFixed(2) },
      { accountKey: 'OWNER', kind: 'OWNER', businessId: p.businessId, branchId: p.branchId, activityId: p.activityId, amount: a.neg().toFixed(2), category: 'Elden nakit girişi' },
    ],
  };
}
