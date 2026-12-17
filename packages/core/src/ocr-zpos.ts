/**
 * Paket 08 — Z raporu ve POS gün sonu (kapanış/batch) raporundan alan okuma ve belge yönlendirme.
 *
 * Okunan her alan yalnız ÖNERİDİR (değer + 0–100 güven + gerekçe). Hiçbir alan girilmiş tutarın yerine yazılmaz,
 * terminal hiçbir zaman cihaza kendiliğinden atanmaz (yalnız son 4 hane karşılaştırma için verilir).
 * Güven sayıları kural tabanlı iç işarettir; gerçek belgelerle ölçülmüş doğruluk değildir.
 */
import { Decimal } from 'decimal.js';
import { normText, type DocType } from './branch';
import type { ReadField, ReceiptRead } from './ocr-receipt';

export type ZPosKind = 'Z' | 'POS';
export interface ZPosFields {
  date: ReadField<string>;
  time: ReadField<string>;
  /** Yalnız son 4 hane (tam terminal numarası saklanmaz) */
  terminal: ReadField<string>;
  reportNo: ReadField<string>;
  gross: ReadField<string>;
  refund: ReadField<string>;
  net: ReadField<string>;
  count: ReadField<number>;
  /** Paket 09.6: belge başlığındaki işletme adı (Z) */
  business: ReadField<string>;
  /** Z: nakit satış toplamı */
  cash: ReadField<string>;
  /** Z: kredi/banka kartı satış toplamı */
  card: ReadField<string>;
  /** Z: yemek kartı satış toplamı */
  mealCard: ReadField<string>;
  /** Z: indirim / iskonto */
  discount: ReadField<string>;
  /** Z: KDV dağılımı (oran + vergi tutarı) */
  vat: ReadField<{ rate: number; tax: string }[]>;
  /** POS: banka adı */
  bank: ReadField<string>;
  /** POS: üye işyeri numarasının yalnız son 4 hanesi */
  merchant: ReadField<string>;
}
export interface ZPosRead {
  kind: ZPosKind | null;
  fields: ZPosFields;
  /** Kullanıcıya gösterilecek uyarılar (çelişki, eksik) */
  issues: string[];
}
export const ZPOS_FIELD_LABEL: Record<keyof ZPosFields, string> = {
  date: 'Tarih',
  time: 'Saat',
  terminal: 'Terminal (son 4 hane)',
  reportNo: 'Rapor / batch no',
  gross: 'Brüt satış',
  refund: 'İade / iptal',
  net: 'Net tutar',
  count: 'İşlem adedi',
  business: 'İşletme',
  cash: 'Nakit satış',
  card: 'Kartlı satış',
  mealCard: 'Yemek kartı',
  discount: 'İndirim',
  vat: 'KDV dağılımı',
  bank: 'Banka',
  merchant: 'Üye işyeri (son 4 hane)',
};

/** Türkiye'de POS gün sonu raporlarında sık geçen banka adları (normText biçiminde) */
const BANKS: [RegExp, string][] = [
  [/\bAKBANK\b/, 'Akbank'],
  [/\bGARANTI\b/, 'Garanti BBVA'],
  [/\b(IS BANKASI|ISBANK|T IS BANKASI)\b/, 'İş Bankası'],
  [/\bYAPI KREDI\b/, 'Yapı Kredi'],
  [/\bZIRAAT\b/, 'Ziraat Bankası'],
  [/\bHALKBANK|HALK BANKASI\b/, 'Halkbank'],
  [/\bVAKIF/, 'VakıfBank'],
  [/\bQNB|FINANSBANK\b/, 'QNB'],
  [/\bDENIZBANK\b/, 'DenizBank'],
  [/\bTEB\b/, 'TEB'],
  [/\bING\b/, 'ING'],
  [/\bKUVEYT/, 'Kuveyt Türk'],
  [/\bALBARAKA\b/, 'Albaraka'],
  [/\bSEKERBANK\b/, 'Şekerbank'],
  [/\bODEABANK\b/, 'Odeabank'],
  [/\bPARAM\b/, 'Param'],
];
const MEAL = /\b(YEMEK KARTI|MULTINET|SODEXO|PLUXEE|TICKET|SETCARD|METROPOL|EDENRED)\b/;
const LABELISH = /\b(Z RAPOR|TARIH|SAAT|FIS|NO\b|RAPOR|GUN SONU|TERMINAL|BATCH|TOPLAM|KDV|ADEDI|VKN|VERGI|MERSIS|TEL)\b|\d{4,}/;

