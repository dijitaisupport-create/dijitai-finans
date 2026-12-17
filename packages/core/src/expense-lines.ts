/**
 * Paket 09.7 — masraf belgesinin ürün satırları, çok kategorili dağılım ve masraf kartı önerisi.
 *
 * Kurallar: kasa/ödeme bir kez düşer (tek defter kaydı, kategori başına gider satırı); satırların toplamı masraf
 * tutarını tutmalıdır (tutmuyorsa dağılım reddedilir, uydurma düzeltme yapılmaz). Öneriler gerekçelidir ve yalnız
 * mevcut başlık, masraf kartı ve stok kalemleri arasından seçilir.
 */
import { Decimal } from 'decimal.js';
import { normText } from './branch';
import { categoryFromWords, type CategoryOption, type ReceiptLine } from './ocr-receipt';

export interface ExpenseLine {
  name: string;
  quantity: string | null;
  unit: string | null;
  unitPrice: string | null;
  discount: string | null;
  vatRate: number | null;
  total: string;
  categoryId: string | null;
  /** Öneri gerekçesi (kullanıcı değiştirebilir) */
  categoryReason?: string | null;
  stockItemId?: string | null;
}

const UNITS: [RegExp, string][] = [
  [/\b(\d+(?:[.,]\d+)?)\s*(KG|KILO)\b/, 'kg'],
  [/\b(\d+(?:[.,]\d+)?)\s*(GR|G)\b/, 'g'],
  [/\b(\d+(?:[.,]\d+)?)\s*(LT|L|LITRE)\b/, 'lt'],
  [/\b(\d+(?:[.,]\d+)?)\s*(ML)\b/, 'ml'],
  [/\b(PAKET|PK)\b/, 'paket'],
  [/\b(KOLI)\b/, 'koli'],
];
export function unitOf(name: string, quantity: string | null): string | null {
  const t = normText(name);
  for (const [re, u] of UNITS) if (re.test(t)) return u;
  return quantity ? 'adet' : null;
}

const norm = (s: string) => normText(s).replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Okunan satırlardan masraf satırları: kategori önceliği (1) aynı ürün adının daha önce onaylanmış satırlarda aldığı
 * başlık, (2) sözcük ipuçları, (3) belge geneli için önerilen başlık. Stok kalemi yalnız ad birebir eşleşirse önerilir.
 */
export function buildExpenseLines(
  lines: ReceiptLine[],
  categories: CategoryOption[],
  opts: { history?: { name: string; categoryId: string }[]; fallbackCategoryId?: string | null; stockItems?: { id: string; name: string }[] } = {},
): ExpenseLine[] {
  const ids = new Set(categories.map((c) => c.id));
  return lines
    .filter((l) => new Decimal(l.total).gt(0))
    .map((l) => {
      const key = norm(l.name);
      const h = (opts.history ?? []).find((x) => norm(x.name) === key && ids.has(x.categoryId));
      const w = h ? null : categoryFromWords(l.name, categories);
      const categoryId = h?.categoryId ?? w?.categoryId ?? (opts.fallbackCategoryId && ids.has(opts.fallbackCategoryId) ? opts.fallbackCategoryId : null);
      const stock = (opts.stockItems ?? []).find((s) => norm(s.name) === key);
      return {
        name: l.name.slice(0, 120),
        quantity: l.quantity,
        unit: unitOf(l.name, l.quantity),
        unitPrice: l.unitPrice,
        discount: null,
        vatRate: l.vatRate,
        total: new Decimal(l.total).toFixed(2),
        categoryId,
        categoryReason: h ? 'Bu ürün daha önce bu başlıkla onaylandı' : w ? w.reason : categoryId ? 'Belgenin genel başlığı' : null,
        stockItemId: stock?.id ?? null,
      };
    });
}

/** Satır toplamı − satır indirimleri = masraf tutarı mı? (0,05 TL tolerans) */
export function checkExpenseLines(lines: Pick<ExpenseLine, 'total' | 'discount'>[], amount: string): { ok: boolean; sum: string; diff: string } {
  const sum = lines.reduce((s, l) => s.plus(l.total).minus(l.discount ?? 0), new Decimal(0));
  const diff = new Decimal(amount).minus(sum);
  return { ok: diff.abs().lte('0.05'), sum: sum.toFixed(2), diff: diff.toFixed(2) };
}

