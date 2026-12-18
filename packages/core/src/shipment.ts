import Decimal from 'decimal.js';

/**
 * Paket 09.30: sevkiyat teslim alma hesabı (saf fonksiyon). Miktarlar ondalık metin; sonuç kanonik 3 ondalık.
 *
 * - FULL: her satırın kalan miktarı eksiksiz kabul edilir (tek dokunuş).
 * - WITH_DIFF: sayılan sağlam miktar kabul edilir; kalanı aşan miktar "fazla" olarak bildirilir (stoğa girmez,
 *   incelemeye gider); hasarlı miktar stoğa girmez; kalan − kabul − hasarlı = eksik. Teslimat kapanır.
 * - PARTIAL: sayılan sağlam miktar kabul edilir, kalan miktar açık kalır (sonraki teslim alma işlemi). Eksik yazılmaz.
 * - REJECTED: hiçbir şey kabul edilmez; yalnız daha önce kısmi kabul yoksa kullanılabilir.
 */
export type ReceiptOutcome = 'FULL' | 'WITH_DIFF' | 'PARTIAL' | 'REJECTED';

export interface ReceiptLineState {
  lineId: string;
  name: string;
  expected: string;
  accepted: string;
}

export interface ReceiptLineInput {
  lineId: string;
  /** Sağlam sayılan miktar */
  received: string;
  damaged?: string;
}

export interface ReceiptLinePlan {
  lineId: string;
  name: string;
  accepted: string;
  damaged: string;
  excess: string;
  missing: string;
}

export interface ReceiptPlan {
  lines: ReceiptLinePlan[];
  /** Teslimatın yeni durumu */
  status: 'PARTIAL' | 'RECEIVED' | 'REJECTED';
  hasDiff: boolean;
  /** İnceleme için kısa açıklama (fark yoksa boş) */
  diffText: string;
}

const q3 = (d: Decimal) => d.toFixed(3);
const num = (v: string | undefined, path: string) => {
  const t = String(v ?? '0').trim().replace(',', '.');
  if (!/^\d{1,12}(\.\d{1,3})?$/.test(t)) throw new Error(`${path}: miktar 0 veya daha büyük olmalı (en çok 3 ondalık)`);
  return new Decimal(t);
};
const fmt = (d: Decimal) => d.toDecimalPlaces(3).toString().replace('.', ',');

export function planDeliveryReceipt(state: ReceiptLineState[], outcome: ReceiptOutcome, input: ReceiptLineInput[] = []): ReceiptPlan {
  if (!state.length) throw new Error('Teslimatta satır yok');
  const prevAccepted = state.some((s) => new Decimal(s.accepted).gt(0));
  if (outcome === 'REJECTED') {
    if (prevAccepted) throw new Error('Kısmen teslim alınan teslimat reddedilemez; kalan için "Eksik teslim al" seçin');
    return { lines: state.map((s) => ({ lineId: s.lineId, name: s.name, accepted: '0.000', damaged: '0.000', excess: '0.000', missing: '0.000' })), status: 'REJECTED', hasDiff: true, diffText: 'Teslimat reddedildi' };
  }
  const byId = new Map(input.map((i) => [i.lineId, i]));
  for (const i of input) if (!state.some((s) => s.lineId === i.lineId)) throw new Error('Satır bu teslimata ait değil');
  const lines: ReceiptLinePlan[] = state.map((s) => {
    const remaining = Decimal.max(new Decimal(s.expected).minus(s.accepted), 0);
    if (outcome === 'FULL') return { lineId: s.lineId, name: s.name, accepted: q3(remaining), damaged: '0.000', excess: '0.000', missing: '0.000' };
    const i = byId.get(s.lineId);
    if (!i) throw new Error(`${s.name}: gelen miktarı girin (gelmediyse 0)`);
    const got = num(i.received, s.name);
    const damaged = num(i.damaged, s.name);
    const accepted = Decimal.min(got, remaining);
    const excess = Decimal.max(got.minus(remaining), 0);
    const missing = outcome === 'PARTIAL' ? new Decimal(0) : Decimal.max(remaining.minus(accepted).minus(damaged), 0);
    return { lineId: s.lineId, name: s.name, accepted: q3(accepted), damaged: q3(damaged), excess: q3(excess), missing: q3(missing) };
  });
  if (outcome !== 'FULL' && lines.every((l) => new Decimal(l.accepted).isZero()) && outcome === 'PARTIAL') throw new Error('Kısmi teslimde en az bir ürün kabul edilmeli');
  const parts: string[] = [];
  for (const l of lines) {
    const bits: string[] = [];
    if (new Decimal(l.missing).gt(0)) bits.push(`${fmt(new Decimal(l.missing))} eksik`);
    if (new Decimal(l.damaged).gt(0)) bits.push(`${fmt(new Decimal(l.damaged))} hasarlı`);
    if (new Decimal(l.excess).gt(0)) bits.push(`${fmt(new Decimal(l.excess))} fazla`);
    if (bits.length) parts.push(`${l.name}: ${bits.join(', ')}`);
  }
  let status: ReceiptPlan['status'] = 'RECEIVED';
  if (outcome === 'PARTIAL') {
    const left = state.some((s, k) => new Decimal(s.expected).minus(s.accepted).minus(lines[k].accepted).gt(0));
    status = left ? 'PARTIAL' : 'RECEIVED';
  }
  return { lines, status, hasDiff: parts.length > 0, diffText: parts.join('; ') };
}