const f = <T>(value: T | null, confidence: number, reason: string): ReadField<T> => ({ value, confidence: value === null ? 0 : Math.max(0, Math.min(100, Math.round(confidence))), reason });
const AMOUNT = /(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d+\.\d{2})\s*(?:TL|₺)?\s*$/;
const toDec = (s: string) => new Decimal(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
const fix = (d: Decimal) => d.toFixed(2);

/** Belgedeki ilk geçerli tarih (GG.AA.YYYY, GG/AA/YYYY, GG-AA-YYYY veya normText sonrası boşluklu) */
export function readDate(lines: string[]): ReadField<string> {
  for (const l of lines) {
    const m = l.match(/\b(\d{2})[./ ](\d{2})[./ ](20\d{2})\b/);
    if (!m) continue;
    const iso = `${m[3]}-${m[2]}-${m[1]}`;
    const dt = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso) continue;
    return f(iso, /TARIH/.test(l) ? 90 : 70, /TARIH/.test(l) ? '"Tarih" etiketinden' : 'Belgedeki ilk geçerli tarih');
  }
  return f<string>(null, 0, 'Tarih okunamadı');
}

/** Saat (SS:DD, isteğe bağlı :SS). "SAAT" etiketi varsa güven yüksek. */
export function readTime(lines: string[]): ReadField<string> {
  for (const line of lines) {
    // Tarihin "16.12" kısmı saat sanılmasın
    const l = line.replace(/\b\d{2}[./ ]\d{2}[./ ]20\d{2}\b/g, ' ');
    const m = l.match(/\b([01]\d|2[0-3])[:.]([0-5]\d)(?::[0-5]\d)?\b(?!\s*(?:TL|₺|,))/);
    if (!m) continue;
    // Tutar gibi görünen "12.50" saat sayılmaz: ya SAAT etiketi ya ':' ayırıcı gerekir
    if (!/SAAT/.test(l) && !l.includes(`${m[1]}:${m[2]}`)) continue;
    return f(`${m[1]}:${m[2]}`, /SAAT/.test(l) ? 90 : 70, /SAAT/.test(l) ? '"Saat" etiketinden' : 'Belgedeki ilk saat ifadesi');
  }
  return f<string>(null, 0, 'Saat okunamadı');
}

function amountAfter(lines: string[], label: RegExp, exclude?: RegExp): { v: Decimal; line: string } | null {
  for (const l of lines) {
    if (!label.test(l) || (exclude && exclude.test(l))) continue;
    const m = l.match(AMOUNT);
    if (m) return { v: toDec(m[1]), line: l };
  }
  return null;
}

