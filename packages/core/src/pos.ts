/**
 * POS banka geçişi eşleştirmesi. Kart satışları bekleyen POS hesabında gün gün birikir; banka,
 * komisyonu düşerek bir veya birkaç günü birlikte (ör. hafta sonu) yatırır. Eşleştirme yalnız öneridir:
 * kullanıcı onaylamadan kayıt oluşmaz. Komisyon oranı tanımlı değilse "beklenmeyen komisyon" uyarısı üretilmez.
 */
import Decimal from 'decimal.js';
import { money, type MoneyInput } from './money';

export interface PosOpenDay {
  date: string;
  /** Bu günün henüz bankaya geçmemiş brüt tutarı */
  open: string;
}
export interface PosAccountInfo {
  id: string;
  name: string;
  /** Sözleşmedeki komisyon oranı (yüzde, ör. 1.8); bilinmiyorsa null */
  rate: string | null;
}
export type PosCheckStatus = 'MATCH' | 'COMMISSION_DIFF' | 'RATE_UNKNOWN';
export interface PosCheck {
  gross: string;
  net: string;
  commission: string;
  /** Gerçekleşen komisyon oranı (yüzde, 2 hane) */
  actualRate: string | null;
  expectedRate: string | null;
  expectedNet: string | null;
  /** Gerçekleşen − beklenen net; eksi = beklenenden fazla kesinti */
  difference: string | null;
  status: PosCheckStatus;
}
export interface PosMatch extends PosCheck {
  accountId: string;
  accountName: string;
  days: string[];
}

/**
 * Gün gün açık kalan brüt: satış (ve iptal) satırları gününe yazılır, banka geçişleri en eski günden başlayarak düşülür.
 * Eksi kalan gün sıfırlanır (iade fazlası); sonuç tarih sırasıyla, yalnız açık günler.
 */
export function openPosDays(lines: { date: string; amount: MoneyInput; settlement: boolean }[]): PosOpenDay[] {
  const byDate = new Map<string, Decimal>();
  let settled = new Decimal(0);
  for (const l of lines) {
    const a = money(l.amount);
    if (l.settlement) settled = settled.plus(a.neg());
    else byDate.set(l.date, (byDate.get(l.date) ?? new Decimal(0)).plus(a));
  }
  const out: PosOpenDay[] = [];
  for (const date of [...byDate.keys()].sort()) {
    let v = Decimal.max(byDate.get(date)!, 0);
    const used = Decimal.min(v, settled);
    v = v.minus(used);
    settled = settled.minus(used);
    if (v.gt(0)) out.push({ date, open: v.toFixed(2) });
  }
  return out;
}

/** Bir geçişin kontrolü: komisyon, oran, beklenen net ve fark */
export function checkPosSettlement(p: { gross: MoneyInput; net: MoneyInput; rate: MoneyInput | null; tolerance: MoneyInput }): PosCheck {
  const g = money(p.gross);
  const n = money(p.net);
  const commission = g.minus(n);
  const actualRate = g.isZero() ? null : commission.div(g).times(100).toFixed(2);
  if (p.rate === null || p.rate === undefined || p.rate === '') {
    return { gross: g.toFixed(2), net: n.toFixed(2), commission: commission.toFixed(2), actualRate, expectedRate: null, expectedNet: null, difference: null, status: 'RATE_UNKNOWN' };
  }
  const r = money(p.rate);
  const expectedNet = g.times(new Decimal(100).minus(r)).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const diff = n.minus(expectedNet);
  return {
    gross: g.toFixed(2),
    net: n.toFixed(2),
    commission: commission.toFixed(2),
    actualRate,
    expectedRate: r.toFixed(2),
    expectedNet: expectedNet.toFixed(2),
    difference: diff.toFixed(2),
    status: diff.abs().lte(money(p.tolerance)) ? 'MATCH' : 'COMMISSION_DIFF',
  };
}

/**
 * Banka girişini bekleyen POS günleriyle eşleştirir. Aday: girişten önceki en çok `maxLagDays` gün içindeki,
 * art arda en çok `maxRun` açık gün (FIFO sırası). Oran tanımlıysa beklenen nete en yakın aday; değilse komisyon
 * `unknownMaxPct`'i aşmayan en eski aday seçilir. Uygun aday yoksa null (yanıltıcı öneri üretilmez).
 */
export function matchPosSettlement(p: {
  net: MoneyInput;
  date: string;
  accounts: PosAccountInfo[];
  open: Map<string, PosOpenDay[]>;
  tolerance: MoneyInput;
  unknownMaxPct: MoneyInput;
  maxLagDays?: number;
  maxRun?: number;
}): PosMatch | null {
  const n = money(p.net);
  if (n.lte(0)) return null;
  const maxLag = p.maxLagDays ?? 7;
  const maxRun = p.maxRun ?? 4;
  const limit = money(p.unknownMaxPct);
  const dayNo = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86400000;
  const cands: (PosMatch & { score: number; start: string })[] = [];
  for (const acc of p.accounts) {
    const days = (p.open.get(acc.id) ?? []).filter((d) => d.date < p.date && dayNo(p.date) - dayNo(d.date) <= maxLag);
    for (let i = 0; i < days.length; i++) {
      let g = new Decimal(0);
      for (let k = i; k < Math.min(days.length, i + maxRun); k++) {
        g = g.plus(days[k].open);
        if (n.gt(g)) continue;
        const c = checkPosSettlement({ gross: g, net: n, rate: acc.rate, tolerance: p.tolerance });
        if (c.actualRate === null || money(c.actualRate).gt(limit)) continue;
        const score = c.status === 'MATCH' ? 0 : c.status === 'COMMISSION_DIFF' ? 1 + Math.abs(Number(c.difference)) / 1e9 : 2;
        cands.push({ ...c, accountId: acc.id, accountName: acc.name, days: days.slice(i, k + 1).map((d) => d.date), score, start: days[i].date });
      }
    }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.score - b.score || a.start.localeCompare(b.start) || a.days.length - b.days.length);
  const { score: _s, start: _st, ...best } = cands[0];
  void _s;
  void _st;
  return best;
}