/** Aynı ekonomik olayın iki sistemde çift stok/finans hareketi üretmemesi için kimlik kuralı (Holy Cup Master sözleşmesi) */
export function shipmentStockOwner(source: 'FINANS' | 'HOLY_CUP_MASTER'): 'FINANS' | 'EXTERNAL' {
  return source === 'FINANS' ? 'FINANS' : 'EXTERNAL';
}

export const RECEIPT_OUTCOME_LABEL: Record<ReceiptOutcome, string> = { FULL: 'Eksiksiz teslim alındı', WITH_DIFF: 'Farkla teslim alındı', PARTIAL: 'Kısmi teslim alındı', REJECTED: 'Reddedildi' };
export const RECEIPT_METHOD_LABEL: Record<string, string> = { NFC_PIN: 'Dijitai Pass NFC kart + PIN', QR_PIN: 'QR personel kartı + PIN', PERSONAL_DEVICE: 'Kayıtlı kişisel telefon', CENTER: 'Merkez kullanıcısı' };
export const DELIVERY_STAGE_LABEL: Record<string, string> = { CREATED: 'Sevkiyat oluşturuldu', PREPARED: 'Hazırlandı', DISPATCHED: 'Depodan çıktı', CARRIED: 'Taşıyan', RECEIVED: 'Teslim alındı', PARTIAL: 'Kısmi teslim', REJECTED: 'Reddedildi', REVIEWED: 'Fark incelendi', CANCELLED: 'İptal edildi', REOPENED: 'Yeniden açıldı' };
export const DELIVERY_STATUS_LABEL: Record<string, string> = { EXPECTED: 'Bekleniyor', PARTIAL: 'Kısmi teslim', RECEIVED: 'Teslim alındı', REJECTED: 'Reddedildi', CANCELLED: 'İptal' };

/** Simüle NFC okuması: DJN1.<kart>.<sayaç>.<mac>. Gerçek kartta NTAG 424 DNA SUN iletisi kullanılır (bkz. NFC belgesi). */
export function parseSimNfc(text: string): { ref: string; counter: number; mac: string } | null {
  const m = /^DJN1\.([A-Za-z0-9_-]{16,64})\.(\d{1,9})\.([A-Za-z0-9_-]{22,64})$/.exec(String(text ?? '').trim());
  if (!m) return null;
  return { ref: m[1], counter: Number(m[2]), mac: m[3] };
}
