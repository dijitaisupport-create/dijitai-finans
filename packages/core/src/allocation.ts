import { Decimal, money, MoneyInput } from './money';

/**
 * Ortak gideri ağırlıklara göre böler; kuruş yuvarlaması en büyük kalan yöntemiyle yapılır, parçaların toplamı
 * her zaman dağıtılan tutara eşittir. Ağırlıklar negatif olamaz; toplam ağırlık sıfırsa dağıtım yapılamaz.
 */
export function allocate(total: MoneyInput, weights: { key: string; weight: MoneyInput }[]): Map<string, Decimal> {
  const t = money(total);
  const ws = weights.map((w) => ({ key: w.key, w: money(w.weight) }));
  if (ws.some((w) => w.w.lt(0))) throw new Error('Dağıtım ağırlığı negatif olamaz');
  const sumW = ws.reduce((s, w) => s.plus(w.w), new Decimal(0));
  if (sumW.isZero()) throw new Error('Dağıtım ağırlıklarının toplamı sıfır');
  const cents = t.mul(100).round();
  const raw = ws.map((w) => ({ key: w.key, exact: cents.mul(w.w).div(sumW) }));
  const floored = raw.map((r) => ({ key: r.key, c: r.exact.floor(), rem: r.exact.minus(r.exact.floor()) }));
  let left = cents.minus(floored.reduce((s, r) => s.plus(r.c), new Decimal(0)));
  const order = [...floored].sort((a, b) => b.rem.cmp(a.rem) || (a.key < b.key ? -1 : 1));
  // Negatif tutarda (ör. iade fazlası) kalan negatif olabilir; işarete göre dağıtılır
  const step = left.isNeg() ? -1 : 1;
  for (let i = 0; !left.isZero(); i = (i + 1) % order.length) {
    order[i].c = order[i].c.plus(step);
    left = left.minus(step);
  }
  return new Map(floored.map((r) => [r.key, r.c.div(100)]));
}
