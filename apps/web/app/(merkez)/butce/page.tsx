'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { monthName } from '@/lib/format';
import { Alert, Button, Card, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Row { kind: 'REVENUE' | 'OPEX' | 'COGS'; category: string; budget: string | null; actual: string; diff: string | null; ratio: string | null }
interface Budget {
  month: string; businessId: string | null; editable: boolean; hasBudget: boolean; rows: Row[]; unbudgetedActual: number;
  totals: Record<'revenue' | 'expenses' | 'result', { budget: string | null; actual: string }>;
}
const SECTIONS: { kind: Row['kind']; title: string }[] = [
  { kind: 'REVENUE', title: 'Net satış' },
  { kind: 'COGS', title: 'Satılan ürün/hizmet maliyeti' },
  { kind: 'OPEX', title: 'Faaliyet giderleri' },
];
const shiftMonth = (m: string, d: number) => {
  const [y, mm] = m.split('-').map(Number);
  const t = new Date(Date.UTC(y, mm - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};
const rk = (r: { kind: string; category: string }) => `${r.kind}|${r.category}`;

/** Gelirde hedefin altı, giderde hedefin üstü dikkat ister */
function Verdict({ r }: { r: Row }) {
  if (!r.budget || r.diff === null) return <span className="muted">Bütçe yok</span>;
  const d = Number(r.diff);
  if (d === 0) return <StatusBadge tone="good">Hedefte</StatusBadge>;
  const bad = r.kind === 'REVENUE' ? d < 0 : d > 0;
  return <StatusBadge tone={bad ? 'warning' : 'good'}>{r.kind === 'REVENUE' ? (d < 0 ? 'Hedefin altında' : 'Hedefin üstünde') : d > 0 ? 'Bütçe aşıldı' : 'Bütçe içinde'}</StatusBadge>;
}

export default function BudgetPage() {
  const meta = useMeta();
  const [month, setMonth] = useState('');
  const [businessId, setBusiness] = useState(meta.businesses[0]?.id ?? '');
  const qs = new URLSearchParams();
  if (month) qs.set('month', month);
  if (businessId) qs.set('businessId', businessId);
  const { data, error, loading, reload } = useApi<Budget>(`/butce?${qs}`);
  const m = data?.month ?? month;
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editKey, setEditKey] = useState('');
  const viewKey = `${m}|${businessId}`;
  // Ay veya işletme değişince taslak düzenlemeler bırakılır
  const draft = editKey === viewKey ? edits : {};
  const setEdit = (k: string, v: string) => { setEditKey(viewKey); setEdits((e) => ({ ...(editKey === viewKey ? e : {}), [k]: v })); };
  const dirty = Object.keys(draft).length > 0;
  const save = useSubmit(async () => {
    const lines = Object.entries(draft).map(([k, v]) => {
      const [kind, ...rest] = k.split('|');
      return { kind, category: rest.join('|'), amount: v.trim() === '' ? null : normalizeAmount(v) };
    });
    await api('/butce', { method: 'PUT', json: { businessId, month: m, lines } });
    setEdits({});
    await reload();
  });
  const copy = useSubmit(async () => {
    await api('/butce/kopyala', { method: 'POST', json: { businessId, fromMonth: shiftMonth(m, -1), toMonth: m } });
    await reload();
  });
  const value = (r: Row) => (rk(r) in draft ? draft[rk(r)] : r.budget ? r.budget.replace('.', ',') : '');
  return (
    <>
      <PageHeader title="Bütçe" description="İşletme ve ay bazında satış hedefi ile gider kalemi bütçeleri; gerçekleşen tutarlarla karşılaştırma." />
      <ProcedureNote>
        <ul>
          <li>Gerçekleşen tutarlar aynı aya ait (tahakkuk esaslı) satış, maliyet ve gider kayıtlarından gelir; ödeme tarihine bakılmaz. Tutarlar KDV hariçtir.</li>
          <li>Bütçe girilmemiş kalem “Bütçe yok” görünür; sıfır sayılmaz. Bütçe yalnız hedeftir, kayıt oluşturmaz.</li>
          <li>Bütçeyi merkez yöneticisi girer. Önceki ayın bütçesini kopyalayıp yalnız değişen kalemleri düzeltebilirsiniz.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki ay" onClick={() => m && setMonth(shiftMonth(m, -1))}>‹</Button>
            <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} style={{ maxWidth: 180 }} />
            <Button size="sm" type="button" aria-label="Sonraki ay" onClick={() => m && setMonth(shiftMonth(m, 1))}>›</Button>
          </div>
        )}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler (yalnız görüntüleme)" /></select>}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          <div className="dj-forecast-grid">
            {([['revenue', 'Net satış'], ['expenses', 'Maliyet ve gider'], ['result', 'Yönetimsel sonuç']] as const).map(([k, label]) => (
              <div key={k} className="dj-kpi">
                <span className="dj-kpi-label">{label} · {monthName(data.month)}</span>
                <span className="dj-kpi-value"><Money value={data.totals[k].actual} /></span>
                <span className="dj-kpi-meta">{data.totals[k].budget !== null ? <>Bütçe: <Money value={data.totals[k].budget} /></> : 'Bütçe girilmedi'} · dönem toplamı</span>
              </div>
            ))}
          </div>
          {!data.hasBudget && data.editable ? (
            <Alert tone="info" title={`${monthName(data.month)} için bütçe girilmedi`} action={<Button busy={copy.busy} onClick={() => void copy.run()}>{monthName(shiftMonth(data.month, -1))} bütçesini kopyala</Button>}>Aşağıdaki tabloya hedefleri girin veya önceki ayı kopyalayın.</Alert>
          ) : null}
          {copy.error ? <Alert tone="warning" title="Kopyalanamadı">{copy.error.message}</Alert> : null}
          {!businessId ? <Alert tone="info" title="Tüm işletmelerin toplamı">Bütçe girmek için bir işletme seçin.</Alert> : null}
          {data.unbudgetedActual > 0 && data.hasBudget ? <Alert tone="warning" title={`${data.unbudgetedActual} kalemde bütçesiz gider var`}>Bu kalemlerin gerçekleşeni bütçe toplamına dahil değildir.</Alert> : null}
          {SECTIONS.map((sec) => {
            const rows = data.rows.filter((r) => r.kind === sec.kind);
            if (!rows.length) return null;
            return (
              <Card key={sec.kind} title={sec.title}>
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th>Kalem</th><th className="num">Bütçe</th><th className="num">Gerçekleşen</th><th className="num">Fark</th><th className="num">Gerçekleşme</th><th>Durum</th></tr></thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={rk(r)}>
                          <td>{r.kind === 'REVENUE' ? 'Net satış hedefi' : r.category}</td>
                          <td className="num">{data.editable ? <MoneyInput id={`b-${rk(r)}`} label={`${r.kind === 'REVENUE' ? 'Net satış' : r.category} bütçesi`} value={value(r)} onChange={(v) => setEdit(rk(r), v)} /> : r.budget ? <Money value={r.budget} /> : <span className="muted">—</span>}</td>
                          <td className="num"><Money value={r.actual} /></td>
                          <td className="num">{r.diff !== null ? <Money value={r.diff} sign /> : <span className="muted">—</span>}</td>
                          <td className="num">{r.ratio !== null ? `%${Number(r.ratio).toLocaleString('tr-TR')}` : <span className="muted">—</span>}</td>
                          <td><Verdict r={r} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            );
          })}
          {data.editable ? (
            <div className="row" style={{ gap: 8, position: 'sticky', bottom: 0, background: 'var(--dj-surface-0)', padding: '8px 0' }}>
              <Button variant="primary" busy={save.busy} disabled={!dirty} onClick={() => void save.run()}>Bütçeyi kaydet</Button>
              {dirty ? <Button onClick={() => setEdits({})}>Değişiklikleri bırak</Button> : null}
              {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
