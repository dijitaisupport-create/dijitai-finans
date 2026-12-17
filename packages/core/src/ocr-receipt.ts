/**
 * Paket 05 — fiş ve fatura okuma sonucundan masraf taslağı alanları. Saf kurallar: veritabanı ve ağ erişimi yoktur.
 *
 * İlkeler:
 * - Okunan her alan bir ÖNERİDİR; alan bazında 0–100 güven ve sade Türkçe neden taşır. Kullanıcı onaylamadan
 *   kesin kayıt oluşmaz (şube taslağı merkez onayına gider).
 * - Eksik veya okunamayan alan boş bırakılır; tahminle doldurulmaz. Tutarlar yalnız iki ondalıklı biçimde kabul edilir
 *   (OCR'ın virgülü rakam sanması gibi hatalar tutar yerine boş alan üretir).
 * - KDV oranı yalnız belgede yazıyorsa okunur; oran uydurulmaz. Genel toplam KDV dahil tutardır; KDV dökümü bilgidir.
 * - Güven, ölçülebilir kontrole dayanır: satır toplamı = genel toplam, miktar × birim fiyat = satır tutarı,
 *   VKN sağlama hanesi, KDV dökümü toplamı = toplam KDV.
 */
import { Decimal } from 'decimal.js';
import { normText } from './branch';
import { readTime } from './ocr-zpos';

export type PaymentMethod = 'CASH' | 'CARD' | 'MEAL_CARD';
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = { CASH: 'Nakit', CARD: 'Kart', MEAL_CARD: 'Yemek kartı' };

export interface ReadField<T> {
  value: T | null;
  /** 0–100 */
  confidence: number;
  reason: string;
}
export interface ReceiptLine {
  name: string;
  quantity: string | null;
  unitPrice: string | null;
  total: string;
  vatRate: number | null;
  /** Miktar × birim fiyat satır tutarını tutuyor mu (miktar yoksa null) */
  checked: boolean | null;
}
export interface VatRow {
  rate: number;
  amount: string;
}
export interface ReceiptRead {
  vendorName: ReadField<string>;
  taxId: ReadField<string>;
  documentNo: ReadField<string>;
  date: ReadField<string>;
  /** Belge saati (SS:DD); yalnız bilgi */
  time: ReadField<string>;
  lines: ReadField<ReceiptLine[]>;
  discount: ReadField<string>;
  vat: ReadField<VatRow[]>;
  vatTotal: ReadField<string>;
  total: ReadField<string>;
  paymentMethod: ReadField<PaymentMethod>;
  /** Kullanıcının mutlaka bakması gereken alanlar (güven < 60 veya boş) */
  attention: string[];
}

export const RECEIPT_FIELD_LABEL: Record<Exclude<keyof ReceiptRead, 'attention'>, string> = {
  vendorName: 'Firma adı',
  taxId: 'VKN',
  documentNo: 'Belge no',
  date: 'Belge tarihi',
  time: 'Saat',
  lines: 'Ürün satırları',
  discount: 'İskonto',
  vat: 'KDV dökümü',
  vatTotal: 'Toplam KDV',
  total: 'Genel toplam',
  paymentMethod: 'Ödeme yöntemi',
};

const f = <T>(value: T | null, confidence: number, reason: string): ReadField<T> => ({ value, confidence: value === null ? 0 : Math.max(0, Math.min(100, Math.round(confidence))), reason });

/** Belgede yazabilecek KDV oranları (eski ve yeni). Yalnız belgede yazanı tanımak için; oran üretmez. */
const KNOWN_VAT = new Set([0, 1, 8, 10, 18, 20]);

/** Satır sonundaki iki ondalıklı tutar: 1.234,56 / 1234,56 / 1234.56; önünde * veya - olabilir */
const AMOUNT_END = /(-)?\s*\*?\s*(-)?\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d+\.\d{2})\s*(?:TL|₺)?\s*$/;