/** Z raporu veya POS gün sonu raporu metninden alanlar. kind belirlenemezse null döner (alanlar yine okunur). */
export function extractZPos(text: string, hint?: DocType | null): ZPosRead {
  const lines = text.split(/\r?\n/).map((l) => normText(l).trim()).filter(Boolean);
  const all = lines.join('\n');
  const zScore = (/\bZ RAPOR/.test(all) ? 3 : 0) + (/\bZ NO\b/.test(all) ? 2 : 0) + (/GUNLUK TOPLAM|MALI HAFIZA|KUMULATIF/.test(all) ? 1 : 0);
  const pScore = (/\b(BATCH|GRUP NO|GUN SONU|TERMINAL|TID|UYE ISYERI|ISYERI NO)\b/.test(all) ? 2 : 0) + (/\b(SATIS ADEDI|ISLEM ADEDI|TOPLAM SATIS)\b/.test(all) ? 1 : 0);
  const kind: ZPosKind | null = hint === 'Z_RAPORU' ? 'Z' : hint === 'POS_SLIP' ? 'POS' : zScore >= 3 && zScore > pScore ? 'Z' : pScore >= 2 && pScore > zScore ? 'POS' : null;
  const issues: string[] = [];

  // Terminal: yalnız son 4 hane; tam numara saklanmaz
  let terminal = f<string>(null, 0, 'Terminal numarası okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(?:TERMINAL(?: NO| ID)?|TID|TERM NO)\s*:?\s*([A-Z0-9]{4,20})\b/);
    if (m) {
      terminal = f(m[1].slice(-4), 80, '"Terminal" etiketinden (yalnız son 4 hane)');
      break;
    }
  }

  // Rapor no: Z NO, BATCH NO, GRUP NO, RAPOR NO
  let reportNo = f<string>(null, 0, 'Rapor numarası okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(Z NO|Z SAYACI|BATCH NO|BATCH|GRUP NO|RAPOR NO|KAPANIS NO)\s*:?\s*(\d{1,10})\b/);
    if (m) {
      reportNo = f(m[2].replace(/^0+(?=\d)/, ''), 85, `"${m[1].toLocaleLowerCase('tr-TR')}" etiketinden`);
      break;
    }
  }

  // Tutarlar. Kümülatif (mali hafıza) toplamlar günlük tutar değildir: hariç tutulur.
  const CUM = /KUMULATIF|MALI HAFIZA|GENEL TOPLAM KUM|ONCEKI/;
  const refundHit = amountAfter(lines, /(IADE|IPTAL)\b/, CUM); // baştaki sınır yok: OCR "IADE"yi "TIADE" okuyabiliyor
  // Öncelik: açık "net" etiketi > günlük/genel toplam > yalın "TOPLAM" satırı ("TOPLAM SATIS" brüttür)
  const netEx = new RegExp(`${CUM.source}|KDV|IADE|IPTAL`);
  const netHit = amountAfter(lines, /\b(NET TOPLAM|NET TUTAR|NET SATIS)\b/, netEx) ?? amountAfter(lines, /\b(GUNLUK TOPLAM|GENEL TOPLAM)\b/, netEx) ?? amountAfter(lines, /^TOPLAM\b/, new RegExp(`${netEx.source}|SATIS|ADEDI`));
  const grossHit = amountAfter(lines, /\b(BRUT|BRUT SATIS|SATIS TOPLAMI|TOPLAM SATIS|SATISLAR)\b/, new RegExp(`${CUM.source}|NET|IADE|IPTAL|ADEDI`));

  const refundV = refundHit?.v ?? null;
  let net = netHit ? f(fix(netHit.v), 75, `"${netHit.line.slice(0, 24).toLocaleLowerCase('tr-TR')}" satırından`) : f<string>(null, 0, 'Net tutar okunamadı');
  let gross = grossHit ? f(fix(grossHit.v), 70, `"${grossHit.line.slice(0, 24).toLocaleLowerCase('tr-TR')}" satırından`) : f<string>(null, 0, 'Brüt satış okunamadı');
  const refund = refundHit ? f(fix(refundHit.v), 70, 'İade/iptal satırından') : f<string>(null, 0, 'İade yok veya okunamadı');

  // Çapraz kontrol: brüt − iade = net
  if (grossHit && netHit) {
    const expected = grossHit.v.minus(refundV ?? 0);
    if (expected.minus(netHit.v).abs().lte('0.05')) {
      net = { ...net, confidence: 95, reason: 'Brüt − iade = net tutuyor' };
      gross = { ...gross, confidence: 90, reason: 'Brüt − iade = net tutuyor' };
    } else {
      net = { ...net, confidence: 50, reason: `Brüt − iade (${fix(expected)}) net ile tutmuyor; kontrol edin` };
      issues.push('Brüt, iade ve net tutarlar birbirini tutmuyor');
    }
  } else if (grossHit && !netHit && refundV === null) {
    net = f(fix(grossHit.v), 55, 'Net satırı yok; iade görülmediği için brüt tutar kullanıldı');
  }

  // İşlem adedi
  let count = f<number>(null, 0, 'İşlem adedi okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(FIS ADEDI|FIS SAYISI|ISLEM ADEDI|SATIS ADEDI|ISLEM SAYISI|ADET)\s*:?\s*(\d{1,6})\b(?![.,]\d)/);
    if (m) {
      count = f(Number(m[2]), 80, `"${m[1].toLocaleLowerCase('tr-TR')}" etiketinden`);
      break;
    }
  }

  // Paket 09.6 — işletme, ödeme dağılımı, indirim, KDV, banka, üye işyeri
  const top = kind === 'POS' ? undefined : lines.slice(0, 4).find((l) => /[A-Z]{3}/.test(l) && l.length >= 4 && !LABELISH.test(l) && !BANKS.some(([re]) => re.test(l)));
  const business = top ? f(top.slice(0, 60), 60, 'Belgenin ilk satırlarından') : f<string>(null, 0, 'İşletme adı okunamadı');
  const pay = (label: RegExp, ex: RegExp, name: string) => {
    const h = amountAfter(lines, label, ex);
    return { hit: h, field: h ? f(fix(h.v), 70, `"${name}" satırından`) : f<string>(null, 0, `${name} okunamadı`) };
  };
  const PAYEX = new RegExp(`${CUM.source}|IADE|IPTAL|ADEDI|ADET|PARA USTU|KDV`);
  const cashP = pay(/(^|\b)(NAKIT|NAKIT SATIS|NAKIT TOPLAM)\b/, PAYEX, 'Nakit');
  const cardP = pay(/\b(KREDI KARTI|BANKA KARTI|KART SATIS|KART TOPLAM|K KARTI|KREDI)\b/, new RegExp(`${PAYEX.source}|${MEAL.source}`), 'Kart');
  const mealP = pay(MEAL, PAYEX, 'Yemek kartı');
  const discP = pay(/\b(INDIRIM|ISKONTO)\b/, new RegExp(`${CUM.source}|ADEDI`), 'İndirim');
  let cash = cashP.field;
  let card = cardP.field;
  const mealCard = mealP.field;
  const discount = discP.field;

  const vatRows: { rate: number; tax: string }[] = [];
  for (const l of lines) {
    if (CUM.test(l) || !/\bKDV\b|\bTOPKDV\b/.test(l)) continue;
    const r = l.match(/%\s*(\d{1,2})\b|\b(\d{1,2})\s*%/);
    const a = l.match(AMOUNT);
    if (!r || !a) continue;
    const rate = Number(r[1] ?? r[2]);
    if (![0, 1, 8, 10, 18, 20].includes(rate) || vatRows.some((v) => v.rate === rate)) continue;
    vatRows.push({ rate, tax: fix(toDec(a[1])) });
  }
  const vat = vatRows.length ? f(vatRows, 70, `${vatRows.length} KDV oranı satırından`) : f<{ rate: number; tax: string }[]>(null, 0, 'KDV dağılımı okunamadı');

  let bank = f<string>(null, 0, 'Banka adı okunamadı');
  for (const [re, name] of BANKS) {
    if (re.test(all)) {
      bank = f(name, 75, 'Bilinen banka adından');
      break;
    }
  }
  let merchant = f<string>(null, 0, 'Üye işyeri numarası okunamadı');
  for (const l of lines) {
    const m = l.match(/\b(?:UYE ISYERI(?: NO)?|ISYERI NO|MERCHANT(?: ID| NO)?|UYE NO)\s*:?\s*([0-9]{5,20})\b/);
    if (m) {
      merchant = f(m[1].slice(-4), 80, '"Üye işyeri" etiketinden (yalnız son 4 hane)');
      break;
    }
  }

  // Çapraz kontrol (Z): nakit + kart + yemek kartı = net (iade düşülmüş) satış
  const netForPay = netHit?.v ?? (grossHit ? grossHit.v.minus(refundV ?? 0) : null);
  if (netForPay && cashP.hit && (cardP.hit || mealP.hit)) {
    const sum = cashP.hit.v.plus(cardP.hit?.v ?? 0).plus(mealP.hit?.v ?? 0);
    if (sum.minus(netForPay).abs().lte('0.05')) {
      cash = { ...cash, confidence: 90, reason: 'Nakit + kart + yemek kartı = net satış tutuyor' };
      if (cardP.hit) card = { ...card, confidence: 90, reason: 'Nakit + kart + yemek kartı = net satış tutuyor' };
    } else {
      cash = { ...cash, confidence: 50, reason: `Ödeme dağılımı toplamı (${fix(sum)}) net satış ile tutmuyor; kontrol edin` };
      issues.push('Nakit, kart ve yemek kartı toplamı net satışı tutmuyor');
    }
  } else if (netForPay && cashP.hit && !cardP.hit && !mealP.hit && cashP.hit.v.gt(netForPay.plus('0.05'))) {
    cash = { ...cash, confidence: 40, reason: 'Nakit satış toplam satıştan büyük okundu; kontrol edin' };
    issues.push('Nakit satış toplam satıştan büyük okundu');
  }

  const fields: ZPosFields = { date: readDate(lines), time: readTime(lines), terminal, reportNo, gross, refund, net, count, business, cash, card, mealCard, discount, vat, bank, merchant };
  if (kind === 'POS' && !terminal.value) issues.push('POS raporunda terminal numarası okunamadı; cihazı siz seçin');
  if (!net.value) issues.push('Net tutar okunamadı; tutarı elle girin');
  return { kind, fields, issues };
}

