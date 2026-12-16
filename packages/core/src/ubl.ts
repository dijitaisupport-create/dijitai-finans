import { XMLParser } from 'fast-xml-parser';
import { Decimal, money } from './money';
import { isValidDate } from './period';

/**
 * UBL-TR (GİB e-Fatura / e-Arşiv) fatura XML okuyucu. Entegratörden bağımsızdır:
 * NetteFatura ve diğer entegratörlerin indirdiği resmî XML aynı şemayı kullanır.
 * Yalnız yönetim için gereken alanlar okunur; vergi beyanı üretilmez.
 */
export interface UblParty {
  name: string;
  /** 10 haneli VKN. Gerçek kişi (TCKN) ise kişisel veri olduğu için saklanmaz */
  taxId: string | null;
  isPerson: boolean;
}
export interface UblLine {
  name: string;
  quantity: string | null;
  unit: string | null;
  amount: string;
  taxPercent: string | null;
  /** Birim fiyat (KDV hariç): PriceAmount, yoksa tutar / miktar. Hesaplanamazsa null */
  unitPrice: string | null;
}
export interface UblInvoice {
  ettn: string;
  number: string;
  issueDate: string;
  dueDate: string | null;
  profile: string | null;
  typeCode: string | null;
  currency: string;
  supplier: UblParty;
  customer: UblParty;
  lineExtension: string;
  taxExclusive: string;
  taxAmount: string;
  withholding: string;
  payable: string;
  lines: UblLine[];
  notes: string[];
  /** İrsaliye (DespatchDocumentReference): malzeme alımında faturaya bağlı sevk belgesi */
  waybill: { number: string; date: string | null } | null;
}

export class UblError extends Error {}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ['InvoiceLine', 'PartyIdentification', 'TaxTotal', 'WithholdingTaxTotal', 'Note', 'PaymentMeans', 'TaxSubtotal'].includes(name),
  processEntities: true,
});

type Node = Record<string, unknown> | string | undefined;
const get = (n: unknown, ...path: string[]): Node => {
  let cur: unknown = n;
  for (const p of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = Array.isArray(cur) ? (cur[0] as Record<string, unknown>)?.[p] : (cur as Record<string, unknown>)[p];
  }
  return cur as Node;
};
const text = (n: unknown): string | null => {
  if (n === null || n === undefined) return null;
  if (typeof n === 'string' || typeof n === 'number') return String(n).trim() || null;
  if (typeof n === 'object' && '#text' in (n as Record<string, unknown>)) return String((n as Record<string, unknown>)['#text']).trim() || null;
  return null;
};
const amt = (n: unknown, field: string, required = true): string => {
  const t = text(n);
  if (t === null) {
    if (required) throw new UblError(`${field} okunamadı`);
    return '0.00';
  }
  if (!/^-?\d+(\.\d+)?$/.test(t)) throw new UblError(`${field} sayı değil: ${t}`);
  return money(t).toDecimalPlaces(2).toFixed(2);
};