function toDec(s: string): Decimal {
  return new Decimal(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
}
const fix = (d: Decimal) => d.toFixed(2);
const near = (a: Decimal, b: Decimal, tol = '0.05') => a.minus(b).abs().lte(tol);

/** VKN sağlama hanesi (10 hane) */
export function isValidVkn(v: string): boolean {
  if (!/^\d{10}$/.test(v)) return false;
  const d = v.split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const tmp = (d[i] + 9 - i) % 10;
    let x = (tmp * 2 ** (9 - i)) % 9;
    if (tmp !== 0 && x === 0) x = 9;
    sum += x;
  }
  return (10 - (sum % 10)) % 10 === d[9];
}

const RESERVED = /\b(TOPLAM|TOPKDV|KDV|NAKIT|KREDI|KART|BANKA|INDIRIM|ISKONTO|ARA TOPLAM|PARA USTU|ODENEN|ODENECEK|TARIH|SAAT|FIS NO|FATURA|VKN|VERGI|Z NO|EKU|MERSIS|TEL|ADRES|TUTAR|YEMEK KARTI|MULTINET|SODEXO|PLUXEE|TICKET|SETCARD|METROPOL|EDENRED|POS|ONAY|TERMINAL|BATCH|IADE|MATRAH|TESEKKUR)\b/;
const COMPANY = /\b(LTD|STI|A S|AS|TIC|SAN|GIDA|PETROL|MARKET|ECZANE|INSAAT|TURIZM|LOKANTA|RESTORAN|KAFE|CAFE|FIRINI|FIRIN|HIRDAVAT|KIRTASIYE|MAGAZA|MAGAZASI|SIRKETI)\b/;
const ADDRESS = /\b(CAD|CADDESI|MAH|MAHALLESI|SOK|SOKAK|BULVAR|BLV|NO \d|KAT|DAIRE|V ?D|VKN|TEL|TARIH|FIS)\b/;

