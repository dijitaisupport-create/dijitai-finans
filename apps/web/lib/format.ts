const nf = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 0 });
const df = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const mf = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const mfs = new Intl.DateTimeFormat('tr-TR', { month: 'short', timeZone: 'UTC' });
const dtf = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' });

/** Tutarlar sunucudan string gelir; yalnız gösterim için sayıya çevrilir (hesap yapılmaz) */
export function tl(v: string | number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  const s = nf.format(Math.abs(n));
  const sign = n < 0 ? '−' : opts.sign && n > 0 ? '+' : '';
  return `${sign}${s} ₺`;
}
export function compactTl(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  const a = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (a >= 1_000_000) return `${sign}${(a / 1_000_000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} Mn ₺`;
  if (a >= 10_000) return `${sign}${nf0.format(a / 1000)} B ₺`;
  return `${sign}${nf0.format(a)} ₺`;
}
export const date = (d: string | null | undefined) => (d ? df.format(new Date(`${d.slice(0, 10)}T00:00:00Z`)) : '—');
export const monthName = (m: string) => mf.format(new Date(`${m}-01T00:00:00Z`));
export const monthShort = (m: string) => mfs.format(new Date(`${m}-01T00:00:00Z`));
export const dateTime = (d: string | Date) => dtf.format(new Date(d));
export const pct = (p: string | null | undefined) => (p === null || p === undefined ? null : `${Number(p) > 0 ? '+' : Number(p) < 0 ? '−' : ''}${Math.abs(Number(p)).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}%`);

export const TYPE_LABEL: Record<string, string> = {
  SALE: 'Satış', CREDIT_SALE: 'Vadeli satış', RETURN: 'İade/indirim', EXPENSE: 'Gider', EXPENSE_ACCRUAL: 'Vadeli gider', COST: 'Maliyet', COST_ACCRUAL: 'Vadeli maliyet', PAYMENT: 'Borç ödemesi',
  RENT_ACCRUAL: 'Kira tahakkuku', COLLECTION: 'Tahsilat', TRANSFER: 'Hesaplar arası transfer', INTERCO_TRANSFER: 'İşletmeler arası transfer', OPENING: 'Açılış bakiyesi', OPENING_PAYABLE: 'Açılış borcu', OPENING_RECEIVABLE: 'Açılış alacağı',
  POS_SETTLEMENT: 'POS banka geçişi', CASH_COUNT_DIFF: 'Kasa sayım farkı', REVERSAL: 'Ters kayıt', EMPLOYEE_ADVANCE: 'Personel avansı', ADVANCE_REPAYMENT: 'Avans iadesi', LOAN_DISBURSEMENT: 'Kredi kullanımı', LOAN_PAYMENT: 'Kredi taksiti', OWNER_DRAW: 'Elden nakit çıkışı', OWNER_CONTRIBUTION: 'Elden nakit girişi',
  PARTNER_CAPITAL: 'Sermaye girişi', PARTNER_DEPOSIT: 'Şirkete para yatırma', PARTNER_WITHDRAWAL: 'Şirketten para çekişi', PROFIT_DISTRIBUTION: 'Kâr dağıtımı kararı',
  PARTNER_DEBT_REPAYMENT: 'Ortağa borç geri ödemesi', PAID_FOR_PARTNER: 'Ortak adına üçüncü kişiye ödeme', PARTNER_PAID_FOR_COMPANY: 'Ortağın şirket adına ödemesi', EXPENSE_REIMBURSEMENT: 'Ortağa masraf iadesi', PARTNER_ADVANCE: 'Ortağa avans', DIVIDEND_PAYMENT: 'Kâr payı ödemesi',
};
export const KIND_LABEL: Record<string, string> = {
  CASH: 'Kasa', BANK: 'Banka', POS_PENDING: 'Bekleyen POS', BLOCKED: 'Bloke', RECEIVABLE: 'Alacak', PAYABLE: 'Borç', INTERCO: 'Grup içi cari', LOAN: 'Kredi', ADVANCE: 'Personel avansı',
  OPENING_EQUITY: 'Açılış karşılığı', OWNER: 'Elden nakit hesabı', REVENUE: 'Gelir', CONTRA_REVENUE: 'İade ve indirim', COGS: 'Satılan ürün/hizmet maliyeti', OPEX: 'Faaliyet gideri', VAT: 'KDV (yönetimsel)', EQUITY: 'Sermaye', PARTNER: 'Ortak cari',
};
export const ROLE_LABEL: Record<string, string> = { CENTER_ADMIN: 'Merkez yöneticisi', FINANCE_STAFF: 'Finans çalışanı', OWNER: 'Patron', BRANCH_STAFF: 'Şube personeli' };
export const REVIEW_LABEL: Record<string, string> = {
  CASH_COUNT_DIFF: 'Kasa sayım farkı', INTERCO_UNVERIFIED: 'Doğrulanmamış grup içi transfer', IMPORT_ERRORS: 'Aktarım hatası', INTERCO_STOCK: 'İşletmeler arası sevk',
  POS_UNSETTLED: 'Bankaya geçmemiş POS', INTERCO_MISMATCH: 'Grup içi fark', SOURCE_STALE: 'Güncel olmayan kaynak',
  RENT_OVERDUE: 'Geciken kira', RENT_NOT_ACCRUED: 'Tahakkuk edilmemiş kira', EXPENSE_OVERDUE: 'Girilmemiş masraf', EINVOICE_PENDING: 'Bekleyen e-Fatura', LOAN_OVERDUE: 'Geciken kredi taksiti',
  SHIFT_OPEN_DIFF: 'Vardiya açılış farkı', SHIFT_CLOSE_DIFF: 'Kasa devri öncesi fark', SHIFT_LATE_OPEN: 'Geç açılış', SHIFT_LATE_CLOSE: 'Geç gün sonu', CASH_HANDOVER_DIFF: 'Kasa devrinde fark', DUPLICATE_DOCUMENT: 'Benzer belge',
};

/** Şube belgesi türleri (sunucudaki sınıflandırmayla aynı adlar) */
export const DOC_TYPE_LABEL: Record<string, string> = { FIS: 'Fiş', FATURA: 'Fatura', IRSALIYE: 'İrsaliye', Z_RAPORU: 'Z raporu', POS_SLIP: 'POS slipi', DEKONT: 'Dekont', DIGER: 'Diğer' };
export const DOC_TYPES = Object.keys(DOC_TYPE_LABEL);
/** Bugünün tarihi (Europe/Istanbul), YYYY-AA-GG */
export const todayTr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** Finansal takvim hareket türleri (takvim, patron planı) */
export const CAL_TYPE: Record<string, string> = {
  SALARY: 'Maaş', RENT_EXPENSE: 'Kira (ödenen)', SGK: 'SGK', TAX: 'Vergi', SUPPLIER: 'Tedarikçi', LOAN: 'Kredi', CREDIT_CARD: 'Kredi kartı', POS: 'POS geçişi',
  RENT_INCOME: 'Kira geliri', COLLECTION: 'Tahsilat', OTHER_EXPENSE: 'Diğer ödeme', PEOPLE_TAX: 'Personel, SGK ve vergi',
};


/** Cümleleri tek metinde birleştirir: her biri nokta ile biter, boşlukla ayrılır (Paket 09: "…ister Belge eklenmedi" gibi birleşmeleri önler) */
export function sentences(...parts: (string | null | undefined | false)[]): string {
  return parts
    .flatMap((p) => (p ? [p.trim()] : []))
    .filter(Boolean)
    .map((p) => (/[.!?…:]$/.test(p) ? p : `${p}.`))
    .join(' ');
}