/**
 * Paket 09.6: POS raporunu şubenin tanımlı cihazlarıyla eşleştirir. Önce terminal son 4 hane; terminal okunamazsa ve
 * şubede o bankanın tek cihazı varsa banka adı (düşük güven). Atama YAPMAZ; kullanıcıya önerilir.
 */
export function matchDevice(read: ZPosRead, terminals: { id: string; last4: string | null; bank?: string | null }[]): { status: 'MATCH' | 'BANK_ONLY' | 'MISMATCH' | 'AMBIGUOUS' | 'UNKNOWN'; terminalId: string | null; reason: string } {
  const h = terminalHint(read, terminals);
  if (h.status === 'MATCH') return { status: 'MATCH', terminalId: h.terminalIds[0], reason: 'Terminal numarasının son 4 hanesi tutuyor' };
  if (h.status === 'AMBIGUOUS') return { status: 'AMBIGUOUS', terminalId: null, reason: 'Aynı son 4 haneli birden fazla cihaz var; cihazı seçin' };
  if (h.status === 'MISMATCH') return { status: 'MISMATCH', terminalId: null, reason: 'Rapordaki terminal şubenin cihazlarından biri değil' };
  const b = read.fields.bank.value;
  if (b) {
    const same = terminals.filter((t) => t.bank && normText(t.bank).includes(normText(b).split(' ')[0]));
    if (same.length === 1) return { status: 'BANK_ONLY', terminalId: same[0].id, reason: 'Terminal okunamadı; şubede bu bankanın tek cihazı var' };
  }
  return { status: 'UNKNOWN', terminalId: null, reason: 'Cihaz belirlenemedi; siz seçin' };
}