/** Okunan metinden fiş/fatura alanları. Tek tek alanlar ve alan güveni. */
export function extractReceipt(text: string): ReceiptRead {
  const raw = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const lines = raw.map((l) => normText(l).replace(/[ÂÎÛ]/g, (c) => ({ Â: 'A', Î: 'I', Û: 'U' })[c] ?? c).trim());

  // Firma adı: ilk satırlarda unvan işareti olan satır; yoksa ilk harf ağırlıklı satır (düşük güven)
  let vendor: ReadField<string> = f<string>(null, 0, 'Firma adı okunamadı');
  for (let i = 0; i < Math.min(4, lines.length); i++) {
    const l = lines[i];
    const letters = (l.match(/[A-Z]/g) ?? []).length;
    if (letters < 3 || ADDRESS.test(l) || RESERVED.test(l)) continue;
    if (COMPANY.test(l)) {
      vendor = f(raw[i].replace(/\s+/g, ' ').slice(0, 120), 80, 'İlk satırlarda unvan (Ltd., Şti., Tic. vb.)');
      break;
    }
    if (!vendor.value && letters / l.length > 0.6) vendor = f(raw[i].replace(/\s+/g, ' ').slice(0, 120), 45, 'Belgenin ilk satırı; unvan işareti yok');
  }

  // VKN (10 hane). 11 haneli kişisel kimlik numarası okunmaz.
  let taxId: ReadField<string> = f<string>(null, 0, 'VKN okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(?:VKN|V K N|VERGI NO|VERGI KIMLIK NO|V ?D\b[^0-9]*)\s*:?\s*(\d{10})\b(?!\d)/);
    if (m) {
      taxId = isValidVkn(m[1]) ? f(m[1], 92, 'VKN etiketi ve sağlama hanesi doğru') : f(m[1], 40, 'VKN etiketi var ama sağlama hanesi tutmuyor; kontrol edin');
      if (taxId.confidence > 50) break;
    }
  }

  // Belge no
  let documentNo: ReadField<string> = f<string>(null, 0, 'Belge numarası okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(FATURA NO|FIS NO|FIS NUMARASI|BELGE NO|IRSALIYE NO|ETTN)\s*:?\s*([A-Z0-9][A-Z0-9-]{0,39})/);
    if (m) {
      const invoiceLike = /^[A-Z]{3}20\d{2}\d{9}$/.test(m[2]);
      documentNo = f(m[2], invoiceLike ? 90 : m[1] === 'ETTN' ? 85 : 75, invoiceLike ? 'e-Fatura numarası biçiminde' : `"${m[1].toLocaleLowerCase('tr-TR')}" etiketinden`);
      break;
    }
  }

  // Tarih
  let date: ReadField<string> = f<string>(null, 0, 'Tarih okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(\d{2})[./-](\d{2})[./-](20\d{2})\b/);
    if (!m) continue;
    const iso = `${m[3]}-${m[2]}-${m[1]}`;
    const dt = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso) continue;
    date = f(iso, /TARIH/.test(l) ? 90 : 70, /TARIH/.test(l) ? '"Tarih" etiketinden' : 'Belgedeki ilk geçerli tarih');
    break;
  }

  // Satırlar, iskonto, KDV, toplam, ödeme
  const items: ReceiptLine[] = [];
  let pendingQty: { qty: string; price: string } | null = null;
  let discount: Decimal | null = null;
  const vat: VatRow[] = [];
  let vatTotal: string | null = null;
  let total: { v: Decimal; label: string } | null = null;
  let pay: { m: PaymentMethod; amount: Decimal | null; label: string } | null = null;

  const qtyRe = /(\d+(?:[.,]\d{1,3})?)\s*(?:AD|ADET|KG|LT|GR|PK|PAKET|KOLI)?\s*[X×]\s*\*?\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d+\.\d{2})/;
  for (const l of lines) {
    const end = l.match(AMOUNT_END);
    // Miktar satırı: "2 AD X 35,00" (ardından ürün satırı gelir) veya aynı satırda
    const qm = l.match(qtyRe);
    if (qm && (!end || l.replace(qtyRe, '').trim() === '')) {
      pendingQty = { qty: qm[1].replace(',', '.'), price: fix(toDec(qm[2])) };
      continue;
    }
    if (/\b(GENEL TOPLAM|ODENECEK TUTAR|TOPLAM TUTAR|VERGILER DAHIL TOPLAM)\b/.test(l) && end) {
      total = { v: toDec(end[3]), label: 'genel toplam' };
      continue;
    }
    if (/\b(TOPKDV|TOPLAM KDV|HESAPLANAN KDV|KDV TOPLAMI)\b/.test(l) && end) {
      vatTotal = fix(toDec(end[3]));
      continue;
    }
    const vm = l.match(/\bKDV\s*(?:%|&|S|5)?\s*(\d{1,2})\b|(?:%|&|\bS)\s?(\d{1,2})\s*KDV\b/); // OCR "%" işaretini sık "&" okur
    if (vm && end && !/MATRAH/.test(l)) {
      const rate = Number(vm[1] ?? vm[2]);
      if (KNOWN_VAT.has(rate)) vat.push({ rate, amount: fix(toDec(end[3])) });
      continue;
    }
    if (/\b(INDIRIM|ISKONTO)\b/.test(l) && end) {
      discount = (discount ?? new Decimal(0)).plus(toDec(end[3]).abs());
      continue;
    }
    if (/^(ARA )?TOPLAM\b/.test(l) && !/^ARA/.test(l) && end && !/KDV/.test(l)) {
      if (!total) total = { v: toDec(end[3]), label: 'toplam' };
      continue;
    }
    if (/^ARA TOPLAM\b/.test(l)) continue;
    const pm = /\b(YEMEK KARTI|MULTINET|SODEXO|PLUXEE|TICKET|SETCARD|METROPOL|EDENRED)\b/.test(l) ? 'MEAL_CARD' : /\b(KREDI KARTI|BANKA KARTI|KART ILE|KREDI|KART|TEMASSIZ|POS)\b/.test(l) ? 'CARD' : /\bNAKIT\b/.test(l) ? 'CASH' : null;
    if (pm) {
      if (!pay || (end && !pay.amount)) pay = { m: pm, amount: end ? toDec(end[3]) : null, label: l.slice(0, 30) };
      continue;
    }
    if (!end || RESERVED.test(l)) continue;
    // Ürün satırı: ad + (isteğe bağlı oran) + tutar
    let name = l.slice(0, end.index).trim();
    let rate: number | null = null;
    const rm = name.match(/(?:%|\s[S5])\s?(\d{1,2})\s*$/);
    if (rm && KNOWN_VAT.has(Number(rm[1]))) {
      rate = Number(rm[1]);
      name = name.slice(0, rm.index).trim();
    }
    let qty: string | null = null;
    let price: string | null = null;
    const inline = name.match(qtyRe);
    if (inline) {
      qty = inline[1].replace(',', '.');
      price = fix(toDec(inline[2]));
      name = name.replace(qtyRe, '').trim();
    } else if (pendingQty) {
      qty = pendingQty.qty;
      price = pendingQty.price;
    }
    pendingQty = null;
    if ((name.match(/[A-Z]/g) ?? []).length < 2) continue;
    const t = toDec(end[3]);
    const checked = qty && price ? near(new Decimal(qty).times(price), t) : null;
    items.push({ name: name.slice(0, 80), quantity: qty, unitPrice: price, total: fix(t), vatRate: rate, checked });
  }

  // Çapraz kontroller
  const sum = items.reduce((a, x) => a.plus(x.total), new Decimal(0));
  const net = discount ? sum.minus(discount) : sum;
  let totalF: ReadField<string>;
  if (total && items.length && near(net, total.v)) totalF = f(fix(total.v), 95, `"${total.label}" satırı ürün satırlarının toplamıyla tutuyor`);
  else if (total && pay?.amount && near(pay.amount, total.v)) totalF = f(fix(total.v), 85, `"${total.label}" satırı ödeme tutarıyla tutuyor`);
  else if (total) totalF = f(fix(total.v), items.length ? 55 : 70, items.length ? `"${total.label}" satırı ürün toplamıyla (${fix(net)}) tutmuyor; kontrol edin` : `"${total.label}" satırından`);
  else if (pay?.amount && items.length && near(net, pay.amount)) totalF = f(fix(pay.amount), 75, 'Toplam satırı okunamadı; ödeme tutarı ürün toplamıyla tutuyor');
  else if (pay?.amount) totalF = f(fix(pay.amount), 45, 'Toplam satırı okunamadı; ödeme satırından alındı');
  else totalF = f<string>(null, 0, 'Genel toplam okunamadı; tutarı girin');

  const linesChecked = items.filter((x) => x.checked === true).length;
  const linesBad = items.filter((x) => x.checked === false).length;
  const linesF = items.length
    ? f(items, totalF.confidence >= 90 ? 90 : linesBad ? 45 : 60 + Math.min(20, linesChecked * 5), totalF.confidence >= 90 ? 'Satır toplamı genel toplamla tutuyor' : linesBad ? `${linesBad} satırda miktar × fiyat tutmuyor` : 'Satırlar okundu; toplamla doğrulanamadı')
    : f<ReceiptLine[]>(null, 0, 'Ürün satırı okunamadı');

  const vatSum = vat.reduce((a, x) => a.plus(x.amount), new Decimal(0));
  const vatF = vat.length ? f(vat, vatTotal && near(vatSum, new Decimal(vatTotal)) ? 90 : 60, vatTotal && near(vatSum, new Decimal(vatTotal)) ? 'Oran satırlarının toplamı toplam KDV ile tutuyor' : 'KDV satırları okundu; toplamla doğrulanamadı') : f<VatRow[]>(null, 0, 'KDV dökümü okunamadı');
  const vatTotalF = vatTotal ? f(vatTotal, vat.length && near(vatSum, new Decimal(vatTotal)) ? 90 : 70, 'Toplam KDV satırından') : vat.length ? f(fix(vatSum), 55, 'Toplam KDV satırı yok; oran satırlarının toplamı') : f<string>(null, 0, 'Toplam KDV okunamadı');
  const discountF = discount ? f(fix(discount), totalF.confidence >= 90 ? 90 : 65, 'İndirim/iskonto satırından') : f<string>(null, 0, 'İskonto yok veya okunamadı');
  const payF = pay ? f(pay.m, pay.amount && totalF.value && near(pay.amount, new Decimal(totalF.value)) ? 85 : 65, `"${pay.label.toLocaleLowerCase('tr-TR')}" satırından`) : f<PaymentMethod>(null, 0, 'Ödeme yöntemi okunamadı');

  const out: Omit<ReceiptRead, 'attention'> = { vendorName: vendor, taxId, documentNo, date, time: readTime(lines), lines: linesF, discount: discountF, vat: vatF, vatTotal: vatTotalF, total: totalF, paymentMethod: payF };
  // Taslak için önemli alanlar: boş veya güveni düşük olanlar
  const attention = (['total', 'date', 'vendorName', 'documentNo', 'paymentMethod'] as const).filter((k) => out[k].confidence < 60);
  return { ...out, attention };
}

