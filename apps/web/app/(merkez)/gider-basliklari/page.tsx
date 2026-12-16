'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { monthName, pct } from '@/lib/format';
import { EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface Fig { current: string; previous: string; previousFull: string; difference: string; percent: string | null; count: number }
interface Heading extends Fig { key: string; label: string; categories: (Fig & { name: string })[] }
interface Unit extends Fig { businessId: string; branchId: string | null; allocation: string | null; headings: Record<string, string> }
interface Data {
  month: string; today: string; isCurrentMonth: boolean;
  periods: { current: { from: string; to: string }; previous: { from: string; to: string }; previousFull: { from: string; to: string }; label: string };
  headings: Heading[]; units: Unit[]; totals: Fig;
}

const range = (r: { from: string; to: string }) => `${Number(r.from.slice(8))}–${Number(r.to.slice(8))} ${monthName(r.from.slice(0, 7))}`;
/** Gider artışı kötü: artış uyarı tonunda, azalış iyi tonunda gösterilir */
function Change({ f }: { f: Fig }) {
  const diff = Number(f.difference);
  if (!diff) return <span className="muted">—</span>;
  return (
    <>
      <Money value={f.difference} sign />
      {f.percent !== null ? <div><StatusBadge tone={diff > 0 ? (Number(f.percent) >= 20 ? 'warning' : 'neutral') : 'good'}>{pct(f.percent)}</StatusBadge></div> : <div className="muted" style={{ fontSize: 12 }}>geçen ay yok</div>}
    </>
  );
}

export default function ExpenseHeadingsPage() {
  const meta = useMeta();
  const [month, setMonth] = useState('');
  const [businessId, setBusiness] = useState('');
  const [view, setView] = useState<'headings' | 'units'>('headings');
  const qs = new URLSearchParams();
  if (month) qs.set('month', month);
  if (businessId) qs.set('businessId', businessId);
  const d = useApi<Data>(`/gider-basliklari${qs.size ? `?${qs}` : ''}`);
  const data = d.data;
  const curLabel = data ? (data.isCurrentMonth ? `Bu ay (${range(data.periods.current)})` : monthName(data.month)) : '';
  const prevLabel = data ? (data.isCurrentMonth ? `Geçen ay (${range(data.periods.previous)})` : monthName(data.periods.previous.from.slice(0, 7))) : '';
  const unitName = (u: Unit) => `${bizName(meta, u.businessId)} · ${u.branchId ? branchName(meta, u.branchId) : u.allocation === 'UNALLOCATED' ? 'dağıtılmamış' : 'merkez'}`;

  return (
    <>
      <PageHeader
        title="Gider başlıkları"
        description="Giderler başlık başlık: ödenen kiralar, faturalar, maaşlar, SGK primleri, vergi ve harçlar, tadilat ve temizlik, POS ve banka komisyonları. Bu ay ile geçen ayın aynı günleri karşılaştırılır; hangi işletme ve şubenin ne ödediği görülür."
        actions={<Link className="dj-btn" href="/gider-kalemleri">Kalemleri ve başlıkları düzenle</Link>}
      />
      <ProcedureNote>
        <ul>
          <li>Tutarlar gerçekleşen giderdir (KDV hariç, dönem toplamı): faturanın veya ödemenin kaydedildiği tarih esas alınır. Masraf kartlarındaki tahminler buraya girmez.</li>
          <li>Her gider kalemi bir başlığa bağlıdır. Yeni kalem açarken başlık adından önerilir; Gider kalemleri sayfasından değiştirebilirsiniz.</li>
          <li>Vergi başlığı yalnız gider niteliğindeki vergi, harç ve aidatlar içindir. Ödenen KDV gider değildir; KDV ayrı izlenir.</li>
          <li>Rakamlara tıklayınca kaynak kayıtları Gelir ve gider ekranında görebilirsiniz.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => <input id={id} type="month" value={data?.month ?? month} max={data?.today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      <ErrorState error={d.error} onRetry={d.reload} />
      {d.loading && !data ? <Loading /> : null}
      {data ? (
        <div className="stack">
          <div className="grid-kpi">
            <div className="dj-kpi"><div className="dj-kpi-label">{curLabel}</div><div className="dj-kpi-value"><Money value={data.totals.current} /></div><div className="muted" style={{ fontSize: 12 }}>Toplam gider · dönem toplamı</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">{prevLabel}</div><div className="dj-kpi-value"><Money value={data.totals.previous} /></div><div className="muted" style={{ fontSize: 12 }}>Aynı gün aralığı</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Fark</div><div className="dj-kpi-value"><Money value={data.totals.difference} sign /></div><div className="muted" style={{ fontSize: 12 }}>{data.totals.percent !== null ? pct(data.totals.percent) : 'Geçen ay gider yok, yüzde hesaplanmaz'}</div></div>
            {data.isCurrentMonth ? <div className="dj-kpi"><div className="dj-kpi-label">Geçen ayın tamamı</div><div className="dj-kpi-value"><Money value={data.totals.previousFull} /></div><div className="muted" style={{ fontSize: 12 }}>{monthName(data.periods.previousFull.from.slice(0, 7))}</div></div> : null}
          </div>

          <section className="dj-card" aria-labelledby="gb-h">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <h2 id="gb-h" style={{ fontSize: 'var(--dj-text-lg)' }}>{view === 'headings' ? 'Başlıklara göre' : 'İşletme ve şubelere göre'}</h2>
              <Segmented label="Görünüm" value={view} onChange={setView} options={[{ value: 'headings', label: 'Başlıklar' }, { value: 'units', label: 'İşletme / şube' }]} />
            </div>
            {!data.headings.length ? (
              <EmptyState title="Bu dönemde gider yok" reason="Gider, masraf kartı faturası, e-Fatura veya maaş kaydedildikçe başlıklara göre burada toplanır." action={<Link className="dj-btn" href="/masraf-kartlari">Masraf kartlarına git</Link>} />
            ) : view === 'headings' ? (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Başlık / kalem</th><th className="num">{curLabel}</th><th className="num">{prevLabel}</th><th className="num">Fark</th>{data.isCurrentMonth ? <th className="num">Geçen ayın tamamı</th> : null}</tr></thead>
                  <tbody>
                    {data.headings.map((h) => (
                      <HeadingRows key={h.key} h={h} current={data.isCurrentMonth} month={data.month} />
                    ))}
                    <tr className="dj-row-total">
                      <td>Toplam</td>
                      <td className="num"><Money value={data.totals.current} /></td>
                      <td className="num"><Money value={data.totals.previous} /></td>
                      <td className="num"><Money value={data.totals.difference} sign /></td>
                      {data.isCurrentMonth ? <td className="num"><Money value={data.totals.previousFull} /></td> : null}
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead>
                    <tr>
                      <th>İşletme / şube</th>
                      {data.headings.map((h) => <th key={h.key} className="num">{h.label}</th>)}
                      <th className="num">Toplam</th>
                      <th className="num">{prevLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.units.map((u) => (
                      <tr key={`${u.businessId}-${u.branchId ?? u.allocation}`}>
                        <td>{unitName(u)}</td>
                        {data.headings.map((h) => <td key={h.key} className="num">{u.headings[h.key] ? <Money value={u.headings[h.key]} /> : <span className="muted">—</span>}</td>)}
                        <td className="num"><strong><Money value={u.current} /></strong></td>
                        <td className="num"><Money value={u.previous} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}
    </>
  );
}

function HeadingRows({ h, current, month }: { h: Heading; current: boolean; month: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr>
        <th scope="row" style={{ textAlign: 'left' }}>
          <button type="button" className="dj-linklike" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {h.label}</button>
          <span className="muted" style={{ fontSize: 12 }}> · {h.categories.length} kalem</span>
        </th>
        <td className="num"><strong><Money value={h.current} /></strong></td>
        <td className="num"><Money value={h.previous} /></td>
        <td className="num"><Change f={h} /></td>
        {current ? <td className="num"><Money value={h.previousFull} /></td> : null}
      </tr>
      {open
        ? h.categories.map((c) => (
            <tr key={c.name} className="dj-row-sub">
              <td><Link href={`/hareketler?category=${encodeURIComponent(c.name)}&month=${month}`}>{c.name}</Link> <span className="muted" style={{ fontSize: 12 }}>({c.count} kayıt)</span></td>
              <td className="num"><Money value={c.current} /></td>
              <td className="num"><Money value={c.previous} /></td>
              <td className="num"><Change f={c} /></td>
              {current ? <td className="num"><Money value={c.previousFull} /></td> : null}
            </tr>
          ))
        : null}
    </>
  );
}
