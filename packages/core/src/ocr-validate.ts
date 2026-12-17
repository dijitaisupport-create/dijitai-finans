/**
 * Paket 09.3 — Finansal alan doğrulama.
 *
 * Okuma motorunun güveni tek başına doğruluk kanıtı sayılmaz. Her alan için:
 *  - biçim kontrolü (VKN sağlama hanesi, tarih geçerliliği, e-Fatura numara biçimi, Türkçe para biçimi),
 *  - belge içi çapraz kontroller (ara toplam − indirim = genel toplam, satır toplamı, KDV oranı × matrah,
 *    oran satırları ↔ toplam KDV, nakit + kart = toplam, nakit − para üstü),
 *  - bağlam kontrolü (gün sonu tarihi, bugünden ileri tarih),
 *  - motorun satır güveni (yalnız düşürücü etken)
 * birlikte değerlendirilir. Sonuç: OK (yeşil), WARN (sarı, kullanıcı doğrulamalı), MISSING (okunamadı; sıfır sayılmaz).
 * Hiçbir alan kendiliğinden düzeltilmez; tutarsızlıkta yalnız "beklenen" değer öneri olarak gösterilir.
 */
import { Decimal } from 'decimal.js';
import { normText, type DocType } from './branch';
import { extractReceipt, isValidVkn, PAYMENT_METHOD_LABEL, type ReceiptRead } from './ocr-receipt';
import { extractZPos } from './ocr-zpos';

export type FieldKey =
  | 'vendorName'
  | 'taxId'
  | 'receiptNo'
  | 'invoiceNo'
  | 'date'
  | 'time'
  | 'subtotal'
  | 'discount'
  | 'vatRates'
  | 'vatAmounts'
  | 'total'
  | 'paymentMethod'
  | 'cashAmount'
  | 'cardAmount'
  | 'change'
  | 'terminal'
  | 'zNo';

export const FIELD_LABEL: Record<FieldKey, string> = {
  vendorName: 'Firma unvanı',
  taxId: 'Vergi numarası',
  receiptNo: 'Fiş numarası',
  invoiceNo: 'Fatura numarası',
  date: 'Tarih',
  time: 'Saat',
  subtotal: 'Ara toplam',
  discount: 'İndirim',
  vatRates: 'KDV oranları',
  vatAmounts: 'KDV tutarları',
  total: 'Genel toplam',
  paymentMethod: 'Ödeme yöntemi',
  cashAmount: 'Nakit tutar',
  cardAmount: 'Kartlı ödeme',
  change: 'Para üstü',
  terminal: 'Terminal numarası',
  zNo: 'Z raporu numarası',
};

export type FieldStatus = 'OK' | 'WARN' | 'MISSING';
export const FIELD_STATUS_LABEL: Record<FieldStatus, string> = { OK: 'Doğrulandı', WARN: 'Kontrol edin', MISSING: 'Okunamadı' };

export interface FieldCheck {
  key: FieldKey;
  label: string;
  /** okunan değer (tutarlar 2 ondalık nokta ayraçlı, tarih YYYY-AA-GG); okunamadıysa null, asla "0" değil */
  value: string | null;
  /** 0–100, kural + çapraz kontrol + motor güveni birlikte */
  confidence: number;
  /** okuma motorunun ilgili satır güveni (bilgi amaçlı) */
  engineConf: number | null;
  status: FieldStatus;
  /** Türkçe açıklamalar (neden, tutarsızlık) */
  messages: string[];
  /** tutarsızlıkta hesaplanan beklenen değer (yalnız öneri) */
  expected?: string;
  /** belge türü için önemli alan mı; önemli alan WARN/MISSING ise kullanıcı doğrulamalı */
  required: boolean;
}

export interface CrossCheck {
  name: string;
  ok: boolean | null;
  message: string;
}

export interface ValidationResult {
  kind: DocType | null;
  fields: FieldCheck[];
  crossChecks: CrossCheck[];
  /** kullanıcı doğrulaması gereken alan anahtarları (önemli ve OK olmayan) */
  needsConfirm: FieldKey[];
  /** belge türü (İrsaliye/fatura ayrımı dahil) notu */
  notes: string[];
}

