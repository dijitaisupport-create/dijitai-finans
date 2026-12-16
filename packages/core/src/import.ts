import { createHash } from 'node:crypto';
import { money } from './money';
import { isValidDate } from './period';

/** Türkçe veya uluslararası sayı biçimini kanonik "1234.56" biçimine çevirir. */
export function parseAmount(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? money(raw).toFixed(2) : null;
  let s = String(raw).trim().replace(/\s|₺|TL|TRY/gi, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    neg = !neg;
    s = s.slice(1);
  }
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    // Son görünen ayraç ondalıktır
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma > -1) {
    const decimals = s.length - lastComma - 1;
    if ((s.match(/,/g) ?? []).length > 1 || decimals === 3) return null; // belirsiz: 1,234 binlik mi ondalık mı?
    s = s.replace(',', '.');
  } else if (lastDot > -1) {
    const dots = (s.match(/\./g) ?? []).length;
    const decimals = s.length - lastDot - 1;
    if (dots > 1) s = s.replace(/\./g, ''); // 1.234.567 → binlik ayraç
    else if (decimals === 3) return null; // 1.234 belirsiz
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const v = money(s);
  return (neg ? v.neg() : v).toFixed(2);
}

/** dd.MM.yyyy, dd/MM/yyyy, yyyy-MM-dd veya Excel Date → YYYY-MM-DD */
export function parseDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return null;
    return `${raw.getUTCFullYear()}-${String(raw.getUTCMonth() + 1).padStart(2, '0')}-${String(raw.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(raw).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let out: string | null = null;
  if (m) out = `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  if (m) out = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return out && isValidDate(out) ? out : null;
}

export const IMPORT_FIELDS = ['date', 'amount', 'direction', 'description', 'reference', 'category', 'counterparty', 'branch', 'activity'] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

const SYNONYMS: Record<ImportField, string[]> = {
  date: ['tarih', 'islem tarihi', 'işlem tarihi', 'date', 'valor', 'valör', 'belge tarihi'],
  amount: ['tutar', 'miktar', 'amount', 'islem tutari', 'işlem tutarı', 'tutar (tl)', 'borç/alacak'],
  direction: ['yon', 'yön', 'tip', 'tür', 'tur', 'borc/alacak', 'b/a', 'direction'],
  description: ['aciklama', 'açıklama', 'description', 'detay'],
  reference: ['referans', 'dekont no', 'fis no', 'fiş no', 'belge no', 'reference', 'ref', 'islem no', 'işlem no'],
  category: ['kategori', 'gider turu', 'gider türü', 'hesap', 'category'],
  branch: ['sube', 'şube', 'branch'],
  counterparty: ['cari', 'cari adı', 'cari adi', 'cari unvan', 'cari ünvan', 'müşteri', 'musteri', 'tedarikçi', 'tedarikci', 'firma', 'karşı taraf', 'karsi taraf', 'gönderen/alıcı', 'alıcı/gönderen', 'counterparty'],
  activity: ['faaliyet', 'activity'],
};

function norm(s: string): string {
  return s.toLocaleLowerCase('tr-TR').trim().replace(/\s+/g, ' ');
}