/** Okunan POS raporu terminali ile tanımlı cihazların son 4 hanesini karşılaştırır. Atama YAPMAZ; yalnız ipucu verir. */
export function terminalHint(read: ZPosRead, terminals: { id: string; last4: string | null }[]): { status: 'MATCH' | 'MISMATCH' | 'AMBIGUOUS' | 'UNKNOWN'; terminalIds: string[] } {
  const v = read.fields.terminal.value;
  if (!v) return { status: 'UNKNOWN', terminalIds: [] };
  const hits = terminals.filter((t) => t.last4 === v).map((t) => t.id);
  return { status: hits.length === 1 ? 'MATCH' : hits.length > 1 ? 'AMBIGUOUS' : 'MISMATCH', terminalIds: hits };
}

// ---------------------------------------------------------------- belge yönlendirme

export type DocRoute = 'EXPENSE_DRAFT' | 'PURCHASE_MATCH' | 'DELIVERY' | 'DAY_END' | 'PAYMENT_PROOF' | 'REVIEW';
export const DOC_ROUTE_LABEL: Record<DocRoute, string> = {
  EXPENSE_DRAFT: 'Masraf taslağı',
  PURCHASE_MATCH: 'Alış faturası: satın alma ve mal kabulüyle eşleştirme',
  DELIVERY: 'İrsaliye: teslim / mal kabulü',
  DAY_END: 'Gün sonu (Z / POS raporu)',
  PAYMENT_PROOF: 'Ödeme kanıtı (POS slipi / dekont)',
  REVIEW: 'Merkez incelemesi',
};
export interface RouteResult {
  route: DocRoute;
  reasons: string[];
  /** Otomatik değil, merkez incelemesi gerektiren durumlar (çoklu KDV, iskonto, iade, bölünmüş ödeme) */
  review: string[];
}

