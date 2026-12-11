'use client';
import { useMemo, useState } from 'react';
import { useApi } from '@/lib/hooks';
import { monthName, pct } from '@/lib/format';
import { Card, ErrorState, Field, Loading, Money, MetricStatus, PageHeader } from '@/components/ui';
import { ColumnChart, monthLabel } from '@/components/ui/charts';
import { ScopeFilters, scopeQuery, ScopeValue } from '@/components/filters/ScopeFilters';

interface M { month: string; partial: boolean; status: string; netRevenue: string | null; cogs: string | null; opex: string | null; result: string | null; missingSources: string[]; revenueChange: { percent: string | null; difference: string } | null; resultChange: { percent: string | null; difference: string } | null }

export default function ComparePage() {
  const [scope, setScope] = useState<ScopeValue>({ businessId: '', branchId: '', activityId: '' });
  const [months, setMonths] = useState(12);
  const path = useMemo(() => `/panel/aylik?months=${months}${scopeQuery(scope) ? `&${scopeQuery(scope)}` : ''}`, [months, scope]);
  const { data, error, loading, reload } = useApi<{ months: M[] }>(path);
  return (
    <>
      <PageHeader title="Aylık karşılaştırma" description="Aylık net gelir, maliyet+gider ve yönetimsel sonuç. Verisi olmayan ay sıfır değil “eksik” gösterilir; içinde bulunulan ay kısmidir." />
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Dönem uzunluğu">{(id) => <select id={id} value={months} onChange={(e) => setMonths(Number(e.target.value))}><option value={6}>Son 6 ay</option><option value={12}>Son 12 ay</option><option value={13}>Son 13 ay (yıllık karşılaştırma)</option></select>}</Field>
        <ScopeFilters value={scope} onChange={setScope} />
      </form>
      <ErrorState error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : null}
      {data ? (
        <div className="stack">
          <Card title="Gelir ve maliyet+gider (aylık, TL)" subtitle="Tek eksen; aynı ölçü ve dönem. Tam veriler aşağıdaki tabloda.">
            <ColumnChart
              caption="Aylık net gelir ve maliyet artı gider sütun grafiği"
              xLabel={monthLabel}
              series={[{ key: 'rev', label: 'Net gelir', color: 'var(--dj-series-1)' }, { key: 'cost', label: 'Maliyet + gider', color: 'var(--dj-series-2)' }]}
              rows={data.months.map((m) => ({ x: m.month, values: { rev: m.netRevenue === null ? null : Number(m.netRevenue), cost: m.cogs === null ? null : Number(m.cogs) + Number(m.opex) } }))}
            />
          </Card>
          <Card title="Aylık tablo">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Ay</th><th>Durum</th><th className="num">Net gelir</th><th className="num">Önceki aya göre</th><th className="num">SMM</th><th className="num">Faaliyet gideri</th><th className="num">Yönetimsel sonuç</th><th className="num">Önceki aya göre</th></tr></thead>
                <tbody>
                  {data.months.map((m) => (
                    <tr key={m.month}>
                      <td>{monthName(m.month)}{m.partial ? <span className="muted"> (kısmi)</span> : null}</td>
                      <td><MetricStatus status={m.status} note={m.missingSources.join(', ')} /></td>
                      <td className="num"><Money value={m.netRevenue} /></td>
                      <td className="num">{m.revenueChange ? (pct(m.revenueChange.percent) ?? '—') : '—'}</td>
                      <td className="num"><Money value={m.cogs} /></td>
                      <td className="num"><Money value={m.opex} /></td>
                      <td className="num"><Money value={m.result} /></td>
                      <td className="num">{m.resultChange ? (pct(m.resultChange.percent) ?? '—') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ fontSize: 12 }}>Önceki değer sıfırsa yüzde hesaplanmaz (—). Kısmi ay, tam ayla karşılaştırıldığında düşük görünür; gün bazlı karşılaştırma için Grup Finans Paneli’ni kullanın.</p>
          </Card>
        </div>
      ) : null}
    </>
  );
}