function party(p: unknown, label: string): UblParty {
  const node = get(p, 'Party');
  if (!node) throw new UblError(`${label} bilgisi yok`);
  const ids = (get(node, 'PartyIdentification') ? ((node as Record<string, unknown>).PartyIdentification as unknown[]) : []).map((x) => get(x, 'ID'));
  let taxId: string | null = null;
  let isPerson = false;
  for (const id of ids) {
    const scheme = typeof id === 'object' && id ? String((id as Record<string, unknown>)['@schemeID'] ?? '').toUpperCase() : '';
    const v = text(id);
    if (scheme === 'VKN' && v && /^\d{10}$/.test(v)) taxId = v;
    if (scheme === 'TCKN') isPerson = true;
  }
  const orgName = text(get(node, 'PartyName', 'Name'));
  const person = get(node, 'Person');
  const personName = person ? [text(get(person, 'FirstName')), text(get(person, 'FamilyName'))].filter(Boolean).join(' ') : '';
  const name = (orgName || personName || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new UblError(`${label} adı yok`);
  return { name: name.slice(0, 200), taxId: isPerson && !taxId ? null : taxId, isPerson: isPerson && !taxId };
}

/** XML metnini okur. Fatura değilse veya zorunlu alan eksikse UblError fırlatır. */
export function parseUblInvoice(xml: string): UblInvoice {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new UblError('Dosyada izin verilmeyen DOCTYPE/ENTITY tanımı var');
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    throw new UblError('XML okunamadı');
  }
  const inv = doc.Invoice as Record<string, unknown> | undefined;
  if (!inv) throw new UblError('Bu dosya bir UBL fatura (Invoice) değil');
  const ettn = text(inv.UUID);
  if (!ettn || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(ettn)) throw new UblError('ETTN (UUID) okunamadı');
  const number = text(inv.ID);
  if (!number) throw new UblError('Fatura numarası okunamadı');
  const issueDate = text(inv.IssueDate);
  if (!issueDate || !isValidDate(issueDate)) throw new UblError('Fatura tarihi okunamadı');
  const pm = (inv.PaymentMeans as unknown[] | undefined) ?? [];
  const due = pm.map((p) => text(get(p, 'PaymentDueDate'))).find((d) => d && isValidDate(d)) ?? text(get(inv, 'PaymentTerms', 'PaymentDueDate'));
  const total = get(inv, 'LegalMonetaryTotal');
  if (!total) throw new UblError('Fatura toplamları (LegalMonetaryTotal) yok');
  const taxTotals = (inv.TaxTotal as unknown[] | undefined) ?? [];
  const taxAmount = taxTotals.reduce<ReturnType<typeof money>>((s, t) => s.plus(amt(get(t, 'TaxAmount'), 'KDV tutarı', false)), money(0));
  const wTotals = (inv.WithholdingTaxTotal as unknown[] | undefined) ?? [];
  const withholding = wTotals.reduce<ReturnType<typeof money>>((s, t) => s.plus(amt(get(t, 'TaxAmount'), 'Tevkifat tutarı', false)), money(0));
  const lines = ((inv.InvoiceLine as unknown[] | undefined) ?? []).slice(0, 500).map((l) => {
    const q = get(l, 'InvoicedQuantity');
    const pct = text(get(l, 'TaxTotal', 'TaxSubtotal', 'Percent'));
    const lineAmount = amt(get(l, 'LineExtensionAmount'), 'Satır tutarı', false);
    const priceText = text(get(l, 'Price', 'PriceAmount'));
    const qty = text(q);
    let unitPrice: string | null = null;
    if (priceText && /^\d+(\.\d+)?$/.test(priceText)) unitPrice = money(priceText).toDecimalPlaces(4).toFixed(4);
    else if (qty && /^\d+(\.\d+)?$/.test(qty) && !money(qty).isZero()) unitPrice = money(lineAmount).div(qty).toDecimalPlaces(4).toFixed(4);
    return {
      name: (text(get(l, 'Item', 'Name')) ?? '').slice(0, 200),
      quantity: text(q),
      unit: q && typeof q === 'object' ? String((q as Record<string, unknown>)['@unitCode'] ?? '') || null : null,
      amount: lineAmount,
      taxPercent: pct,
      unitPrice,
    };
  });
  const currency = (text(inv.DocumentCurrencyCode) ?? 'TRY').toUpperCase();
  const wbNumber = text(get(inv, 'DespatchDocumentReference', 'ID'));
  const wbDate = text(get(inv, 'DespatchDocumentReference', 'IssueDate'));
  const waybill = wbNumber ? { number: wbNumber.slice(0, 60), date: wbDate && isValidDate(wbDate) ? wbDate : null } : null;
  return {
    ettn: ettn.toLowerCase(),
    number,
    issueDate,
    dueDate: due && isValidDate(due) && due >= issueDate ? due : null,
    profile: text(inv.ProfileID),
    typeCode: text(inv.InvoiceTypeCode),
    currency,
    supplier: party(inv.AccountingSupplierParty, 'Satıcı'),
    customer: party(inv.AccountingCustomerParty, 'Alıcı'),
    lineExtension: amt(get(total, 'LineExtensionAmount'), 'Mal/hizmet toplamı', false),
    taxExclusive: amt(get(total, 'TaxExclusiveAmount'), 'Vergiler hariç tutar'),
    taxAmount: taxAmount.toFixed(2),
    withholding: withholding.toFixed(2),
    payable: amt(get(total, 'PayableAmount'), 'Ödenecek tutar'),
    lines,
    notes: ((inv.Note as unknown[] | undefined) ?? []).map(text).filter(Boolean).slice(0, 5) as string[],
    waybill,
  };
}

/** Fiyat karşılaştırması için kalem adı: büyük/küçük harf, boşluk ve noktalama farkı yok sayılır */
export const priceKey = (name: string, unit: string | null) => `${name.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${unit ?? ''}`;