const SERVICE = /\b(HIZMET|KIRA|DANISMANLIK|BAKIM|ONARIM|TAMIR|TEMIZLIK|SERVIS|ISCILIK|KOMISYON|ABONELIK|ELEKTRIK|SU BEDELI|DOGALGAZ|INTERNET|TELEFON|NAKLIYE|KARGO|REKLAM|MUHASEBE|GUVENLIK)\b/;
const MATERIAL = /\b(KG|KOLI|PAKET|ADET|LT|GR|KASA|CUVAL|BIDON|UN|SEKER|SUT|PEYNIR|KAHVE|CAY|ET|TAVUK|YAG|SEBZE|MEYVE|AMBALAJ|BARDAK|PECETE)\b/;

/**
 * Belge türü + (varsa) okuma sonucuna göre hedef iş akışı. Fiş ve hizmet faturası masraf taslağına, malzeme faturası
 * satın alma/mal kabulüne, irsaliye teslime, Z raporu gün sonuna, POS slipi ve dekont ödeme kanıtına gider.
 * Çoklu KDV, iskonto, iade ve bölünmüş ödeme incelemeye işaretlenir; hiçbiri otomatik kayıt üretmez.
 */
export function routeDocument(type: DocType | null, read?: Pick<ReceiptRead, 'lines' | 'vat' | 'discount' | 'paymentMethod' | 'total'> | null, text = ''): RouteResult {
  const review: string[] = [];
  if (read) {
    if ((read.vat.value?.length ?? 0) > 1) review.push('Birden fazla KDV oranı var');
    if (read.discount.value && Number(read.discount.value) > 0) review.push('İskonto/indirim var');
    if ((read.lines.value ?? []).some((l) => Number(l.total) < 0) || /\b(IADE|IPTAL)\b/.test(normText(text))) review.push('İade veya iptal satırı var');
    const t = normText(text);
    const methods = [/\bNAKIT\b/.test(t), /\b(KREDI KARTI|BANKA KARTI|KART)\b/.test(t), /\b(YEMEK KARTI|MULTINET|SODEXO|PLUXEE|TICKET|SETCARD|METROPOL|EDENRED)\b/.test(t)].filter(Boolean).length;
    if (methods > 1) review.push('Birden fazla ödeme yöntemi (bölünmüş ödeme)');
  }
  switch (type) {
    case 'Z_RAPORU':
      return { route: 'DAY_END', reasons: ['Z raporu gün sonuna eklenir; satış tutarını değiştirmez'], review: [] };
    case 'POS_SLIP':
    case 'DEKONT':
      return { route: 'PAYMENT_PROOF', reasons: [type === 'DEKONT' ? 'Dekont ödeme kanıtıdır; ikinci gider üretmez' : 'POS slipi ödeme kanıtıdır; ikinci gider üretmez'], review: [] };
    case 'IRSALIYE':
      return { route: 'DELIVERY', reasons: ['İrsaliye mal teslimidir; gider veya ödeme değildir'], review };
    case 'FATURA': {
      const names = normText([...(read?.lines.value ?? []).map((l) => l.name), text].join(' '));
      const svc = SERVICE.test(names);
      const mat = MATERIAL.test(names);
      if (mat && !svc) return { route: 'PURCHASE_MATCH', reasons: ['Malzeme/ürün satırları: satın alma ve mal kabulüyle eşleştirilir'], review };
      if (svc && !mat) return { route: 'EXPENSE_DRAFT', reasons: ['Hizmet faturası: masraf taslağı'], review };
      return { route: 'REVIEW', reasons: ['Faturanın malzeme mi hizmet mi olduğu ayırt edilemedi'], review };
    }
    case 'FIS':
      return { route: 'EXPENSE_DRAFT', reasons: [review.length ? 'Fiş: masraf taslağı (merkez incelemesi işaretli)' : 'Fiş: masraf taslağı'], review };
    default:
      return { route: 'REVIEW', reasons: ['Belge türü belirlenemedi; türü seçin'], review };
  }
}