// ---------------------------------------------------------------- öneriler

export interface CategoryOption {
  id: string;
  name: string;
}
export interface CategorySuggestion {
  categoryId: string;
  confidence: number;
  reason: string;
}

/** Anahtar sözcük grubu → gider başlığı adında aranan ifadeler (normText biçiminde) */
const CATEGORY_HINTS: { words: string[]; names: string[]; label: string }[] = [
  { words: ['AKARYAKIT', 'BENZIN', 'MOTORIN', 'DIZEL', 'LPG', 'OPET', 'SHELL', 'PETROL'], names: ['AKARYAKIT', 'YAKIT', 'ARAC'], label: 'akaryakıt' },
  { words: ['DETERJAN', 'CAMASIR', 'TEMIZLIK', 'COP POSETI', 'DEZENFEKTAN', 'SABUN', 'PECETE'], names: ['TEMIZLIK'], label: 'temizlik malzemesi' },
  { words: ['KIRTASIYE', 'KALEM', 'FOTOKOPI', 'TONER', 'DOSYA'], names: ['KIRTASIYE', 'OFIS'], label: 'kırtasiye' },
  { words: ['BARDAK', 'KAPAK', 'PIPET', 'AMBALAJ', 'KOLI', 'STREC'], names: ['AMBALAJ', 'SARF'], label: 'ambalaj ve sarf' },
  { words: ['SUT', 'SIMIT', 'EKMEK', 'PEYNIR', 'YUMURTA', 'KAHVE', 'CAY', 'SEKER', 'MEYVE', 'SEBZE', 'UN', 'YAG', 'GIDA', 'MARKET'], names: ['MUTFAK', 'GIDA', 'MARKET', 'HAMMADDE'], label: 'gıda ve mutfak' },
  { words: ['KARGO', 'KURYE', 'YURTICI', 'ARAS', 'MNG', 'PTT'], names: ['KARGO', 'NAKLIYE', 'KURYE'], label: 'kargo' },
  { words: ['OTOPARK'], names: ['OTOPARK', 'ARAC'], label: 'otopark' },
  { words: ['HIRDAVAT', 'AMPUL', 'VIDA', 'BOYA', 'TAMIR', 'TESISAT', 'BAKIM', 'ONARIM', 'SILIKON'], names: ['BAKIM', 'ONARIM', 'TADILAT', 'TAMIR'], label: 'bakım ve onarım' },
  { words: ['ECZANE', 'ILAC', 'ILK YARDIM'], names: ['SAGLIK', 'ILK YARDIM'], label: 'sağlık' },
  { words: ['TAKSI', 'OTOBUS', 'ULASIM', 'BILET', 'METRO'], names: ['ULASIM', 'YOL'], label: 'ulaşım' },
];

