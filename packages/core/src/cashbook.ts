import { Decimal, money, MoneyInput } from './money';

/**
 * Kasa defteri: bir veya birkaç kasanın (ya da banka hesabının) giren ve çıkan parasını kaynağına ve kalemine göre
 * gruplar. Gruplama, para satırının karşı satırlarından (gelir, gider kalemi, patron hesabı, transfer…) çıkarılır.
 * Ters kayıt, ilk kaydın grubunda eksi tutar olarak görünür; böylece açılış + giren − çıkan = kapanış her zaman tutar.
 */

/** Gider kaleminin masraf başlığı (gider kalemleri ekranında ayarlanır); kasa defteri ve masraf raporları bu başlıklarla toplar */
export const CASH_GROUPS = ['BILL', 'RENT', 'PAYROLL', 'SGK_TAX', 'POS_FEE', 'REPAIR', 'SUPPLY', 'OTHER'] as const;
export type CashGroup = (typeof CASH_GROUPS)[number];
export const EXPENSE_HEADS: { key: CashGroup; label: string }[] = [
  { key: 'BILL', label: 'Faturalar (elektrik, su, doğalgaz, internet)' },
  { key: 'RENT', label: 'Ödenen kira' },
  { key: 'PAYROLL', label: 'Maaş' },
  { key: 'SGK_TAX', label: 'SGK ve vergi' },
  { key: 'POS_FEE', label: 'POS ve banka komisyonu' },
  { key: 'REPAIR', label: 'Tadilat, bakım ve temizlik' },
  { key: 'SUPPLY', label: 'Malzeme ve maliyet' },
  { key: 'OTHER', label: 'Diğer masraflar' },
];

export const CASH_FLOW_GROUPS = [
  { key: 'SALES', dir: 'IN', label: 'Satış ve hasılat' },
  { key: 'COLLECTION', dir: 'IN', label: 'Tahsilat' },
  { key: 'OWNER_IN', dir: 'IN', label: 'Elden nakit girişi' },
  { key: 'TRANSFER_IN', dir: 'IN', label: 'Gelen transfer' },
  { key: 'ADVANCE_IN', dir: 'IN', label: 'Avans iadesi' },
  { key: 'LOAN_IN', dir: 'IN', label: 'Kredi kullanımı' },
  { key: 'COUNT_IN', dir: 'IN', label: 'Kasa sayım fazlası' },
  { key: 'OPENING', dir: 'IN', label: 'Açılış bakiyesi' },
  { key: 'OTHER_IN', dir: 'IN', label: 'Diğer giriş' },
  { key: 'BILL', dir: 'OUT', label: 'Faturalar (elektrik, su, doğalgaz, internet)' },
  { key: 'RENT', dir: 'OUT', label: 'Ödenen kira' },
  { key: 'PAYROLL', dir: 'OUT', label: 'Maaş' },
  { key: 'SGK_TAX', dir: 'OUT', label: 'SGK ve vergi' },
  { key: 'POS_FEE', dir: 'OUT', label: 'POS ve banka komisyonu' },
  { key: 'REPAIR', dir: 'OUT', label: 'Tadilat, bakım ve temizlik' },
  { key: 'SUPPLY', dir: 'OUT', label: 'Malzeme ve maliyet' },
  { key: 'EXPENSE', dir: 'OUT', label: 'Diğer masraflar' },
  { key: 'PAYABLE', dir: 'OUT', label: 'Borç ve fatura ödemesi (vadeli)' },
  { key: 'RETURN', dir: 'OUT', label: 'İade ve indirim' },
  { key: 'ADVANCE_OUT', dir: 'OUT', label: 'Personel avansı' },
  { key: 'LOAN_OUT', dir: 'OUT', label: 'Kredi taksiti' },
  { key: 'OWNER_OUT', dir: 'OUT', label: 'Elden nakit çıkışı' },
  { key: 'TRANSFER_OUT', dir: 'OUT', label: 'Giden transfer' },
  { key: 'COUNT_OUT', dir: 'OUT', label: 'Kasa sayım eksiği' },
  { key: 'OTHER_OUT', dir: 'OUT', label: 'Diğer çıkış' },
] as const;
export type CashFlowGroup = (typeof CASH_FLOW_GROUPS)[number]['key'];
export type CashDir = 'IN' | 'OUT';

