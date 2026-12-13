/** Yeni müşteride açılan standart gider/maliyet kalemleri (migration'daki listeyle aynı) */
export const DEFAULT_EXPENSE_CATEGORIES: [string, 'OPEX' | 'COGS'][] = [
  ['Elektrik', 'OPEX'], ['Su', 'OPEX'], ['Doğalgaz', 'OPEX'], ['İşyeri kirası (ödenen)', 'OPEX'], ['İnternet ve telefon', 'OPEX'],
  ['Temizlik', 'OPEX'], ['Bakım ve onarım', 'OPEX'], ['Muhasebe ve danışmanlık', 'OPEX'], ['Kırtasiye', 'OPEX'], ['Pazarlama', 'OPEX'],
  ['Sigorta', 'OPEX'], ['Vergi, harç ve aidat', 'OPEX'], ['POS komisyonu', 'OPEX'], ['Banka masrafı ve komisyon', 'OPEX'], ['Personel maaşı', 'OPEX'], ['Diğer gider', 'OPEX'],
  ['Kafe malzeme maliyeti', 'COGS'], ['Satılan ürün maliyeti', 'COGS'],
];