/**
 * Masraf kategorisi önerisi. Önce aynı VKN'li firmanın daha önce onaylanmış masraflarında en sık kullanılan başlık;
 * yoksa belgedeki sözcüklerden. Başlık yalnız mevcut listeden seçilir; eşleşme yoksa öneri yoktur.
 */
export function suggestCategory(read: Pick<ReceiptRead, 'vendorName' | 'taxId' | 'lines'>, text: string, categories: CategoryOption[], history: { taxId: string; categoryId: string; count: number }[]): CategorySuggestion | null {
  const ids = new Set(categories.map((c) => c.id));
  if (read.taxId.value && read.taxId.confidence >= 60) {
    const h = history.filter((x) => x.taxId === read.taxId.value && ids.has(x.categoryId)).sort((a, b) => b.count - a.count)[0];
    if (h) return { categoryId: h.categoryId, confidence: Math.min(90, 70 + h.count * 5), reason: `Bu firmanın onaylanmış ${h.count} masrafında kullanılan başlık` };
  }
  return categoryFromWords([text, read.vendorName.value ?? '', ...(read.lines.value ?? []).map((l) => l.name)].join(' '), categories, 'Belgede');
}

/** Paket 09.7: serbest metindeki sözcüklerden mevcut başlıklardan biri (ürün satırı adı için de kullanılır) */
export function categoryFromWords(text: string, categories: CategoryOption[], where = 'Satırda'): CategorySuggestion | null {
  const t = ` ${normText(text)} `;
  let best: { cat: CategoryOption; hits: number; label: string } | null = null;
  for (const g of CATEGORY_HINTS) {
    const hits = g.words.filter((w) => t.includes(` ${w} `) || t.includes(` ${w}`)).length;
    if (!hits) continue;
    const cat = g.names.map((n) => categories.find((c) => ` ${normText(c.name)} `.includes(` ${n}`))).find(Boolean);
    if (cat && (!best || hits > best.hits)) best = { cat, hits, label: g.label };
  }
  return best ? { categoryId: best.cat.id, confidence: Math.min(75, 40 + best.hits * 10), reason: `${where} ${best.label} sözcükleri (${best.hits})` } : null;
}