const GROUP_DIR = new Map<string, CashDir>(CASH_FLOW_GROUPS.map((g) => [g.key, g.dir]));
const EXPENSE_GROUP: Record<CashGroup, CashFlowGroup> = { BILL: 'BILL', RENT: 'RENT', PAYROLL: 'PAYROLL', SGK_TAX: 'SGK_TAX', POS_FEE: 'POS_FEE', REPAIR: 'REPAIR', SUPPLY: 'SUPPLY', OTHER: 'EXPENSE' };
/** Kasa defterinde "masraf" sayılan çıkış grupları (elden çıkış, transfer, kredi, avans masraf değildir) */
export const CASH_EXPENSE_GROUPS: CashFlowGroup[] = ['BILL', 'RENT', 'PAYROLL', 'SGK_TAX', 'POS_FEE', 'REPAIR', 'SUPPLY', 'EXPENSE', 'PAYABLE'];
/** Özetin masraf toplamı */
export function cashExpenseTotal(s: { groups: { key: string; total: string }[] }): string {
  return s.groups.filter((g) => (CASH_EXPENSE_GROUPS as string[]).includes(g.key)).reduce((a, g) => a.plus(money(g.total)), new Decimal(0)).toFixed(2);
}

export interface CashBookOther {
  kind: string;
  category?: string | null;
  moneyAccountId?: string | null;
  counterpartyBusinessId?: string | null;
}

export interface CashBookInput {
  /** Para satırının tutarı (giriş +, çıkış −) */
  amount: MoneyInput;
  journalType: string;
  /** Ters kayıt mı (ilk kaydın grubunda eksi tutar olarak görünür) */
  reversal: boolean;
  /** Aynı kaydın diğer satırları */
  others: CashBookOther[];
  leaseId?: string | null;
}

export interface CashBookClass {
  group: CashFlowGroup;
  dir: CashDir;
  /** Grup içindeki alt kalem: gelir kaynağı, gider kalemi, karşı hesap… */
  label: string;
  /** Karşı para hesabı (transferlerde; ad API'de çözülür) */
  otherAccountId: string | null;
  /** Grubun toplamına katkısı: giriş grubunda giren, çıkış grubunda çıkan tutar (ters kayıtta eksi) */
  contribution: string;
}

/**
 * Para satırını gruplar. `groupOf` gider kaleminin kasa grubunu verir (bilinmeyen kalem → OTHER).
 * Öncelik: açılış, sayım farkı, patron, transfer, POS geçişi, kredi, gelir, iade, tahsilat, gider/maliyet, borç, avans.
 */
export function classifyCashLine(p: CashBookInput, groupOf: (category: string) => CashGroup | undefined): CashBookClass {
  const amt = money(p.amount);
  // Yön, ilk kaydın yönüdür: ters kayıtta işaret çevrilir
  const natural = p.reversal ? amt.neg() : amt;
  const inbound = natural.gt(0);
  const has = (k: string) => p.others.find((o) => o.kind === k);
  const pick = (group: CashFlowGroup, label: string, otherAccountId: string | null = null): CashBookClass => {
    const dir = GROUP_DIR.get(group)!;
    return { group, dir, label, otherAccountId, contribution: (dir === 'IN' ? amt : amt.neg()).toFixed(2) };
  };
  if (p.journalType === 'OPENING' || has('OPENING_EQUITY')) return pick('OPENING', 'Açılış bakiyesi');
  if (p.journalType === 'CASH_COUNT_DIFF') return inbound ? pick('COUNT_IN', 'Kasa sayım fazlası') : pick('COUNT_OUT', 'Kasa sayım eksiği');
  if (has('OWNER')) return inbound ? pick('OWNER_IN', 'Elden nakit girişi') : pick('OWNER_OUT', 'Elden nakit çıkışı');
  // Gelir/gider satırı olan kayıtta ikinci para hesabı transfer değildir (ör. maaşın resmî kısmı bankadan, elden kısmı kasadan)
  const operating = p.others.some((o) => o.kind === 'OPEX' || o.kind === 'COGS' || o.kind === 'REVENUE');
  const money2 = operating ? undefined : p.others.find((o) => (o.kind === 'CASH' || o.kind === 'BANK') && o.moneyAccountId);
  if (money2) return inbound ? pick('TRANSFER_IN', 'Transfer', money2.moneyAccountId!) : pick('TRANSFER_OUT', 'Transfer', money2.moneyAccountId!);
  if (has('INTERCO')) return inbound ? pick('TRANSFER_IN', 'İşletmeler arası transfer') : pick('TRANSFER_OUT', 'İşletmeler arası transfer');
  if (has('POS_PENDING')) return pick('TRANSFER_IN', 'POS geçişi');
  if (has('LOAN')) return inbound ? pick('LOAN_IN', 'Kredi kullanımı') : pick('LOAN_OUT', 'Kredi taksiti');
  const rev = has('REVENUE');
  if (rev) return pick('SALES', rev.category || 'Satış');
  if (has('CONTRA_REVENUE')) return pick('RETURN', has('CONTRA_REVENUE')!.category || 'İade ve indirim');
  if (has('RECEIVABLE')) return pick('COLLECTION', p.leaseId ? 'Kira tahsilatı' : 'Tahsilat');
  const exp = p.others.find((o) => o.kind === 'OPEX' || o.kind === 'COGS');
  if (exp) {
    const name = exp.category || (exp.kind === 'COGS' ? 'Maliyet' : 'Gider');
    const g = groupOf(name) ?? (exp.kind === 'COGS' ? 'SUPPLY' : 'OTHER');
    return pick(EXPENSE_GROUP[g], name);
  }
  if (has('PAYABLE')) return pick('PAYABLE', 'Borç ödemesi');
  if (has('ADVANCE')) return inbound ? pick('ADVANCE_IN', 'Avans iadesi') : pick('ADVANCE_OUT', 'Personel avansı');
  return inbound ? pick('OTHER_IN', 'Diğer giriş') : pick('OTHER_OUT', 'Diğer çıkış');
}

