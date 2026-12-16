'use client';
import { date, pct } from '@/lib/format';
import { Money, StatusBadge } from '@/components/ui';

export interface LineAnalysis {
  name: string;
  unit: string;
  quantity: string | null;
  unitPrice: string | null;
  baseline: { price: string; quantity: string | null; invoices: { id: string; number: string; date: string }[]; otherBusiness: boolean } | null;
  changePct: string | null;
  quantityChangePct: string | null;
  priceEffect: string | null;
  quantityEffect: string | null;
  lastYear: { price: string; date: string; number: string; changePct: string | null } | null;
  others: { supplier: string; price: string; date: string }[];
  status: 'ALERT' | 'OK' | 'NO_HISTORY' | 'INSUFFICIENT';
  note: string | null;
}
export interface InvoiceAnalysis {
  lines: LineAnalysis[];
  total: { current: string; baseline: string | null; changePct: string | null; priceEffect: string; quantityEffect: string; driver: 'PRICE' | 'QUANTITY' | 'MIXED' | null };
  alert: boolean;
  reasons: string[];
  insufficient: boolean;
}

/** Birim fiyat: küçük fiyatlarda kuruş altı basamak gösterilir (ör. 0,0425 ₺/g) */
const unitPrice = (v: string | null) => {
  if (v === null) return '—';
  const n = Number(v);
  return `${n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(n) < 10 ? 4 : 2 })} ₺`;
};
const DRIVER: Record<string, string> = { PRICE: 'Fark büyük ölçüde fiyattan', QUANTITY: 'Fark büyük ölçüde miktardan', MIXED: 'Fark hem fiyattan hem miktardan' };
const STATUS: Record<LineAnalysis['status'], { tone: 'warning' | 'good' | 'neutral'; label: string }> = {
  ALERT: { tone: 'warning', label: 'Fiyat farkı' },
  OK: { tone: 'good', label: 'Olağan' },
  NO_HISTORY: { tone: 'neutral', label: 'Karşılaştırılacak fatura yok' },
  INSUFFICIENT: { tone: 'neutral', label: 'Veri eksik' },
};

/** Özet satırları (dt/dd): mevcut bir tanım listesinin içine konur */
export function PriceSummaryRows({ a }: { a: InvoiceAnalysis }) {
  const pe = Number(a.total.priceEffect);
  const qe = Number(a.total.quantityEffect);
  if (a.insufficient) return <><dt>Fiyat karşılaştırması</dt><dd className="muted">Bu tedarikçinin son bir yılda karşılaştırılacak faturası yok; fiyat uyarısı üretilmedi.</dd></>;
  return (
    <>
      {a.total.baseline ? (<><dt>Son faturaların medyanı</dt><dd>KDV hariç <Money value={a.total.baseline} /> → <Money value={a.total.current} />{a.total.changePct !== null ? <> · <strong>{pct(a.total.changePct)}</strong></> : null}</dd></>) : null}
      {pe || qe ? (<><dt>Farkın kaynağı</dt><dd>{a.total.driver ? <strong>{DRIVER[a.total.driver]}</strong> : null}<span className="muted"> · fiyat etkisi <Money value={a.total.priceEffect} sign /> · miktar etkisi <Money value={a.total.quantityEffect} sign /></span></dd></>) : null}
      {a.reasons.length ? (<><dt>Sonuç</dt><dd>{a.reasons.join('. ')}</dd></>) : null}
    </>
  );
}

/**
 * Fatura fiyat analizi: son (en çok üç) faturanın medyanı, fiyat ve miktar etkisi, geçen yıl aynı dönem, diğer tedarikçiler.
 * Uyarı olan kalemler önce gelir; ayrıntı ihtiyaç halinde açılır.
 */
export function PriceAnalysis({ a, thresholds, standalone }: { a: InvoiceAnalysis; thresholds?: { unitPricePct: number; totalPct: number; minEffect: number }; standalone?: boolean }) {
  const lines = [...a.lines].sort((x, y) => (x.status === 'ALERT' ? 0 : 1) - (y.status === 'ALERT' ? 0 : 1));
  return (
    <section aria-label="Fiyat analizi" className="dj-price-analysis">
      {standalone ? <dl className="dj-dl"><PriceSummaryRows a={a} /></dl> : null}
      <details className="dj-advanced" open={a.alert || undefined}>
        <summary>Kalem bazında fiyat karşılaştırması ({a.lines.length})</summary>
        <div className="dj-table-wrap">
          <table className="dj-table">
            <caption className="sr-only">Kalem bazında fiyat karşılaştırması</caption>
            <thead>
              <tr>
                <th>Kalem</th>
                <th className="num">Bu fatura</th>
                <th className="num">Son faturaların medyanı</th>
                <th className="num">Fiyat değişimi</th>
                <th className="num">Fiyat etkisi</th>
                <th className="num">Miktar değişimi</th>
                <th className="num">Geçen yıl aynı dönem</th>
                <th>Diğer tedarikçiler</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={`${l.name}|${l.unit}`}>
                  <td>
                    {l.name}
                    <div><StatusBadge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</StatusBadge>{l.note ? <span className="muted" style={{ fontSize: 12 }}> {l.note}</span> : null}</div>
                  </td>
                  <td className="num">{unitPrice(l.unitPrice)}{l.unit ? <span className="muted">/{l.unit}</span> : null}</td>
                  <td className="num">
                    {l.baseline ? (
                      <>
                        {unitPrice(l.baseline.price)}
                        <div className="muted" style={{ fontSize: 12 }} title={l.baseline.invoices.map((i) => `${i.number} (${date(i.date)})`).join(', ')}>
                          {l.baseline.invoices.length} fatura{l.baseline.otherBusiness ? ', diğer firmadan' : ''}
                        </div>
                      </>
                    ) : '—'}
                  </td>
                  <td className="num">{l.changePct !== null ? <strong>{pct(l.changePct)}</strong> : '—'}</td>
                  <td className="num">{l.priceEffect !== null ? <Money value={l.priceEffect} sign /> : '—'}</td>
                  <td className="num">{l.quantityChangePct !== null ? pct(l.quantityChangePct) : '—'}</td>
                  <td className="num">{l.lastYear ? <>{unitPrice(l.lastYear.price)}<div className="muted" style={{ fontSize: 12 }}>{date(l.lastYear.date)}{l.lastYear.changePct !== null ? ` · ${pct(l.lastYear.changePct)}` : ''}</div></> : '—'}</td>
                  <td>{l.others.length ? l.others.map((o) => <div key={o.supplier}>{o.supplier}: <span className="num">{unitPrice(o.price)}</span> <span className="muted" style={{ fontSize: 12 }}>({date(o.date)})</span></div>) : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {thresholds ? <p className="muted" style={{ fontSize: 12 }}>Uyarı eşikleri: birim fiyat %{thresholds.unitPricePct}, fatura toplamı %{thresholds.totalPct}, en küçük etki {thresholds.minEffect.toLocaleString('tr-TR')} ₺. Yalnız miktar artışı fiyat uyarısı sayılmaz.</p> : null}
      </details>
    </section>
  );
}
