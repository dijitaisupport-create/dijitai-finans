/** Gider başlıkları (sunucudaki core CASH_GROUPS ile aynı sıra ve ad). Kasa defteri, masraf kartları ve gider özeti aynı adları kullanır. */
export const HEADINGS = ['BILL', 'RENT', 'PAYROLL', 'SGK', 'TAX', 'MAINT', 'FEES', 'SUPPLY', 'OTHER'] as const;
export type Heading = (typeof HEADINGS)[number];
export const HEADING_LABEL: Record<Heading, string> = {
  BILL: 'Faturalar (elektrik, su, doğalgaz, iletişim)',
  RENT: 'Ödenen kira',
  PAYROLL: 'Maaş',
  SGK: 'SGK primleri',
  TAX: 'Vergi, harç ve aidat',
  MAINT: 'Tadilat, bakım ve temizlik',
  FEES: 'POS ve banka komisyonları',
  SUPPLY: 'Malzeme ve maliyet',
  OTHER: 'Diğer masraflar',
};
/** Kısa ad (seçim listelerinde kalem adının yanında) */
export const HEADING_SHORT: Record<Heading, string> = {
  BILL: 'Faturalar', RENT: 'Kira', PAYROLL: 'Maaş', SGK: 'SGK', TAX: 'Vergi ve harç', MAINT: 'Tadilat ve temizlik', FEES: 'Komisyon', SUPPLY: 'Malzeme', OTHER: 'Diğer',
};
export const headingOf = (v: string | null | undefined): Heading => ((HEADINGS as readonly string[]).includes(v ?? '') ? (v as Heading) : 'OTHER');
