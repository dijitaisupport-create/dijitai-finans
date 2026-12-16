/**
 * Paket 04 — şube operasyonu için saf kurallar: belge sınıflandırma ve alan okuma, benzer belge (mükerrer) tespiti,
 * çalışma saatine göre iş günü ve geç açılış/kapanış, şube masrafı onay kararı. Veritabanı ve ağ erişimi yoktur.
 */
import { Decimal } from 'decimal.js';

export type DocType = 'FIS' | 'FATURA' | 'IRSALIYE' | 'Z_RAPORU' | 'POS_SLIP' | 'DEKONT' | 'DIGER';
export const DOC_TYPE_LABEL: Record<DocType, string> = {
  FIS: 'Fiş',
  FATURA: 'Fatura',
  IRSALIYE: 'İrsaliye',
  Z_RAPORU: 'Z raporu',
  POS_SLIP: 'POS slipi',
  DEKONT: 'Dekont',
  DIGER: 'Diğer',
};

/** Türkçe büyük harf, aksansız karşılaştırma metni */
export function normText(s: string): string {
  return s
    .toLocaleUpperCase('tr-TR')
    .replace(/İ/g, 'I')
    .replace(/Ş/g, 'S')
    .replace(/Ğ/g, 'G')
    .replace(/Ü/g, 'U')
    .replace(/Ö/g, 'O')
    .replace(/Ç/g, 'C')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

/** Anahtar sözcükler (normText biçiminde) ve ağırlıkları */
const RULES: Record<Exclude<DocType, 'DIGER'>, [string | RegExp, number][]> = {
  Z_RAPORU: [[/\bZ RAPOR/, 6], [/\bZ NO\b/, 4], ['GUNLUK TOPLAM', 3], ['MALI HAFIZA', 3], [/\bZ SAYAC/, 3], ['KUMULATIF', 2], ['FIS SAYISI', 2]],
  POS_SLIP: [['ONAY KODU', 4], ['PROVIZYON', 4], ['TERMINAL', 3], [/\bBATCH\b/, 3], ['ISYERI NO', 3], [/\bSLIP\b/, 4], [/\*{4} ?\*{0,4} ?\d{4}/, 3], ['KART ILE', 2], [/\bPOS\b/, 2], ['TEMASSIZ', 2], ['CHIP', 1]],
  FATURA: [[/\bE ?FATURA\b/, 5], [/\bE ?ARSIV\b/, 5], ['ETTN', 5], ['FATURA NO', 4], [/\bFATURA\b/, 3], ['FATURA TARIHI', 3], ['MAL HIZMET', 2], ['ODENECEK TUTAR', 2]],
  IRSALIYE: [[/\bE ?IRSALIYE\b/, 5], ['SEVK IRSALIYE', 6], [/\bIRSALIYE\b/, 4], ['SEVK TARIHI', 3], ['TESLIM ALAN', 2], ['TESLIM EDEN', 2], ['ARAC PLAKA', 2]],
  DEKONT: [[/\bDEKONT\b/, 5], [/\bEFT\b/, 3], ['HAVALE', 3], [/\bFAST\b/, 2], ['ALICI IBAN', 4], [/\bIBAN\b/, 2], ['GONDEREN', 2], ['ISLEM TUTARI', 2], ['ISLEM TARIHI', 1]],
  FIS: [[/\bFIS NO\b/, 4], [/\bTOPKDV\b/, 4], [/\bFIS\b/, 3], [/\bOKC\b/, 3], ['NAKIT', 1], [/\bTOPLAM\b/, 1], [/\bKDV\b/, 1]],
};

export interface Classification {
  type: DocType;
  /** 0–100: ölçülebilir payda = eşleşen anahtar ağırlığı; metin yoksa en çok 50 */
  confidence: number;
  /** Neden: eşleşen anahtarlar (ekranda sade Türkçe) */
  reasons: string[];
  source: 'USER' | 'AUTO';
}

function score(text: string): { type: DocType; points: number; hits: string[] }[] {
  const t = normText(text);
  return (Object.keys(RULES) as (keyof typeof RULES)[]).map((type) => {
    let points = 0;
    const hits: string[] = [];
    for (const [k, w] of RULES[type]) {
      const ok = typeof k === 'string' ? t.includes(k) : k.test(t);
      if (ok) {
        points += w;
        hits.push(typeof k === 'string' ? k.toLocaleLowerCase('tr-TR') : k.source.includes('\\*') ? 'maskeli kart numarası' : k.source.replace(/\\b/g, '').replace(/ \?/g, ' ').trim().toLocaleLowerCase('tr-TR'));
      }
    }
    // İrsaliyeli fatura bir faturadır
    if (type === 'IRSALIYE' && t.includes('IRSALIYELI FATURA')) points = Math.max(0, points - 4);
    return { type, points, hits };
  });
}

/**
 * Belge türü: kullanıcı seçtiyse o kullanılır (öneri yalnız bilgi). Seçim yoksa okunan metin, yoksa dosya adı.
 * Yeterli işaret yoksa DIGER ve düşük güven döner; uydurma tür üretilmez.
 */
export function classifyDocument(input: { fileName?: string | null; text?: string | null; userType?: DocType | null }): Classification {
  if (input.userType) return { type: input.userType, confidence: 100, reasons: ['Kullanıcı seçti'], source: 'USER' };
  const text = input.text?.trim();
  const base = (input.fileName ?? '').replace(/\.[a-z0-9]+$/i, '');
  const s = score(text ? `${text}\n${base}` : base);
  s.sort((a, b) => b.points - a.points);
  const [best, second] = s;
  if (!best || best.points < 3) return { type: 'DIGER', confidence: 0, reasons: [text ? 'Belgede tanınan bir işaret yok' : 'Okunan metin yok; tür seçilmeli'], source: 'AUTO' };
  const margin = best.points - (second?.points ?? 0);
  const raw = Math.min(95, 35 + best.points * 6 + margin * 4);
  const confidence = text ? raw : Math.min(50, raw);
  return { type: best.type, confidence, reasons: best.hits.slice(0, 4), source: 'AUTO' };
}

/** Türkçe tutar metnini (1.234,56 / 1234,56 / 1234.56) ondalık metne çevirir */
export function parseTrAmount(s: string): string | null {
  const m = s.replace(/[*₺TL\s]/gi, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(m)) return null;
  // tr-TR: "1.250" bin iki yüz elli; "1.250,00" ve "1250,00" aynı tutardır
  const v = m.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(m) ? m.replace(/\./g, '').replace(',', '.') : m;
  const d = new Decimal(v);
  return d.isFinite() && d.gt(0) ? d.toFixed(2) : null;
}

export interface Extracted {
  date: string | null;
  total: string | null;
  documentNo: string | null;
  taxId: string | null;
}

/** Okunan metinden öneri alanlar. Kesin değil; kullanıcı onaylar. Kişisel kimlik numarası (11 hane) okunmaz. */
export function extractFields(text: string): Extracted {
  const t = normText(text);
  let date: string | null = null;
  const dm = t.match(/\b(\d{2})[./](\d{2})[./](20\d{2})\b/);
  if (dm) {
    const [, d, m, y] = dm;
    const iso = `${y}-${m}-${d}`;
    const dt = new Date(`${iso}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso) date = iso;
  }
  let total: string | null = null;
  for (const re of [/(?:GENEL TOPLAM|ODENECEK TUTAR|TOPLAM TUTAR|ISLEM TUTARI)\s*:?\s*\*?\s*([\d.,]+)/, /\bTOPLAM\s*:?\s*\*?\s*([\d.,]+)/, /\bTUTAR\s*:?\s*\*?\s*([\d.,]+)/]) {
    const m = t.match(re);
    if (m) {
      total = parseTrAmount(m[1].replace(/[.,]$/, ''));
      if (total) break;
    }
  }
  const no = t.match(/\b(?:FATURA NO|FIS NO|BELGE NO|Z NO|IRSALIYE NO|ETTN)\s*:?\s*([A-Z0-9-]{1,40})/);
  const tax = t.match(/\b(?:VKN|VERGI NO|VERGI KIMLIK NO)\s*:?\s*(\d{10})\b/);
  return { date, total, documentNo: no ? no[1] : null, taxId: tax ? tax[1] : null };
}

/**
 * Benzer belge: aynı tür, aynı belge numarası ve aynı toplam (ve varsa aynı vergi no). Yalnız tarih ve tutar eşitliği
 * mükerrer sayılmaz (CLAUDE.md: sadece tarih ve tutarla otomatik birleştirme yapma).
 */
export function isLikelyDuplicate(a: { type: DocType | null; extracted: Extracted | null }, b: { type: DocType | null; extracted: Extracted | null }): boolean {
  if (!a.extracted || !b.extracted || !a.type || a.type !== b.type || a.type === 'DIGER') return false;
  const x = a.extracted;
  const y = b.extracted;
  if (!x.documentNo || !y.documentNo || x.documentNo !== y.documentNo) return false;
  if (!x.total || !y.total || !new Decimal(x.total).eq(y.total)) return false;
  if (x.taxId && y.taxId && x.taxId !== y.taxId) return false;
  return true;
}

// ---------------------------------------------------------------- çalışma saatleri

export interface DayHours {
  /** 1 = Pazartesi … 7 = Pazar */
  weekday: number;
  closed: boolean;
  /** "SS:DD" */
  opensAt: string | null;
  closesAt: string | null;
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const isoWeekday = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Yerel saat (ör. Europe/Istanbul) bileşenleri */
export function localParts(now: Date, tz: string): { date: string; minute: number } {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const g = (k: string) => p.find((x) => x.type === k)!.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, minute: (Number(g('hour')) % 24) * 60 + Number(g('minute')) };
}

/**
 * İş günü: gece yarısını geçen kapanışta (ör. 10:00–02:00) saat 02:00'den önceki işlem önceki güne aittir.
 * Saat tanımlı değilse takvim günü.
 */
export function businessDate(hours: DayHours[], local: { date: string; minute: number }): string {
  const y = addDays(local.date, -1);
  const yh = hours.find((h) => h.weekday === isoWeekday(y));
  if (yh && !yh.closed && yh.opensAt && yh.closesAt && minutes(yh.closesAt) < minutes(yh.opensAt) && local.minute < minutes(yh.closesAt) + 120) return y;
  return local.date;
}

export interface ShiftTiming {
  /** Planlı açılış/kapanış (yerel "SS:DD"), tanımsızsa null */
  opensAt: string | null;
  closesAt: string | null;
  closedDay: boolean;
  late: boolean;
  /** Geç kalınan dakika (açılışta) veya kapanıştan sonra geçen dakika */
  minutes: number;
}

/** Açılış geç mi: planlı açılış + tolerans sonrası. Kapalı günde açılış "kapalı gün" olarak işaretlenir. */
export function openTiming(hours: DayHours[], bDate: string, local: { date: string; minute: number }, graceMin = 30): ShiftTiming {
  const h = hours.find((x) => x.weekday === isoWeekday(bDate));
  if (!h) return { opensAt: null, closesAt: null, closedDay: false, late: false, minutes: 0 };
  if (h.closed || !h.opensAt || !h.closesAt) return { opensAt: null, closesAt: null, closedDay: true, late: false, minutes: 0 };
  const now = local.date === bDate ? local.minute : local.minute + 1440;
  const diff = now - minutes(h.opensAt);
  return { opensAt: h.opensAt, closesAt: h.closesAt, closedDay: false, late: diff > graceMin, minutes: Math.max(0, diff) };
}

/** Kapanış geç mi: planlı kapanış + tolerans sonrası (gece yarısını geçen kapanış dikkate alınır) */
export function closeTiming(hours: DayHours[], bDate: string, local: { date: string; minute: number }, graceMin = 60): ShiftTiming {
  const h = hours.find((x) => x.weekday === isoWeekday(bDate));
  if (!h || h.closed || !h.opensAt || !h.closesAt) return { opensAt: h?.opensAt ?? null, closesAt: h?.closesAt ?? null, closedDay: !!h?.closed, late: false, minutes: 0 };
  const close = minutes(h.closesAt) + (minutes(h.closesAt) < minutes(h.opensAt) ? 1440 : 0);
  const now = local.date === bDate ? local.minute : local.minute + 1440;
  const diff = now - close;
  return { opensAt: h.opensAt, closesAt: h.closesAt, closedDay: false, late: diff > graceMin, minutes: Math.max(0, diff) };
}

// ---------------------------------------------------------------- şube masrafı onayı

export interface ApprovalInput {
  amount: string;
  autoApproveLimit: string;
  dailyAutoLimit: string | null;
  /** Bugün bu şubede kendiliğinden onaylanmış toplam (bu masraf hariç) */
  autoApprovedToday: string;
  documentRequiredAbove: string;
  hasDocument: boolean;
  /** Personel cebinden ödenen masraf her zaman merkez onayı ister */
  paidFrom: PaidFrom;
  /** Benzer belge bulunduysa kendiliğinden onay yapılmaz */
  duplicateSuspect: boolean;
  /** Müşteri ayarı: kapalıysa limit ne olursa olsun her şube masrafı merkez onayına gider (verilmezse açık sayılır) */
  autoApproveEnabled?: boolean;
}

/**
 * Masrafı kim/ne ödedi (Paket 08): şube kasası, şirket kartı, personelin kendi cebi (iade edilir) veya veresiye
 * (tedarikçiye borç). Yalnız şube kasası şube kasasını azaltır; diğerleri gider + borç olarak yazılır.
 */
export type PaidFrom = 'CASH' | 'COMPANY_CARD' | 'EMPLOYEE' | 'CREDIT';
export const PAID_FROM_LABEL: Record<PaidFrom, string> = { CASH: 'Şube kasası', COMPANY_CARD: 'Şirket kartı', EMPLOYEE: 'Personelin kendi cebi (iade edilir)', CREDIT: 'Veresiye (tedarikçiye borç)' };

export const AUTO_APPROVE_OFF_REASON = 'Kendiliğinden onay kapalı: her şube masrafı merkez onayına gider';

export interface ApprovalDecision {
  auto: boolean;
  /** Merkez onayı gerekiyorsa sade Türkçe neden(ler) */
  reasons: string[];
  documentMissing: boolean;
}

const tlf = (v: Decimal) => `${v.toNumber().toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`;

export function approvalDecision(i: ApprovalInput): ApprovalDecision {
  const amount = new Decimal(i.amount);
  const reasons: string[] = [];
  const limit = new Decimal(i.autoApproveLimit);
  const docLimit = new Decimal(i.documentRequiredAbove);
  const documentMissing = !i.hasDocument && amount.gt(docLimit);
  if (i.autoApproveEnabled === false) reasons.push(AUTO_APPROVE_OFF_REASON);
  else if (limit.lte(0)) reasons.push('Bu şubede her masraf merkez onayı ister');
  else if (amount.gt(limit)) reasons.push(`Tutar kendiliğinden onay sınırını (${tlf(limit)}) aşıyor`);
  if (i.autoApproveEnabled !== false && i.dailyAutoLimit !== null && limit.gt(0) && amount.lte(limit)) {
    const after = new Decimal(i.autoApprovedToday).plus(amount);
    if (after.gt(i.dailyAutoLimit)) reasons.push(`Günlük kendiliğinden onay toplamı (${tlf(new Decimal(i.dailyAutoLimit))}) aşılıyor`);
  }
  if (documentMissing) reasons.push(docLimit.gt(0) ? `${tlf(docLimit)} üstündeki masrafta belge gerekli` : 'Belge eklenmedi');
  if (i.paidFrom === 'EMPLOYEE') reasons.push('Personel kendi cebinden ödedi; iade merkez onayıyla yapılır');
  if (i.paidFrom === 'COMPANY_CARD') reasons.push('Şirket kartıyla ödendi; kart borcu merkez onayıyla yazılır');
  if (i.paidFrom === 'CREDIT') reasons.push('Veresiye alım; tedarikçi borcu merkez onayıyla yazılır');
  if (i.duplicateSuspect) reasons.push('Benzer bir belge daha önce yüklenmiş');
  return { auto: reasons.length === 0, reasons, documentMissing };
}
