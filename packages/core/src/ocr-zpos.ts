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
};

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

  const fields: ZPosFields = { date: readDate(lines), time: readTime(lines), terminal, reportNo, gross, refund, net, count };
  if (kind === 'POS' && !terminal.value) issues.push('POS raporunda terminal numarası okunamadı; cihazı siz seçin');
  if (!net.value) issues.push('Net tutar okunamadı; tutarı elle girin');
  return { kind, fields, issues };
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
