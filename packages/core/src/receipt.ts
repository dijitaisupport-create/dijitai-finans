/**
 * Mal kabulü (irsaliye) ile fatura eşleştirmesi. Miktarlar temel birime çevrilir (kg/g, lt/ml…); aynı ürün anahtarı
 * aynı ürün sayılır. Fatura, bağlanan irsaliyelerin açık (teslim − iade − daha önce faturalanan) miktarına en eskiden
 * başlayarak dağıtılır. Miktar ve fiyat farkı ayrı raporlanır; eksik veri varsa (fiyat yok) fiyat uyarısı üretilmez.
 */
import Decimal from 'decimal.js';
import { baseUnitOf, productKey } from './ubl';

export interface ReceiptLineInput {
  receiptId: string;
  receiptDate: string;
  lineId: string;
  name: string;
  unit: string | null;
  /** Teslim alınan − iade edilen − başka faturalara dağıtılan (kendi biriminde) */
  open: string;
  unitPrice: string | null;
}
export interface InvoiceLineInput {
  name: string;
  unit: string | null;
  quantity: string | null;
  unitPrice: string | null;
}
export type ReceiptMatchStatus = 'MATCH' | 'PARTIAL' | 'OVER' | 'NO_RECEIPT' | 'NOT_INVOICED' | 'NO_QUANTITY';
export interface ReceiptMatchRow {
  key: string;
  name: string;
  unit: string;
  /** Bağlı irsaliyelerdeki açık miktar (temel birim) */
  received: string;
  invoiced: string | null;
  /** Fatura − açık; eksi: irsaliyenin bir kısmı faturalanmadı, artı: teslim alınandan fazla faturalandı */
  quantityDifference: string | null;
  receiptUnitPrice: string | null;
  invoiceUnitPrice: string | null;
  priceChangePct: string | null;
  priceAlert: boolean;
  status: ReceiptMatchStatus;
  /** Dağıtım: irsaliye satırı → bu faturaya düşen miktar (satırın kendi biriminde) */
  allocations: { receiptId: string; lineId: string; quantity: string }[];
}

const D = (v: string | number | null | undefined) => new Decimal(v ?? 0);

export function matchReceiptsToInvoice(p: { invoiceLines: InvoiceLineInput[]; receiptLines: ReceiptLineInput[]; unitPricePct: number }): { rows: ReceiptMatchRow[]; summary: { match: number; partial: number; over: number; noReceipt: number; notInvoiced: number; priceAlerts: number } } {
  const inv = new Map<string, { name: string; unit: string; qty: Decimal | null; amountForPrice: Decimal; qtyForPrice: Decimal }>();
  for (const l of p.invoiceLines) {
    const k = productKey(l.name, l.unit);
    const b = baseUnitOf(l.unit);
    const cur = inv.get(k) ?? { name: l.name, unit: b.label || b.base, qty: D(0), amountForPrice: D(0), qtyForPrice: D(0) };
    if (l.quantity === null || cur.qty === null) cur.qty = null;
    else cur.qty = cur.qty.plus(D(l.quantity).times(b.factor));
    if (l.quantity !== null && l.unitPrice !== null) {
      cur.amountForPrice = cur.amountForPrice.plus(D(l.unitPrice).times(l.quantity));
      cur.qtyForPrice = cur.qtyForPrice.plus(D(l.quantity).times(b.factor));
    }
    inv.set(k, cur);
  }
  const rec = new Map<string, { name: string; unit: string; lines: (ReceiptLineInput & { factor: number })[] }>();
  for (const l of [...p.receiptLines].sort((a, b) => a.receiptDate.localeCompare(b.receiptDate) || a.receiptId.localeCompare(b.receiptId))) {
    if (D(l.open).lte(0)) continue;
    const k = productKey(l.name, l.unit);
    const b = baseUnitOf(l.unit);
    const cur = rec.get(k) ?? { name: l.name, unit: b.label || b.base, lines: [] };
    cur.lines.push({ ...l, factor: b.factor });
    rec.set(k, cur);
  }
  const rows: ReceiptMatchRow[] = [];
  for (const k of new Set([...inv.keys(), ...rec.keys()])) {
    const i = inv.get(k);
    const r = rec.get(k);
    const received = r ? r.lines.reduce((s, l) => s.plus(D(l.open).times(l.factor)), D(0)) : D(0);
    // Fiyat: irsaliyedeki ağırlıklı birim fiyat (temel birime göre) ile faturanınki
    const rPriced = r?.lines.filter((l) => l.unitPrice !== null) ?? [];
    const rQty = rPriced.reduce((s, l) => s.plus(D(l.open).times(l.factor)), D(0));
    const rPrice = rQty.gt(0) ? rPriced.reduce((s, l) => s.plus(D(l.unitPrice).times(l.open)), D(0)).div(rQty) : null;
    const iPrice = i && i.qtyForPrice.gt(0) ? i.amountForPrice.div(i.qtyForPrice) : null;
    const change = rPrice && iPrice && rPrice.gt(0) ? iPrice.minus(rPrice).div(rPrice).times(100) : null;
    const allocations: ReceiptMatchRow['allocations'] = [];
    let status: ReceiptMatchStatus;
    let diff: Decimal | null = null;
    if (!i) status = 'NOT_INVOICED';
    else if (!r) status = 'NO_RECEIPT';
    else if (i.qty === null) status = 'NO_QUANTITY';
    else {
      diff = i.qty.minus(received);
      status = diff.abs().lte('0.001') ? 'MATCH' : diff.lt(0) ? 'PARTIAL' : 'OVER';
      let left = Decimal.min(i.qty, received);
      for (const l of r.lines) {
        if (left.lte(0)) break;
        const openBase = D(l.open).times(l.factor);
        const take = Decimal.min(openBase, left);
        allocations.push({ receiptId: l.receiptId, lineId: l.lineId, quantity: take.div(l.factor).toDecimalPlaces(3).toFixed(3) });
        left = left.minus(take);
      }
    }
    rows.push({
      key: k,
      name: i?.name ?? r!.name,
      unit: i?.unit ?? r!.unit,
      received: received.toDecimalPlaces(3).toFixed(3),
      invoiced: i ? (i.qty === null ? null : i.qty.toDecimalPlaces(3).toFixed(3)) : null,
      quantityDifference: diff === null ? null : diff.toDecimalPlaces(3).toFixed(3),
      receiptUnitPrice: rPrice ? rPrice.toDecimalPlaces(4).toFixed(4) : null,
      invoiceUnitPrice: iPrice ? iPrice.toDecimalPlaces(4).toFixed(4) : null,
      priceChangePct: change ? change.toDecimalPlaces(1).toFixed(1) : null,
      priceAlert: !!change && change.abs().gt(p.unitPricePct),
      status,
      allocations,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  const n = (s: ReceiptMatchStatus) => rows.filter((r) => r.status === s).length;
  return { rows, summary: { match: n('MATCH'), partial: n('PARTIAL'), over: n('OVER'), noReceipt: n('NO_RECEIPT'), notInvoiced: n('NOT_INVOICED'), priceAlerts: rows.filter((r) => r.priceAlert).length } };
}
