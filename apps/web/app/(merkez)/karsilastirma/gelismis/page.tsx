'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date as formatDate, pct, todayTr } from '@/lib/format';
import { Alert, Card, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Fair { current: string; previous: string | null; percent: string | null; currentPerDay: string | null; previousPerDay: string | null; perDayPercent: string | null; comparable: boolean; notes: string[] }
interface Measure { firstSaleDate: string | null; salesDays: { current: number; previous: number }; netRevenue: Fair; costs: Fair; result: { current: string; previous: string | null } }
interface Resp { range: { from: string; to: string; previousFrom: string; previousTo: string; label: string; previousLabel: string; days: number }; by: 'business' | 'branch'; total: Measure; items: (Measure & { id: string; name: string })[]; note: string }

const PRESETS = [
  { value: 'today', label: 'Bugün' }, { value: 'yesterday', label: 'Dün' }, { value: 'week', label: 'Bu hafta' }, { value: 'month', label: 'Bu ay' },
  { value: 'last_year', label: 'Geçen yıl aynı dönem' }, { value: 'last3', label: 'Son 3 ay' }, { value: 'last6', label: 'Son 6 ay' }, { value: 'last12', label: 'Son 12 ay' }, { value: 'custom', label: 'Özel aralık' },
] as const;

function Pct({ v }: { v: string | null }) {
  return v === null ? <span className="muted">—</span> : <span>{pct(v)}</span>;
}

export default function AdvancedComparePage() {
  const meta = useMeta();
  const today = todayTr();
  const [preset, setPreset] = useState<string>('month');
  const [by, setBy] = useState<'business' | 'branch'>('business');
  const [businessId, setBusiness] = useState('');
  const [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [to, setTo] = useState(today);
  const q = new URLSearchParams({ preset, by });
  if (businessId) q.set('businessId', businessId);
  if (preset === 'custom') { q.set('from', from); q.set('to', to); }
  const r = useApi<Resp>(`/planlama/karsilastirma?${q}`);
  const d = r.data;
  const row = (name: string, m: Measure, total = false) => {
    const notes = Array.from(new Set([...m.netRevenue.notes, ...m.costs.notes]));
    return (
      <tr key={name} className={total ? 'dj-row-total' : undefined}>
        <td style={{ minWidth: '12rem' }}>{name}{notes.length ? <div className="muted dj-small">{notes.join(' · ')}</div> : null}</td>
        <td className="num"><Money value={m.netRevenue.current} /></td>
        <td className="num">{m.netRevenue.previous === null ? <span className="muted">Veri yok</span> : <Money value={m.netRevenue.previous} />}</td>
        <td className="num"><Pct v={m.netRevenue.percent} /></td>
        <td className="num">{m.netRevenue.currentPerDay ? <Money value={m.netRevenue.currentPerDay} /> : '—'}</td>
        <td className="num"><Pct v={m.netRevenue.perDayPercent} /></td>
        <td className="num"><Money value={m.costs.current} /></td>
        <td className="num"><Money value={m.result.current} sign /></td>
        <td className="num">{m.result.previous === null ? <span className="muted">—</span> : <Money value={m.result.previous} sign />}</td>
        <td className="num">{m.salesDays.current} / {m.salesDays.previous}</td>
      </tr>
    );
  };
  return (
    <>
      <PageHeader title="Gelişmiş karşılaştırma" description="Seçilen dönemi önceki eşdeğer dönemle karşılaştırın; şirketleri veya şubeleri yan yana görün." />
      <ProcedureNote>
        <ul>
          <li>Önceki dönemde veri yoksa veya birim dönem içinde açıldıysa <strong>yüzde verilmez</strong>; sıfırla doldurulmaz.</li>
          <li>Satış günü sayısı farklıysa günlük ortalama karşılaştırmasına bakın.</li>
          <li>Tutarlar tahakkuk esaslı ve KDV hariçtir. Şubesiz merkez gideri şube satırlarına dağıtılmaz; toplam satırı tüm kapsamı içerir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Dönem">{(id) => <select id={id} value={preset} onChange={(e) => setPreset(e.target.value)}>{PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>}</Field>
        {preset === 'custom' ? (
          <>
            <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
            <Field label="Bitiş">{(id) => <input id={id} type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />}</Field>
          </>
        ) : null}
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <Field label="Yan yana">{(id) => <select id={id} value={by} onChange={(e) => setBy(e.target.value as 'business' | 'branch')}><option value="business">Şirketler</option><option value="branch">Şubeler</option></select>}</Field>
      </form>
      {r.loading && !d ? <Loading /> : r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : d ? (
        <div className="stack">
          <div className="dj-plan-grid">
            <div className="dj-plan-cell"><span className="dj-plan-label">Net satış</span><span className="dj-plan-value"><Money value={d.total.netRevenue.current} /></span><span className="dj-plan-meta">{formatDate(d.range.from)} – {formatDate(d.range.to)}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Önceki dönem</span><span className="dj-plan-value">{d.total.netRevenue.previous === null ? 'Veri yok' : <Money value={d.total.netRevenue.previous} />}</span><span className="dj-plan-meta">{formatDate(d.range.previousFrom)} – {formatDate(d.range.previousTo)}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Değişim</span><span className="dj-plan-value"><Pct v={d.total.netRevenue.percent} /></span><span className="dj-plan-meta">{d.total.netRevenue.comparable ? 'Karşılaştırılabilir' : 'Karşılaştırılamaz'}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Yönetimsel sonuç</span><span className="dj-plan-value"><Money value={d.total.result.current} sign /></span><span className="dj-plan-meta">Önceki: {d.total.result.previous === null ? '—' : <Money value={d.total.result.previous} sign />}</span></div>
          </div>
          {!d.total.netRevenue.comparable ? <Alert tone="info" title="Yüzde verilmedi">{d.total.netRevenue.notes.join(' · ') || 'Önceki dönemde karşılaştırılabilir veri yok.'}</Alert> : null}
          <Card title={by === 'branch' ? 'Şubeler yan yana' : 'Şirketler yan yana'} subtitle={`${d.range.label} ve ${d.range.previousLabel}`}>
            {d.items.length === 0 ? <p className="muted">Bu kapsamda gösterilecek birim yok.</p> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>{by === 'branch' ? 'Şube' : 'Şirket'}</th><th className="num">Net satış</th><th className="num">Önceki</th><th className="num">Değişim</th><th className="num">Günlük ort.</th><th className="num">Günlük değişim</th><th className="num">Maliyet + gider</th><th className="num">Sonuç</th><th className="num">Önceki sonuç</th><th className="num">Satış günü</th></tr></thead>
                  <tbody>
                    {d.items.map((i) => row(i.name, i))}
                    {row('Toplam', d.total, true)}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted dj-small">{d.note}</p>
          </Card>
          <p className="dj-small"><StatusBadge tone="info">Bilgi</StatusBadge> Satış günü sütunu “bu dönem / önceki dönem” biçimindedir.</p>
        </div>
      ) : null}
    </>
  );
}