export interface ValidateContext {
  /** gün sonu veya masraf tarihi (YYYY-AA-GG); belge tarihi bundan uzaksa uyarı */
  businessDate?: string | null;
  /** bugün (YYYY-AA-GG, Europe/Istanbul); ileri tarih uyarısı */
  today?: string | null;
}

export interface EngineLine {
  text: string;
  conf: number;
}

const AMOUNT_END = /(-)?\s*\*?\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d+\.\d{2})\s*(?:TL|₺)?\s*$/;
const D = (s: string) => new Decimal(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
const fix = (d: Decimal) => d.toFixed(2);
const near = (a: Decimal, b: Decimal, tol = '0.05') => a.minus(b).abs().lte(tol);
const trMoney = (s: string) => new Decimal(s).toNumber().toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Türkçe para biçimi: 1.234,56 / 1234,56 / 1234.56 → "1234.56"; tanınmazsa null (sıfır değil) */
export function parseTrMoney(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim().replace(/\s*(TL|₺)$/i, '');
  if (/^-?\d{1,3}(\.\d{3})+,\d{2}$/.test(t) || /^-?\d+,\d{2}$/.test(t)) return fix(D(t));
  if (/^-?\d+\.\d{2}$/.test(t)) return fix(new Decimal(t));
  if (/^-?\d{1,3}(,\d{3})+\.\d{2}$/.test(t)) return fix(new Decimal(t.replace(/,/g, '')));
  return null;
}

/** e-Fatura / e-Arşiv numarası: 3 karakter seri + yıl + 9 hane sıra (16 karakter) */
export const INVOICE_NO_RE = /^[A-Z0-9]{3}20\d{2}\d{9}$/;

interface Extras {
  subtotal: string | null;
  cash: string | null;
  card: string | null;
  meal: string | null;
  change: string | null;
  terminal: string | null;
  zNo: string | null;
  receiptNo: string | null;
  invoiceNo: { value: string; labeled: boolean } | null;
  invoiceNoBroken: string | null;
  waybillNo: string | null;
  vatRates: number[];
  lineRates: { rate: number; total: string }[];
}

function extras(lines: string[]): Extras {
  const x: Extras = { subtotal: null, cash: null, card: null, meal: null, change: null, terminal: null, zNo: null, receiptNo: null, invoiceNo: null, invoiceNoBroken: null, waybillNo: null, vatRates: [], lineRates: [] };
  for (const l of lines) {
    const end = l.match(AMOUNT_END);
    const amt = end ? fix(D(end[2])) : null;
    if (/^ARA ?TOPLAM\b/.test(l) && amt) x.subtotal ??= amt;
    else if (/\bPARA USTU\b/.test(l) && amt) x.change ??= amt;
    else if (/\b(YEMEK KARTI|MULTINET|SODEXO|PLUXEE|TICKET|SETCARD|METROPOL|EDENRED)\b/.test(l) && amt) x.meal ??= amt;
    else if (/\b(KREDI KARTI|BANKA KARTI|KART ILE|KREDI|KART|TEMASSIZ)\b/.test(l) && amt && !/\bSATIS\b.*\bADET\b/.test(l)) x.card ??= amt;
    else if (/\bNAKIT\b/.test(l) && amt) x.cash ??= amt;
    const t = l.match(/\b(?:TERMINAL|TERM|TID|TERMINAL NO)\s*(?:NO)?\s*:?\s*([A-Z0-9]{6,12})\b/);
    if (t && /\d{4}/.test(t[1])) x.terminal ??= t[1];
    const z = l.match(/\bZ\s*(?:NO|RAPOR NO|SAYAC)\s*:?\s*(\d{1,6})\b/);
    if (z) x.zNo ??= z[1];
    const r = l.match(/\bFIS\s*(?:NO|NUMARASI)\s*:?\s*(\d{1,8})\b/);
    if (r) x.receiptNo ??= r[1];
    const w = l.match(/\bIRSALIYE\s*(?:NO|NUMARASI)\s*:?\s*([A-Z0-9-]{3,20})/);
    if (w) x.waybillNo ??= w[1];
    const inv = l.match(/\b(?:FATURA|BELGE)\s*(?:NO|NUMARASI)\s*:?\s*([A-Z0-9]{10,20})\b/);
    if (inv) {
      if (INVOICE_NO_RE.test(inv[1])) x.invoiceNo ??= { value: inv[1], labeled: true };
      else if (/^[A-Z0-9]{3}20\d{2}\d{6,11}$/.test(inv[1])) x.invoiceNoBroken ??= inv[1];
    } else if (!x.invoiceNo && !/IRSALIYE/.test(l)) {
      const any = l.match(/\b([A-Z]{3}20\d{2}\d{9})\b/);
      if (any) x.invoiceNo = { value: any[1], labeled: false };
    }
    const vr = l.match(/\bKDV\s*(?:%|&|S|5)?\s*(\d{1,2})\b|(?:%|&|\bS)\s?(\d{1,2})\s*KDV\b/);
    if (vr) {
      const rate = Number(vr[1] ?? vr[2]);
      if ([0, 1, 8, 10, 18, 20].includes(rate) && !x.vatRates.includes(rate)) x.vatRates.push(rate);
    }
  }
  return x;
}

/** Değerin geçtiği satırın motor güveni (bulunamazsa null) */
function engineConfFor(value: string | null, lines: EngineLine[] | undefined, alt?: string): number | null {
  if (!value || !lines?.length) return null;
  const needles = [value, alt].filter(Boolean).map((v) => normText(String(v)).replace(/\s+/g, ''));
  let best: number | null = null;
  for (const l of lines) {
    const t = normText(l.text).replace(/\s+/g, '');
    if (needles.some((n) => n && t.includes(n))) best = best === null ? l.conf : Math.min(best, l.conf);
  }
  return best;
}

const trAmountForms = (v: string) => {
  const d = new Decimal(v);
  const [i, f] = d.abs().toFixed(2).split('.');
  return { comma: `${i},${f}`, dotted: `${Number(i).toLocaleString('tr-TR')},${f}` };
};

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

const REQUIRED: Record<string, FieldKey[]> = {
  FIS: ['vendorName', 'date', 'total', 'paymentMethod'],
  FATURA: ['vendorName', 'taxId', 'invoiceNo', 'date', 'total', 'vatAmounts'],
  Z_RAPORU: ['date', 'zNo', 'total', 'cashAmount', 'cardAmount'],
  POS_SLIP: ['date', 'terminal', 'total'],
};

/** Belge türü tahmini (çağıran tür vermediyse) */
export function guessKind(text: string): DocType | null {
  const t = normText(text);
  if (/\bZ RAPORU\b|\bZ NO\b|\bGUN SONU RAPORU\b/.test(t)) return 'Z_RAPORU';
  if (/\b(GUN SONU|BATCH|TOPLU KAPANIS|KAPANIS)\b/.test(t) && /\b(TERMINAL|UYE ISYERI|POS)\b/.test(t)) return 'POS_SLIP';
  if (/\bIRSALIYE\b/.test(t) && !/\bFATURA\b/.test(t)) return 'IRSALIYE';
  if (/\b(E-?FATURA|E-?ARSIV|FATURA NO|ETTN)\b/.test(t)) return 'FATURA';
  return 'FIS';
}

export function validateDocument(input: { text: string; kind?: DocType | null; lines?: EngineLine[]; context?: ValidateContext }): ValidationResult {
  const kind = input.kind ?? guessKind(input.text);
  const norm = input.text.split(/\r?\n/).map((l) => normText(l).trim()).filter(Boolean);
  const r: ReceiptRead = extractReceipt(input.text);
  const x = extras(norm);
  const isZPos = kind === 'Z_RAPORU' || kind === 'POS_SLIP';
  const zp = isZPos ? extractZPos(input.text, kind) : null;
  const checks: CrossCheck[] = [];
  const notes: string[] = [];
  const fields = new Map<FieldKey, FieldCheck>();
  const req = new Set(REQUIRED[kind ?? 'FIS'] ?? REQUIRED.FIS);

  const put = (key: FieldKey, value: string | null, confidence: number, messages: string[], engineAlt?: string) => {
    const forms = value && /^-?\d+\.\d{2}$/.test(value) ? trAmountForms(value) : null;
    const engineConf = engineConfFor(forms ? forms.comma : value, input.lines, forms?.dotted ?? engineAlt);
    let conf = value === null ? 0 : confidence;
    const msgs = [...messages];
    if (engineConf !== null && engineConf < 70 && value !== null) {
      conf = Math.min(conf, 55 + Math.round(engineConf / 10));
      msgs.push(`Okuma motoru bu satırı düşük güvenle okudu (%${engineConf})`);
    }
    fields.set(key, { key, label: FIELD_LABEL[key], value, confidence: Math.round(conf), engineConf, status: value === null ? 'MISSING' : conf >= 80 ? 'OK' : 'WARN', messages: msgs, required: req.has(key) });
  };
  const warn = (key: FieldKey, message: string, expected?: string) => {
    const fc = fields.get(key);
    if (!fc) return;
    fc.messages.push(message);
    if (fc.status === 'OK') fc.status = 'WARN';
    fc.confidence = Math.min(fc.confidence, 50);
    if (expected) fc.expected = expected;
  };

  // --- Kimlik alanları
  put('vendorName', r.vendorName.value, r.vendorName.confidence, [r.vendorName.reason]);
  if (r.taxId.value) {
    put('taxId', r.taxId.value, r.taxId.confidence, [r.taxId.reason]);
    if (!isValidVkn(r.taxId.value)) warn('taxId', 'Vergi numarası sağlama hanesi tutmuyor; bir hane yanlış okunmuş olabilir');
  } else {
    const tc = norm.join(' ').match(/\b(?:VKN|TCKN|VERGI NO)\s*:?\s*(\d{9,12})\b/);
    put('taxId', tc ? tc[1] : null, tc ? 40 : 0, [tc ? (tc[1].length === 11 ? '11 hane: kişi kimlik numarası olabilir; vergi numarası 10 hanedir' : `Vergi numarası 10 hane olmalı, ${tc[1].length} hane okundu`) : r.taxId.reason]);
  }
  put('receiptNo', x.receiptNo, x.receiptNo ? 80 : 0, [x.receiptNo ? '"Fiş no" etiketinden' : 'Fiş numarası okunamadı']);
  if (x.invoiceNo) put('invoiceNo', x.invoiceNo.value, x.invoiceNo.labeled ? 92 : 75, [x.invoiceNo.labeled ? 'e-Fatura numara biçimi (seri + yıl + 9 hane) doğru' : 'Etiketsiz; e-Fatura numara biçiminde']);
  else if (x.invoiceNoBroken) {
    put('invoiceNo', x.invoiceNoBroken, 40, []);
    warn('invoiceNo', `e-Fatura numarası 16 karakter olmalı, ${x.invoiceNoBroken.length} karakter okundu; eksik veya fazla hane olabilir`);
  } else put('invoiceNo', null, 0, [kind === 'FATURA' ? 'Fatura numarası okunamadı' : 'Fatura numarası yok']);
  const wb = input.text.match(/[İI]RSAL[İI]YE\s*(?:NO|NUMARASI)\s*:?\s*([A-Za-z0-9][A-Za-z0-9-]{2,19})/i);
  if (wb) x.waybillNo = wb[1].toUpperCase();
  if (x.waybillNo) notes.push(`İrsaliye numarası (${x.waybillNo}) okundu; fatura numarası değildir`);
  if (x.waybillNo && x.invoiceNo && x.waybillNo === x.invoiceNo.value) warn('invoiceNo', 'Aynı numara irsaliye numarası olarak da geçiyor; fatura numarası olduğunu doğrulayın');

  // --- Tarih ve saat
  const dateF = zp ? zp.fields.date : r.date;
  put('date', dateF.value, dateF.confidence, [dateF.reason], dateF.value ? dateF.value.split('-').reverse().join('.') : undefined);
  if (dateF.value) {
    const today = input.context?.today;
    if (today && daysBetween(dateF.value, today) > 1) warn('date', 'Belge tarihi ileri bir tarih; yanlış okunmuş olabilir');
    if (today && daysBetween(today, dateF.value) > 400) warn('date', 'Belge tarihi bir yıldan eski; yanlış okunmuş olabilir');
    const bd = input.context?.businessDate;
    if (bd) {
      const diff = Math.abs(daysBetween(dateF.value, bd));
      const tol = isZPos ? 1 : 7;
      if (diff > tol) warn('date', `Belge tarihi ${dateF.value.split('-').reverse().join('.')} ile işlem günü ${bd.split('-').reverse().join('.')} arasında ${diff} gün fark var`, bd);
      checks.push({ name: 'Tarih ↔ işlem günü', ok: diff <= tol, message: diff <= tol ? 'Belge tarihi işlem günüyle uyumlu' : `${diff} gün fark` });
    }
  }
  const timeF = zp ? zp.fields.time : r.time;
  put('time', timeF.value, timeF.confidence, [timeF.reason]);

  // --- Tutarlar
  const totalV = zp ? (zp.fields.net.value ?? zp.fields.gross.value) : r.total.value;
  const totalC = zp ? (zp.fields.net.value ? zp.fields.net.confidence : zp.fields.gross.confidence) : r.total.confidence;
  put('total', totalV, totalC, [zp ? (zp.fields.net.value ? zp.fields.net.reason : zp.fields.gross.reason) : r.total.reason]);
  put('subtotal', x.subtotal, x.subtotal ? 75 : 0, [x.subtotal ? '"Ara toplam" satırından' : 'Ara toplam yok veya okunamadı']);
  put('discount', r.discount.value, r.discount.confidence, [r.discount.reason]);
  const rates = r.vat.value?.map((v) => v.rate) ?? x.vatRates;
  put('vatRates', rates.length ? rates.map((n) => `%${n}`).join(', ') : null, rates.length ? 85 : 0, [rates.length > 1 ? `Belgede ${rates.length} farklı KDV oranı var` : rates.length ? 'KDV oranı satırından' : 'KDV oranı okunamadı']);
  put('vatAmounts', r.vatTotal.value, r.vatTotal.confidence, [r.vatTotal.reason]);
  put('paymentMethod', r.paymentMethod.value ? PAYMENT_METHOD_LABEL[r.paymentMethod.value] : null, r.paymentMethod.confidence, [r.paymentMethod.reason]);
  put('cashAmount', x.cash, x.cash ? 75 : 0, [x.cash ? '"Nakit" satırından' : 'Nakit tutar yok veya okunamadı']);
  put('cardAmount', x.card, x.card ? 75 : 0, [x.card ? '"Kart" satırından' : 'Kartlı ödeme yok veya okunamadı']);
  put('change', x.change, x.change ? 75 : 0, [x.change ? '"Para üstü" satırından' : 'Para üstü yok']);
  const term = zp?.fields.terminal.value ?? (x.terminal ? x.terminal.slice(-4) : null);
  put('terminal', term, zp?.fields.terminal.value ? zp.fields.terminal.confidence : x.terminal ? 75 : 0, [term ? 'Terminal numarası (yalnız son 4 hane saklanır)' : 'Terminal numarası okunamadı']);
  const zNo = kind === 'Z_RAPORU' ? (zp?.fields.reportNo.value ?? x.zNo) : x.zNo;
  put('zNo', zNo, zNo ? (zp?.fields.reportNo.value ? zp.fields.reportNo.confidence : 75) : 0, [zNo ? '"Z no" satırından' : 'Z numarası yok']);

  // --- Çapraz kontroller
  const total = totalV ? new Decimal(totalV) : null;
  const items = r.lines.value ?? [];
  const itemSum = items.reduce((a, l) => a.plus(l.total), new Decimal(0));
  const disc = r.discount.value ? new Decimal(r.discount.value) : new Decimal(0);
  if (total && items.length) {
    const ok = near(itemSum.minus(disc), total);
    checks.push({ name: 'Ürün satırları ↔ genel toplam', ok, message: ok ? 'Satır toplamı (indirim düşülmüş) genel toplamla tutuyor' : `Satır toplamı ${trMoney(fix(itemSum.minus(disc)))}, genel toplam ${trMoney(totalV!)}` });
    if (!ok) warn('total', `Ürün satırlarının toplamı (${trMoney(fix(itemSum.minus(disc)))}) genel toplamla tutmuyor`);
  }
  if (x.subtotal && total) {
    const st = new Decimal(x.subtotal);
    const vatT = r.vatTotal.value ? new Decimal(r.vatTotal.value) : null;
    // Türk fişlerinde ara toplam genellikle KDV dahildir; KDV hariç ara toplamı da kabul et
    const ok = near(st.minus(disc), total) || (vatT !== null && near(st.minus(disc).plus(vatT), total));
    checks.push({ name: 'Ara toplam − indirim (+ KDV) = genel toplam', ok, message: ok ? 'Ara toplam, indirim ve genel toplam tutarlı' : `Ara toplam ${trMoney(x.subtotal)} − indirim ${trMoney(fix(disc))} genel toplamı (${trMoney(totalV!)}) vermiyor` });
    if (!ok) {
      warn('subtotal', 'Ara toplam, indirim ve genel toplam birbiriyle tutmuyor');
      warn('total', 'Ara toplam ve indirimle tutmuyor');
    }
  }
  // KDV: oran satırları ↔ toplam KDV
  const vatRows = r.vat.value ?? [];
  if (vatRows.length && r.vatTotal.value) {
    const s = vatRows.reduce((a, v) => a.plus(v.amount), new Decimal(0));
    const ok = near(s, new Decimal(r.vatTotal.value));
    checks.push({ name: 'KDV oran satırları ↔ toplam KDV', ok, message: ok ? 'Oran satırlarının toplamı toplam KDV ile tutuyor' : `Oran satırları ${trMoney(fix(s))}, toplam KDV ${trMoney(r.vatTotal.value)}` });
    if (!ok) warn('vatAmounts', 'KDV oran satırlarının toplamı toplam KDV ile tutmuyor');
  }
  // KDV: oran × matrah (KDV dahil satır tutarlarından). Satırların oranı biliniyorsa veya belgede tek oran varsa.
  if (r.vatTotal.value && items.length) {
    let expected: Decimal | null = null;
    const byRate = new Map<number, Decimal>();
    const singleRate = rates.length === 1 ? rates[0] : null;
    let unknown = false;
    for (const l of items) {
      const rate = l.vatRate ?? singleRate;
      if (rate === null) {
        unknown = true;
        break;
      }
      byRate.set(rate, (byRate.get(rate) ?? new Decimal(0)).plus(l.total));
    }
    if (!unknown && byRate.size) {
      // İndirim varsa oranlara satır tutarı oranında dağıtılır
      const gross = [...byRate.values()].reduce((a, b) => a.plus(b), new Decimal(0));
      expected = new Decimal(0);
      for (const [rate, base] of byRate) {
        const net = gross.isZero() ? base : base.minus(disc.times(base).div(gross));
        expected = expected.plus(net.times(rate).div(100 + rate));
      }
      expected = expected.toDecimalPlaces(2);
      const got = new Decimal(r.vatTotal.value);
      const ok = near(got, expected, '0.10');
      checks.push({ name: 'KDV oranı × KDV dahil tutar', ok, message: ok ? `Hesaplanan KDV ${trMoney(fix(expected))} okunanla tutuyor` : `Okunan KDV ${trMoney(r.vatTotal.value)}, satırlardan beklenen ${trMoney(fix(expected))}` });
      if (!ok) warn('vatAmounts', `Okunan KDV ${trMoney(r.vatTotal.value)}; satırlardaki oranlardan beklenen ${trMoney(fix(expected))}. Rakam yanlış okunmuş olabilir`, fix(expected));
    }
    if (total && new Decimal(r.vatTotal.value).gte(total)) warn('vatAmounts', 'KDV genel toplamdan büyük olamaz');
  }
  // Ödeme: nakit + kart (+ yemek kartı) − para üstü = toplam
  if (total && (x.cash || x.card || x.meal)) {
    const paid = [x.cash, x.card, x.meal].filter(Boolean).reduce((a, v) => a.plus(v!), new Decimal(0));
    const change = x.change ? new Decimal(x.change) : new Decimal(0);
    const ok = near(paid.minus(change), total);
    if (kind !== 'Z_RAPORU' || (x.cash && x.card)) {
      checks.push({ name: 'Nakit + kart − para üstü = toplam', ok, message: ok ? 'Ödeme tutarları toplamla tutuyor' : `Ödenen ${trMoney(fix(paid))} − para üstü ${trMoney(fix(change))} ≠ toplam ${trMoney(totalV!)}` });
      if (!ok) {
        if (x.cash) warn('cashAmount', 'Ödeme tutarları toplamla tutmuyor');
        if (x.card) warn('cardAmount', 'Ödeme tutarları toplamla tutmuyor');
      }
    }
    if (x.change && x.cash && new Decimal(x.change).gt(x.cash)) warn('change', 'Para üstü nakit tutardan büyük olamaz');
  }
  if (zp) for (const i of zp.issues) checks.push({ name: 'Rapor içi kontrol', ok: false, message: i });

  // Belge türüne göre uyarı: faturada vergi no zorunlu
  const list = [...fields.values()];
  for (const fc of list) if (fc.required && fc.status === 'MISSING') fc.messages.push('Bu belge türü için gerekli; elle girin');
  const needsConfirm = list.filter((fc) => fc.required && fc.status !== 'OK').map((fc) => fc.key);
  return { kind, fields: list, crossChecks: checks, needsConfirm, notes };
}

/** Kullanıcının girdiği tarih: GG.AA.YYYY veya YYYY-AA-GG → YYYY-AA-GG; tanınmazsa null */
export function parseUserDate(s: string): string | null {
  const t = s.trim();
  const m = t.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  const iso = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

const MONEY_KEYS = new Set<FieldKey>(['subtotal', 'discount', 'vatAmounts', 'total', 'cashAmount', 'cardAmount', 'change']);
/**
 * Test merkezi karşılaştırması: okunan değer belgedeki gerçek değerle aynı mı?
 * actual boşsa belgede bu alan yok demektir: okunmadıysa doğru, okunduysa yanlış (uydurma değer).
 */
export function compareField(key: FieldKey, read: string | null, actual: string | null): boolean {
  const a = actual?.trim() ? actual.trim() : null;
  if (a === null) return read === null;
  if (read === null) return false;
  if (MONEY_KEYS.has(key)) {
    const x = parseTrMoney(a) ?? (/^-?\d+$/.test(a) ? `${a}.00` : null);
    return x !== null && new Decimal(x).eq(read);
  }
  if (key === 'date') return parseUserDate(a) === read;
  if (key === 'vatRates') {
    const nums = (s: string) => [...s.matchAll(/\d{1,2}/g)].map((m) => Number(m[0])).sort((p, q) => p - q).join(',');
    return nums(a) === nums(read);
  }
  if (key === 'time') return a.replace('.', ':').padStart(5, '0') === read;
  if (key === 'vendorName') return normText(read).includes(normText(a)) || normText(a).includes(normText(read));
  if (key === 'paymentMethod') return normText(a) === normText(read);
  return normText(a).replace(/\s+/g, '') === normText(read).replace(/\s+/g, '');
}