/** Cari adı karşılaştırması: büyük/küçük harf, fazla boşluk ve noktalama farkı yok sayılır. Bulanık eşleştirme yapılmaz. */
export function normalizeName(s: string): string {
  return s.toLocaleLowerCase('tr-TR').replace(/[.,;:'"()]/g, ' ').trim().replace(/\s+/g, ' ');
}

/** Başlıklara göre sütun eşleme önerisi (kullanıcı onaylar veya değiştirir) */
export function suggestMapping(headers: string[]): Partial<Record<ImportField, string>> {
  const out: Partial<Record<ImportField, string>> = {};
  for (const f of IMPORT_FIELDS) {
    const hit = headers.find((h) => SYNONYMS[f].includes(norm(h)));
    if (hit) out[f] = hit;
  }
  return out;
}

export interface ParsedRow {
  rowNumber: number;
  date: string | null;
  amount: string | null;
  description: string | null;
  reference: string | null;
  category: string | null;
  counterparty: string | null;
  branch: string | null;
  activity: string | null;
  errors: string[];
  fingerprint: string;
}

const str = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

/**
 * Satırları eşlemeye göre doğrular. Yön sütunu varsa "Borç/Gider/Çıkış" negatif,
 * "Alacak/Gelir/Giriş" pozitif kabul edilir (hesabın bakış açısından giriş +).
 * Parmak izi: hesap + tarih + tutar + referans + açıklama + aynı içerikteki sıra.
 * Yalnızca tarih ve tutar ile eşleştirme yapılmaz.
 */
export function parseRows(records: Record<string, unknown>[], mapping: Partial<Record<ImportField, string>>, accountScope: string): ParsedRow[] {
  const seen = new Map<string, number>();
  return records.map((rec, i) => {
    const errors: string[] = [];
    const get = (f: ImportField) => (mapping[f] ? rec[mapping[f] as string] : undefined);
    const date = parseDate(get('date'));
    if (!date) errors.push('Tarih okunamadı (GG.AA.YYYY veya YYYY-AA-GG bekleniyor)');
    let amount = parseAmount(get('amount'));
    if (amount === null) errors.push('Tutar okunamadı (örn. 1.234,56)');
    else if (money(amount).isZero()) errors.push('Tutar sıfır olamaz');
    const dir = str(get('direction'));
    if (amount && dir) {
      const n = norm(dir);
      if (/(borç|borc|gider|çıkış|cikis|ödeme|odeme|^b$)/.test(n)) amount = money(amount).abs().neg().toFixed(2);
      else if (/(alacak|gelir|giriş|giris|tahsilat|^a$)/.test(n)) amount = money(amount).abs().toFixed(2);
      else errors.push(`Yön anlaşılamadı: ${dir}`);
    }
    const description = str(get('description'));
    const reference = str(get('reference'));
    if (!reference && !description) errors.push('Referans veya açıklama gerekli (yalnız tarih ve tutarla eşleştirme yapılmaz)');
    const base = [accountScope, date, amount, reference ?? '', (description ?? '').toLocaleLowerCase('tr-TR')].join('|');
    const occ = (seen.get(base) ?? 0) + 1;
    seen.set(base, occ);
    const fingerprint = createHash('sha256').update(`${base}|${occ}`).digest('hex');
    return { rowNumber: i + 2, date, amount, description, reference, category: str(get('category')), counterparty: str(get('counterparty')), branch: str(get('branch')), activity: str(get('activity')), errors, fingerprint };
  });
}

export function fileDigest(buf: Buffer | Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Basit RFC4180 CSV ayrıştırıcı; ; veya , ayracını otomatik algılar. Boş satırlar korunur (satır numarası için). */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).slice(0, 20);
  const count = (re: RegExp) => lines.reduce((n, l) => n + (l.match(re) ?? []).length, 0);
  const delim = count(/;/g) > count(/,/g) ? ';' : count(/\t/g) > count(/,/g) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (q) {
      if (c === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const cellText = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? 'tarih' : String(v).trim());

/**
 * Başlık satırını bulur: banka ekstrelerinde başlıktan önce unvan, hesap no gibi satırlar olabilir.
 * İlk 20 satırda bilinen sütun adlarıyla en çok eşleşen satır (en az 2 eşleşme) seçilir;
 * yoksa en az iki dolu hücresi olan ilk satır. 0 tabanlı indeks döner.
 */
export function detectHeaderRow(rows: unknown[][], maxScan = 20): number {
  const all = Object.values(SYNONYMS).flat();
  let best = -1;
  let bestHits = 1;
  for (let i = 0; i < Math.min(rows.length, maxScan); i++) {
    const hits = new Set(rows[i].map((c) => norm(cellText(c))).filter((c) => c && all.includes(c))).size;
    if (hits > bestHits) {
      best = i;
      bestHits = hits;
    }
  }
  if (best >= 0) return best;
  const first = rows.findIndex((r) => r.filter((c) => cellText(c) !== '').length >= 2);
  return first >= 0 ? first : 0;
}

export interface Table {
  headers: string[];
  records: Record<string, unknown>[];
  /** Her kaydın dosyadaki 1 tabanlı satır numarası */
  rowNumbers: number[];
  /** Başlığın dosyadaki 1 tabanlı satır numarası */
  headerRow: number;
}

/** Ham satırlardan başlık + kayıt tablosu. Boş başlık "Sütun N", tekrar eden başlık "Ad (2)" olur. */
export function tableFromRows(rows: unknown[][], headerIdx = detectHeaderRow(rows)): Table {
  const raw = (rows[headerIdx] ?? []).map(cellText);
  while (raw.length && raw[raw.length - 1] === '') raw.pop();
  const used = new Map<string, number>();
  const headers = raw.map((h, i) => {
    const base = h || `Sütun ${i + 1}`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
  const records: Record<string, unknown>[] = [];
  const rowNumbers: number[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r.some((c) => cellText(c) !== '')) continue;
    records.push(Object.fromEntries(headers.map((h, j) => [h, r[j] ?? ''])));
    rowNumbers.push(i + 1);
  }
  return { headers, records, rowNumbers, headerRow: headerIdx + 1 };
}

/** CSV metnini tabloya çevirir (başlık satırı otomatik bulunur) */
export function parseCsv(text: string, headerRow?: number): { headers: string[]; records: Record<string, string>[]; rowNumbers: number[]; headerRow: number } {
  const rows = parseCsvRows(text);
  const t = tableFromRows(rows, headerRow ? headerRow - 1 : detectHeaderRow(rows));
  return t as { headers: string[]; records: Record<string, string>[]; rowNumbers: number[]; headerRow: number };
}

export type RowPostAs = 'COLLECTION' | 'SALE' | 'PAYABLE_PAYMENT' | 'EXPENSE' | 'POS_SETTLEMENT' | 'SKIP';
export interface RowSuggestion {
  /** Önerilen tür; null ise genel ayar kullanılır, yalnız uyarı vardır */
  postAs: RowPostAs | null;
  category: string | null;
  reason: string;
}

/** Banka açıklamaları çoğu zaman büyük harf ve Türkçe karaktersizdir: karşılaştırma için sadeleştir */
function fold(s: string): string {
  return s
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

const OUT_RULES: { re: RegExp; category: string; word: string }[] = [
  { re: /\b(komisyon\w*|masraf\w*|bsmv|hesap isletim\w*|kart aidat\w*|eft ucret\w*|havale ucret\w*|fast ucret\w*)\b/, category: 'Banka masrafı ve komisyon', word: 'banka masrafı/komisyon' },
  { re: /\b(elektrik|enerjisa|ck enerji|aydem|gediz elektrik|bedas|ayedas|uedas|tedas)\b/, category: 'Elektrik', word: 'elektrik' },
  { re: /\b(su idaresi|iski|aski|izsu|buski|su faturasi)\b/, category: 'Su', word: 'su' },
  { re: /\b(dogalgaz|dogal gaz|igdas|baskentgaz|enerya|izmirgaz)\b/, category: 'Doğalgaz', word: 'doğalgaz' },
  { re: /\b(turk telekom|turkcell|vodafone|superonline|ttnet|internet)\b/, category: 'İnternet ve telefon', word: 'internet/telefon' },
];
/** Gider sayılmaması gereken ödemeler: öneri yapılmaz, uyarılır */
const NOT_EXPENSE = /\b(kdv|muhtasar|stopaj|sgk|ssk|kredi taksit\w*|kredi odeme\w*|maas\w*)\b/;

/**
 * Banka/kasa satırı için tür önerisi. Kullanıcı önizlemede değiştirebilir; öneri hiçbir zaman otomatik
 * birleştirme veya yeni kayıt sebebi değildir. Cari eşleşmesi anahtar kelimeden önce gelir (faturası girilmiş
 * tedarikçiye ödeme gider değil borç ödemesidir).
 */
export function suggestRowClass(p: { amount: string | null; description?: string | null; reference?: string | null; counterpartyMatched: boolean; categories: string[]; cardCategories?: string[] }): RowSuggestion | null {
  if (!p.amount) return null;
  const out = Number(p.amount) < 0;
  const text = fold(`${p.description ?? ''} ${p.reference ?? ''}`);
  if (/\b(virman|hesaplar arasi|kendi hesab\w*)\b/.test(text)) {
    return { postAs: null, category: null, reason: 'Açıklamada virman geçiyor: kendi hesaplarınız arasındaysa “Hesaplar arası transfer” seçip karşı hesabı belirtin.' };
  }
  if (p.counterpartyMatched) {
    return out
      ? { postAs: 'PAYABLE_PAYMENT', category: null, reason: 'Cari eşleşti: tedarikçiye borç ödemesi (gider faturadan gelir, ikinci kez yazılmaz).' }
      : { postAs: 'COLLECTION', category: null, reason: 'Cari eşleşti: müşteriden alacak tahsilatı.' };
  }
  if (out) {
    const ne = text.match(NOT_EXPENSE);
    if (ne) return { postAs: null, category: null, reason: `Açıklamada “${ne[1]}” geçiyor: vergi, SGK, kredi veya maaş ödemesi gider olarak yazılmamalı; ilgili ekrandan girilmeli veya muhasebeciyle kontrol edilmeli.` };
    for (const r of OUT_RULES) {
      const m = text.match(r.re);
      if (m && p.cardCategories?.includes(r.category)) {
        return { postAs: null, category: null, reason: `Açıklamada “${m[1]}” geçiyor ve ${r.category} için masraf kartı var: ödemeyi kartta kaydettiyseniz bu satırı “Aktarma” yapın, kaydetmediyseniz ${r.category} gideri seçin. İkisi birden gideri iki kez düşer.` };
      }
      if (m && p.categories.includes(r.category)) return { postAs: 'EXPENSE', category: r.category, reason: `Açıklamada “${m[1]}” geçiyor: ${r.word} gideri olabilir.${r.category === 'Banka masrafı ve komisyon' ? '' : " Faturası e-Fatura'dan borç olarak girildiyse borç ödemesi seçin."}` };
    }
    return null;
  }
  if (/\b(pos|uye isyeri|kredi karti|toplu blokesiz|blokeli)\b/.test(text)) {
    return { postAs: null, category: null, reason: 'POS geçişi olabilir: kart satışları bankaya geçince Gün sonu ekranından POS geçişi olarak kaydedilmeli; tahsilat olarak aktarmak POS bakiyesini açık bırakır.' };
  }
  return null;
}