// ---------------------------------------------------------------- gün sonu kaynak karşılaştırması (Paket 09.6)

export interface SourceDiff {
  key: string;
  label: string;
  entered: string;
  read: string;
  diff: string;
}

/**
 * Personelin girdiği gün sonu tutarlarını Z ve POS raporlarından okunan tutarlarla karşılaştırır. Raporlar satış
 * OLUŞTURMAZ: satış yalnız gün sonu girişinden gelir (tek kaynak). Okunan tutar yoksa karşılaştırma yapılmaz (sıfır
 * sayılmaz). Fark 0,05 TL'yi aşarsa merkez incelemesine gönderilecek satırları döndürür.
 */
export function compareDayEndSources(input: {
  cashSales: string;
  totalSales: string;
  pos: { terminalId: string; name: string; entered: string | null }[];
  zRead?: { net: string | null; cash: string | null } | null;
  posReads: { terminalId: string; net: string | null }[];
}): SourceDiff[] {
  const out: SourceDiff[] = [];
  const push = (key: string, label: string, entered: Decimal, read: Decimal) => {
    const d = entered.minus(read);
    if (d.abs().gt('0.05')) out.push({ key, label, entered: fix(entered), read: fix(read), diff: fix(d) });
  };
  if (input.zRead?.net) push('Z_TOTAL', 'Z raporu toplam satış', new Decimal(input.totalSales), new Decimal(input.zRead.net));
  if (input.zRead?.cash) push('Z_CASH', 'Z raporu nakit satış', new Decimal(input.cashSales), new Decimal(input.zRead.cash));
  for (const p of input.pos) {
    const reads = input.posReads.filter((r) => r.terminalId === p.terminalId);
    // Aynı cihazın birden fazla raporu: hepsi okunduysa toplanır; biri okunamadıysa karşılaştırma yapılmaz
    if (!reads.length || reads.some((r) => r.net === null)) continue;
    const read = reads.reduce((s, r) => s.plus(r.net!), new Decimal(0));
    push(`POS:${p.terminalId}`, `${p.name} kapanış raporu`, new Decimal(p.entered ?? 0), read);
  }
  return out;
}