export interface PriceChange {
  name: string;
  unit: string | null;
  previousPrice: string;
  currentPrice: string;
  /** Yüzde değişim, bir ondalık */
  changePct: string;
}

/**
 * Aynı tedarikçinin önceki faturasıyla birim fiyat karşılaştırması. Yalnız aynı ad ve birimdeki kalemler karşılaştırılır;
 * eşleşmeyen kalem için uyarı üretilmez (uydurma karşılaştırma yok). Eşik varsayılan %15.
 */
export function priceChanges(current: Pick<UblLine, 'name' | 'unit' | 'unitPrice'>[], previous: Pick<UblLine, 'name' | 'unit' | 'unitPrice'>[], thresholdPct = 15): PriceChange[] {
  const prev = new Map<string, string>();
  for (const l of previous) if (l.unitPrice && l.name) prev.set(priceKey(l.name, l.unit), l.unitPrice);
  const out: PriceChange[] = [];
  const seen = new Set<string>();
  for (const l of current) {
    if (!l.unitPrice || !l.name) continue;
    const k = priceKey(l.name, l.unit);
    const p = prev.get(k);
    if (!p || seen.has(k) || money(p).isZero()) continue;
    seen.add(k);
    const pct = money(l.unitPrice).minus(p).div(p).times(100);
    if (pct.abs().gte(thresholdPct)) out.push({ name: l.name, unit: l.unit, previousPrice: money(p).toFixed(2), currentPrice: money(l.unitPrice).toFixed(2), changePct: pct.toDecimalPlaces(1).toFixed(1) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Akıllı fatura analizi: birim dönüşümü, son üç uygun faturanın medyanı, miktar ve fiyat etkisinin ayrımı,
// geçen yıl aynı dönem ve diğer tedarikçilerin fiyatı. Eksik veride uyarı üretmez.
// ---------------------------------------------------------------------------

export interface PriceSettings {
  /** Kalem birim fiyatı bu oranda değişirse uyarı (%) */
  unitPricePct: number;
  /** Fatura toplamı (fiyat kaynaklı) bu oranda değişirse uyarı (%) */
  totalPct: number;
  /** Masraf kartında tahminden sapma (%) */
  estimatePct: number;
  /** Fiyat farkının parasal etkisi bunun altındaysa uyarı üretilmez (TL) */
  minEffect: number;
}
export const DEFAULT_PRICE_SETTINGS: PriceSettings = { unitPricePct: 15, totalPct: 30, estimatePct: 20, minEffect: 100 };

/** UBL birim kodları → temel birim ve çarpan. Bilinmeyen kod kendi başına temel birim sayılır. */
const UNIT_BASE: Record<string, { base: string; f: number; label: string }> = {
  KGM: { base: 'KGM', f: 1, label: 'kg' }, GRM: { base: 'KGM', f: 0.001, label: 'kg' }, TNE: { base: 'KGM', f: 1000, label: 'kg' },
  LTR: { base: 'LTR', f: 1, label: 'lt' }, MLT: { base: 'LTR', f: 0.001, label: 'lt' }, CLT: { base: 'LTR', f: 0.01, label: 'lt' },
  C62: { base: 'C62', f: 1, label: 'adet' }, NIU: { base: 'C62', f: 1, label: 'adet' }, H87: { base: 'C62', f: 1, label: 'adet' }, DZN: { base: 'C62', f: 12, label: 'adet' },
  MTR: { base: 'MTR', f: 1, label: 'm' }, CMT: { base: 'MTR', f: 0.01, label: 'm' }, MTK: { base: 'MTK', f: 1, label: 'm²' }, MTQ: { base: 'MTQ', f: 1, label: 'm³' },
  KWH: { base: 'KWH', f: 1, label: 'kWh' }, MWH: { base: 'KWH', f: 1000, label: 'kWh' },
  // Elle girilen Türkçe birimler (mal kabulü): e-Fatura kodlarıyla aynı temel birime düşer
  ADET: { base: 'C62', f: 1, label: 'adet' }, AD: { base: 'C62', f: 1, label: 'adet' }, DÜZINE: { base: 'C62', f: 12, label: 'adet' },
  KG: { base: 'KGM', f: 1, label: 'kg' }, KILO: { base: 'KGM', f: 1, label: 'kg' }, G: { base: 'KGM', f: 0.001, label: 'kg' }, GR: { base: 'KGM', f: 0.001, label: 'kg' }, GRAM: { base: 'KGM', f: 0.001, label: 'kg' }, TON: { base: 'KGM', f: 1000, label: 'kg' },
  LT: { base: 'LTR', f: 1, label: 'lt' }, L: { base: 'LTR', f: 1, label: 'lt' }, LITRE: { base: 'LTR', f: 1, label: 'lt' }, ML: { base: 'LTR', f: 0.001, label: 'lt' }, CL: { base: 'LTR', f: 0.01, label: 'lt' },
  M: { base: 'MTR', f: 1, label: 'm' }, METRE: { base: 'MTR', f: 1, label: 'm' }, CM: { base: 'MTR', f: 0.01, label: 'm' }, M2: { base: 'MTK', f: 1, label: 'm²' }, 'M²': { base: 'MTK', f: 1, label: 'm²' }, M3: { base: 'MTQ', f: 1, label: 'm³' }, 'M³': { base: 'MTQ', f: 1, label: 'm³' },
};
export function baseUnitOf(unit: string | null): { base: string; factor: number; label: string } {
  const u = (unit ?? '').trim().toLocaleUpperCase('tr-TR').replace(/İ/g, 'I').replace(/\.$/, '');
  const hit = UNIT_BASE[u];
  return hit ? { base: hit.base, factor: hit.f, label: hit.label } : { base: u, factor: 1, label: unit ?? '' };
}
/** Ürün anahtarı: ad (sadeleştirilmiş) + temel birim; gram ve kilogram aynı ürün sayılır */
export const productKey = (name: string, unit: string | null) => `${name.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${baseUnitOf(unit).base}`;

export interface InvoiceForAnalysis {
  id: string;
  number: string;
  date: string;
  currency: string;
  businessId: string;
  supplierKey: string;
  supplierName: string;
  total: string;
  lines: Pick<UblLine, 'name' | 'quantity' | 'unit' | 'amount' | 'unitPrice'>[];
}
interface NormLine { key: string; name: string; unitLabel: string; qty: Decimal | null; price: Decimal | null; amount: Decimal }
/** Etkin birim fiyat: (iskonto sonrası) tutar ÷ temel birim miktarı; miktar yoksa fatura birim fiyatı */
function normLines(inv: InvoiceForAnalysis): NormLine[] {
  const m = new Map<string, NormLine>();
  for (const l of inv.lines) {
    if (!l.name) continue;
    const b = baseUnitOf(l.unit);
    const key = productKey(l.name, l.unit);
    const amount = money(l.amount || '0');
    const qty = l.quantity && Number(l.quantity) > 0 ? money(l.quantity).times(b.factor) : null;
    const prev = m.get(key);
    if (prev) {
      // Aynı faturada aynı ürün birden çok satırdaysa toplanır
      prev.amount = prev.amount.plus(amount);
      prev.qty = prev.qty && qty ? prev.qty.plus(qty) : null;
      prev.price = prev.qty && !prev.qty.isZero() ? prev.amount.div(prev.qty) : prev.price;
      continue;
    }
    const price = qty && !qty.isZero() ? amount.div(qty) : l.unitPrice ? money(l.unitPrice).div(b.factor) : null;
    m.set(key, { key, name: l.name, unitLabel: b.label, qty, price, amount });
  }
  return [...m.values()];
}
const median = (xs: Decimal[]): Decimal | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a.comparedTo(b));
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : s[mid - 1].plus(s[mid]).div(2);
};
const pctOf = (cur: Decimal, base: Decimal) => (base.isZero() ? null : cur.minus(base).div(base).times(100));
const before = (a: InvoiceForAnalysis, b: InvoiceForAnalysis) => a.date < b.date || (a.date === b.date && a.number < b.number);
const daysBetween = (a: string, b: string) => Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
const shiftYear = (d: string, y: number) => `${Number(d.slice(0, 4)) + y}${d.slice(4)}`;

export type LineStatus = 'ALERT' | 'OK' | 'NO_HISTORY' | 'INSUFFICIENT';
export interface LineAnalysis {
  name: string;
  unit: string;
  quantity: string | null;
  unitPrice: string | null;
  baseline: { price: string; quantity: string | null; invoices: { id: string; number: string; date: string }[]; otherBusiness: boolean } | null;
  changePct: string | null;
  quantityChangePct: string | null;
  /** Fiyat değişiminin bu faturadaki parasal etkisi: (fiyat − medyan fiyat) × bu miktar */
  priceEffect: string | null;
  /** Miktar değişiminin etkisi: (miktar − medyan miktar) × medyan fiyat */
  quantityEffect: string | null;
  lastYear: { price: string; date: string; number: string; changePct: string | null } | null;
  others: { supplier: string; price: string; date: string }[];
  status: LineStatus;
  note: string | null;
}
export interface InvoiceAnalysis {
  lines: LineAnalysis[];
  total: { current: string; baseline: string | null; changePct: string | null; priceEffect: string; quantityEffect: string; driver: 'PRICE' | 'QUANTITY' | 'MIXED' | null };
  alert: boolean;
  reasons: string[];
  /** Karşılaştırılabilir önceki fatura yok veya veri eksik */
  insufficient: boolean;
}

/**
 * Bir gelen faturayı aynı tedarikçinin (aynı para birimi, önce aynı işletme) son üç uygun faturasının medyanıyla karşılaştırır.
 * Uyarı: kalem birim fiyatı eşik kadar değişmiş ve parasal etkisi en az minEffect ise; ya da toplam eşik kadar değişmiş
 * ve değişim miktar artışından kaynaklanmıyorsa. Miktar artışı tek başına fiyat uyarısı değildir.
 */
export function analyzeInvoice(cur: InvoiceForAnalysis, pool: InvoiceForAnalysis[], s: PriceSettings = DEFAULT_PRICE_SETTINGS): InvoiceAnalysis {
  const yearAgo = shiftYear(cur.date, -1);
  const sameSupplier = pool.filter((p) => p.id !== cur.id && p.supplierKey === cur.supplierKey && p.currency === cur.currency && before(p, cur) && daysBetween(p.date, cur.date) <= 366);
  const sameBiz = sameSupplier.filter((p) => p.businessId === cur.businessId);
  const curLines = normLines(cur);
  const normCache = new Map<string, NormLine[]>();
  const nl = (p: InvoiceForAnalysis) => normCache.get(p.id) ?? (normCache.set(p.id, normLines(p)), normCache.get(p.id)!);
  let priceEffect = money(0);
  let quantityEffect = money(0);
  const lines: LineAnalysis[] = curLines.map((l) => {
    const out: LineAnalysis = { name: l.name, unit: l.unitLabel, quantity: l.qty?.toFixed(3) ?? null, unitPrice: l.price?.toFixed(4) ?? null, baseline: null, changePct: null, quantityChangePct: null, priceEffect: null, quantityEffect: null, lastYear: null, others: [], status: 'NO_HISTORY', note: null };
    if (!l.price) {
      out.status = 'INSUFFICIENT';
      out.note = 'Miktar veya birim fiyat yok; karşılaştırılmadı';
      return out;
    }
    const pick = (src: InvoiceForAnalysis[]) =>
      src
        .map((p) => ({ p, line: nl(p).find((x) => x.key === l.key && x.price) }))
        .filter((x) => x.line)
        .sort((a, b) => (before(a.p, b.p) ? 1 : -1))
        .slice(0, 3);
    let hist = pick(sameBiz);
    let otherBusiness = false;
    if (!hist.length) {
      hist = pick(sameSupplier);
      otherBusiness = hist.length > 0;
    }
    if (hist.length) {
      const mp = median(hist.map((h) => h.line!.price!))!;
      const qs = hist.map((h) => h.line!.qty).filter(Boolean) as Decimal[];
      const mq = qs.length === hist.length ? median(qs) : null;
      out.baseline = { price: mp.toFixed(4), quantity: mq?.toFixed(3) ?? null, invoices: hist.map((h) => ({ id: h.p.id, number: h.p.number, date: h.p.date })), otherBusiness };
      const ch = pctOf(l.price, mp);
      out.changePct = ch?.toDecimalPlaces(1).toFixed(1) ?? null;
      if (l.qty && mq) {
        out.quantityChangePct = pctOf(l.qty, mq)?.toDecimalPlaces(1).toFixed(1) ?? null;
        const pe = l.price.minus(mp).times(l.qty);
        const qe = l.qty.minus(mq).times(mp);
        out.priceEffect = pe.toFixed(2);
        out.quantityEffect = qe.toFixed(2);
        priceEffect = priceEffect.plus(pe);
        quantityEffect = quantityEffect.plus(qe);
      } else if (l.qty) {
        const pe = l.price.minus(mp).times(l.qty);
        out.priceEffect = pe.toFixed(2);
        priceEffect = priceEffect.plus(pe);
      }
      const big = ch && ch.abs().gte(s.unitPricePct);
      const effectOk = out.priceEffect === null || money(out.priceEffect).abs().gte(s.minEffect);
      out.status = big && effectOk ? 'ALERT' : 'OK';
      if (big && !effectOk) out.note = `Fiyat değişimi var ama etkisi ${s.minEffect} TL altında`;
    }
    // Geçen yıl aynı dönem (±31 gün)
    const ly = pool
      .filter((p) => p.supplierKey === cur.supplierKey && p.currency === cur.currency && daysBetween(p.date, yearAgo) <= 31)
      .map((p) => ({ p, line: nl(p).find((x) => x.key === l.key && x.price) }))
      .filter((x) => x.line)
      .sort((a, b) => daysBetween(a.p.date, yearAgo) - daysBetween(b.p.date, yearAgo))[0];
    if (ly) out.lastYear = { price: ly.line!.price!.toFixed(4), date: ly.p.date, number: ly.p.number, changePct: pctOf(l.price, ly.line!.price!)?.toDecimalPlaces(1).toFixed(1) ?? null };
    // Diğer tedarikçiler (son 180 gün, aynı para birimi): tedarikçi başına en yeni fiyat
    const others = new Map<string, { supplier: string; price: Decimal; date: string }>();
    for (const p of pool) {
      if (p.supplierKey === cur.supplierKey || p.currency !== cur.currency || daysBetween(p.date, cur.date) > 180 || p.date > cur.date) continue;
      const x = nl(p).find((y) => y.key === l.key && y.price);
      if (!x) continue;
      const e = others.get(p.supplierKey);
      if (!e || e.date < p.date) others.set(p.supplierKey, { supplier: p.supplierName, price: x.price!, date: p.date });
    }
    out.others = [...others.values()].sort((a, b) => a.price.comparedTo(b.price)).slice(0, 5).map((o) => ({ supplier: o.supplier, price: o.price.toFixed(4), date: o.date }));
    return out;
  });
  const reasons: string[] = [];
  const alertLines = lines.filter((l) => l.status === 'ALERT');
  if (alertLines.length) reasons.push(`${alertLines.length} kalemin birim fiyatı son ${alertLines[0].baseline!.invoices.length > 1 ? 'faturaların medyanına' : 'faturaya'} göre %${s.unitPricePct} veya daha fazla değişti`);
  // Toplam: son üç faturanın toplam medyanı
  const totals = (sameBiz.length ? sameBiz : sameSupplier).sort((a, b) => (before(a, b) ? 1 : -1)).slice(0, 3).map((p) => money(p.total));
  const baseTotal = median(totals);
  const curTotal = money(cur.total);
  const totalPct = baseTotal ? pctOf(curTotal, baseTotal) : null;
  const diff = baseTotal ? curTotal.minus(baseTotal) : money(0);
  let driver: InvoiceAnalysis['total']['driver'] = null;
  if (baseTotal && !diff.isZero() && (!priceEffect.isZero() || !quantityEffect.isZero())) {
    const pe = priceEffect.abs();
    const qe = quantityEffect.abs();
    driver = qe.gt(pe.times(2)) ? 'QUANTITY' : pe.gt(qe.times(2)) ? 'PRICE' : 'MIXED';
  }
  if (totalPct && totalPct.abs().gte(s.totalPct) && diff.abs().gte(s.minEffect)) {
    if (driver === 'QUANTITY') reasons.push(`Toplam %${totalPct.toDecimalPlaces(0).toFixed(0)} değişti; fark büyük ölçüde miktardan (fiyat uyarısı değil)`);
    else reasons.push(`Fatura toplamı son faturaların medyanına göre %${totalPct.toDecimalPlaces(0).toFixed(0)} değişti`);
  }
  const totalAlert = !!(totalPct && totalPct.abs().gte(s.totalPct) && diff.abs().gte(s.minEffect) && driver !== 'QUANTITY');
  return {
    lines,
    total: { current: curTotal.toFixed(2), baseline: baseTotal?.toFixed(2) ?? null, changePct: totalPct?.toDecimalPlaces(1).toFixed(1) ?? null, priceEffect: priceEffect.toFixed(2), quantityEffect: quantityEffect.toFixed(2), driver },
    alert: alertLines.length > 0 || totalAlert,
    reasons,
    insufficient: !sameSupplier.length,
  };
}