/** Kategori başına tutar (gider satırları). Kuruş farkı en büyük parçaya eklenir; toplam her zaman masraf tutarıdır. */
export function splitByCategory(lines: Pick<ExpenseLine, 'total' | 'discount' | 'categoryId'>[], amount: string): { categoryId: string; amount: string }[] {
  const m = new Map<string, Decimal>();
  for (const l of lines) {
    if (!l.categoryId) throw new Error('Her satıra gider başlığı seçin');
    m.set(l.categoryId, (m.get(l.categoryId) ?? new Decimal(0)).plus(l.total).minus(l.discount ?? 0));
  }
  const parts = [...m.entries()].map(([categoryId, a]) => ({ categoryId, a }));
  const rest = new Decimal(amount).minus(parts.reduce((s, p) => s.plus(p.a), new Decimal(0)));
  if (parts.length) parts.sort((x, y) => y.a.cmp(x.a))[0].a = parts[0].a.plus(rest);
  return parts.map((p) => ({ categoryId: p.categoryId, amount: p.a.toFixed(2) }));
}

// ---------------------------------------------------------------- masraf kartı önerisi

/** Abone / tesisat / sözleşme hesap numarası (fatura metninden) */
export function extractSubscriberNo(text: string): string | null {
  for (const l of text.split(/\r?\n/).map(normText)) {
    const m = l.match(/\b(?:ABONE|TESISAT|SOZLESME HESAP|SOZLESME|MUSTERI|HIZMET) ?(?:NO|NUMARASI|NUMARA)\b\s*:?\s*([0-9]{5,20})\b/);
    if (m) return m[1];
  }
  return null;
}

export interface CardOption {
  id: string;
  name: string;
  businessId: string;
  branchId: string | null;
  categoryId: string;
  contractNo: string | null;
  counterpartyName: string | null;
  counterpartyTaxId: string | null;
  /** Bu dönem ödemesi var ve henüz kaydedilmedi */
  pendingThisPeriod: boolean;
  /** Bu kartla daha önce eşleştirilmiş (onaylanmış) şube masrafı sayısı */
  previousMatches: number;
}
export interface CardSuggestion {
  cardId: string;
  name: string;
  score: number;
  pending: boolean;
  reasons: string[];
}

/**
 * Düzenli masraf (elektrik, su, doğalgaz, internet, temizlik, tadilat…) için masraf kartı önerisi. Puan: abone/sözleşme
 * no (60), VKN (40), firma adı (20), şube (10), önceki eşleşme (10), bu dönem bekleyen kayıt (10). 40 altı öneri yok.
 */
export function suggestExpenseCard(input: { text: string; vendorName: string | null; taxId: string | null; businessId: string; branchId: string | null }, cards: CardOption[]): CardSuggestion | null {
  const sub = extractSubscriberNo(input.text);
  const vt = input.vendorName ? new Set(norm(input.vendorName).split(' ').filter((x) => x.length > 2 && !/^(LTD|STI|SIRKETI|TIC|SAN|ANONIM|DAGITIM|AS)$/.test(x))) : new Set<string>();
  let best: CardSuggestion | null = null;
  for (const c of cards) {
    if (c.businessId !== input.businessId) continue;
    if (c.branchId && input.branchId && c.branchId !== input.branchId) continue;
    const reasons: string[] = [];
    let score = 0;
    if (sub && c.contractNo && c.contractNo.replace(/\D/g, '') === sub) {
      score += 60;
      reasons.push('Abone/sözleşme numarası tutuyor');
    }
    if (input.taxId && c.counterpartyTaxId && input.taxId === c.counterpartyTaxId) {
      score += 40;
      reasons.push('Firmanın vergi numarası kartın tedarikçisiyle aynı');
    }
    const ct = norm([c.counterpartyName ?? '', c.name].join(' ')).split(' ');
    if (vt.size && ct.some((x) => vt.has(x))) {
      score += 20;
      reasons.push('Firma adı kartla benzer');
    }
    if (c.branchId && c.branchId === input.branchId) {
      score += 10;
      reasons.push('Aynı şubenin kartı');
    }
    if (c.previousMatches > 0) {
      score += 10;
      reasons.push(`Daha önce ${c.previousMatches} kez bu kartla eşleşti`);
    }
    if (c.pendingThisPeriod) {
      score += 10;
      reasons.push('Bu ay için bekleyen kayıt var');
    }
    if (score >= 40 && (!best || score > best.score)) best = { cardId: c.id, name: c.name, score: Math.min(100, score), pending: c.pendingThisPeriod, reasons };
  }
  return best;
}
