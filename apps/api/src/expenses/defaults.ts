import { suggestCashGroup } from '@dijitai-finans/core';
/** Yeni müşteride açılan standart gider/maliyet kalemleri (migration'daki listeyle aynı) */
export const DEFAULT_EXPENSE_CATEGORIES: [string, 'OPEX' | 'COGS'][] = [
  ['Elektrik', 'OPEX'], ['Su', 'OPEX'], ['Doğalgaz', 'OPEX'], ['İşyeri kirası (ödenen)', 'OPEX'], ['İnternet ve telefon', 'OPEX'],
  ['Temizlik', 'OPEX'], ['Bakım ve onarım', 'OPEX'], ['Muhasebe ve danışmanlık', 'OPEX'], ['Kırtasiye', 'OPEX'], ['Pazarlama', 'OPEX'],
  ['Sigorta', 'OPEX'], ['Vergi, harç ve aidat', 'OPEX'], ['POS komisyonu', 'OPEX'], ['Banka masrafı ve komisyon', 'OPEX'], ['Personel maaşı', 'OPEX'], ['SGK işveren primi', 'OPEX'], ['SGK işçi payı', 'OPEX'], ['Tadilat', 'OPEX'], ['Diğer gider', 'OPEX'],
  ['Kafe malzeme maliyeti', 'COGS'], ['Satılan ürün maliyeti', 'COGS'],
];

/** Yeni müşteride açılan gelir kaynakları (migration'daki listeyle aynı) */
export const DEFAULT_INCOME_SOURCES = ['Otopark günlük hasılat', 'Otopark abonelik', 'Kafe satışı', 'Kira geliri', 'Diğer gelir'];

/** Standart kalemler, kasa defteri grubuyla birlikte */
export function defaultCategoryRows(tenantId: string) {
  return DEFAULT_EXPENSE_CATEGORIES.map(([name, kind]) => ({ tenantId, name, kind, cashGroup: suggestCashGroup(name, kind) }));
}