export interface CounterpartyOption {
  id: string;
  name: string;
  taxId: string | null;
}
export interface CounterpartyMatch {
  counterpartyId: string;
  confidence: number;
  reason: string;
}

const LEGAL = /\b(LTD|STI|SIRKETI|A S|AS|TIC|TICARET|SAN|SANAYI|VE|LIMITED|ANONIM|SENTETIK)\b/g;
const tokens = (s: string) => new Set(normText(s).replace(/[^A-Z0-9 ]/g, ' ').replace(LEGAL, ' ').split(' ').filter((x) => x.length > 1));

/** Cari eşleştirme: VKN birebir; yoksa unvan benzerliği (tek ve açık en iyi aday). Belirsizse eşleştirme yapılmaz. */
export function matchCounterparty(read: Pick<ReceiptRead, 'vendorName' | 'taxId'>, list: CounterpartyOption[]): CounterpartyMatch | null {
  if (read.taxId.value) {
    const hits = list.filter((c) => c.taxId === read.taxId.value);
    if (hits.length === 1) return { counterpartyId: hits[0].id, confidence: read.taxId.confidence >= 60 ? 95 : 70, reason: 'VKN aynı' };
  }
  if (!read.vendorName.value) return null;
  const a = tokens(read.vendorName.value);
  if (!a.size) return null;
  const scored = list
    .map((c) => {
      const b = tokens(c.name);
      const inter = [...a].filter((x) => b.has(x)).length;
      return { c, s: inter / new Set([...a, ...b]).size };
    })
    .filter((x) => x.s >= 0.5)
    .sort((x, y) => y.s - x.s);
  if (!scored.length || (scored[1] && scored[1].s === scored[0].s)) return null;
  return { counterpartyId: scored[0].c.id, confidence: Math.round(40 + scored[0].s * 30), reason: 'Unvan benzer (VKN ile doğrulanmadı)' };
}

/**
 * Ödeme yöntemi önerisinden şube masrafının ödeme kaynağı: fişte nakit yazıyorsa şube kasası önerilir. Kart veya yemek
 * kartında kimin kartı olduğu belgeden anlaşılmaz; öneri yapılmaz, kullanıcı seçer.
 */
export function suggestPaidFrom(m: ReadField<PaymentMethod>): { value: 'CASH' | null; hint: string | null } {
  if (m.value === 'CASH') return { value: 'CASH', hint: 'Fişte nakit ödeme görünüyor' };
  if (m.value === 'CARD') return { value: null, hint: 'Fişte kartla ödendiği görünüyor: şirket kartıyla mı, kendi kartınızla mı ödendiğini seçin (kasa değişmez)' };
  if (m.value === 'MEAL_CARD') return { value: null, hint: 'Fişte yemek kartıyla ödendiği görünüyor: kimin ödediğini seçin' };
  return { value: null, hint: null };
}