export interface CashBookGroupTotal {
  key: CashFlowGroup;
  dir: CashDir;
  label: string;
  total: string;
  count: number;
  items: { label: string; total: string; count: number }[];
}

export interface CashBookSummary {
  opening: string;
  inflow: string;
  outflow: string;
  net: string;
  closing: string;
  groups: CashBookGroupTotal[];
}

/** Açılış + gruplanmış satırlar → kasa defteri özeti. Kapanış = açılış + giren − çıkan (kuruşu kuruşuna). */
export function summarizeCashBook(opening: MoneyInput, lines: { cls: CashBookClass; amount: MoneyInput }[]): CashBookSummary {
  const groups = new Map<string, { total: Decimal; count: number; items: Map<string, { total: Decimal; count: number }> }>();
  let inflow = new Decimal(0);
  let outflow = new Decimal(0);
  let net = new Decimal(0);
  for (const { cls, amount } of lines) {
    const c = money(cls.contribution);
    if (cls.dir === 'IN') inflow = inflow.plus(c);
    else outflow = outflow.plus(c);
    net = net.plus(money(amount));
    const g = groups.get(cls.group) ?? { total: new Decimal(0), count: 0, items: new Map() };
    g.total = g.total.plus(c);
    g.count += 1;
    const it = g.items.get(cls.label) ?? { total: new Decimal(0), count: 0 };
    it.total = it.total.plus(c);
    it.count += 1;
    g.items.set(cls.label, it);
    groups.set(cls.group, g);
  }
  const open = money(opening);
  return {
    opening: open.toFixed(2),
    inflow: inflow.toFixed(2),
    outflow: outflow.toFixed(2),
    net: net.toFixed(2),
    closing: open.plus(net).toFixed(2),
    groups: CASH_FLOW_GROUPS.filter((g) => groups.has(g.key)).map((g) => {
      const v = groups.get(g.key)!;
      return {
        key: g.key,
        dir: g.dir,
        label: g.label,
        total: v.total.toFixed(2),
        count: v.count,
        items: [...v.items.entries()].sort((a, b) => b[1].total.cmp(a[1].total)).map(([label, x]) => ({ label, total: x.total.toFixed(2), count: x.count })),
      };
    }),
  };
}

/** Ad tabanlı varsayılan kasa grubu (yeni kalem eklenirken öneri; kullanıcı değiştirebilir) */
export function suggestCashGroup(name: string, kind: 'OPEX' | 'COGS'): CashGroup {
  if (kind === 'COGS') return 'SUPPLY';
  const n = name.toLocaleLowerCase('tr-TR');
  if (/sgk|sigorta primi|vergi|stopaj|muhtasar|kdv|harç|damga/.test(n)) return 'SGK_TAX';
  if (/maaş|bordro|ücret/.test(n)) return 'PAYROLL';
  if (/kira/.test(n)) return 'RENT';
  if (/\bpos\b|komisyon|banka masraf/.test(n)) return 'POS_FEE';
  if (/tadilat|bakım|onarım|tamir|temizlik/.test(n)) return 'REPAIR';
  if (/elektrik|doğalgaz|dogalgaz|\bsu\b|^su$|internet|telefon|iletişim|fatura/.test(n)) return 'BILL';
  return 'OTHER';
}
