'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, normalizeAmount, PageHeader, ProcedureNote, SelectOptions, StatusBadge, useConfirm } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Params {
  salaryIncreasePct?: number; rentIncreasePct?: number; salesChangePct?: number; priceChangePct?: number; investment?: string;
  newBranch?: { revenue: string; fixedCosts: string; startMonth: number; investment?: string } | null;
  closeBranch?: { revenue: string; variableCosts: string; fixedCosts: string; fromMonth: number } | null;
}
interface Scenario { id: string; name: string; businessId: string | null; params: Params; updatedAt: string }
interface Base { period: { from: string; to: string; monthsWithSales: number }; base: Record<'revenue' | 'variableCosts' | 'salaries' | 'rent' | 'otherFixed' | 'openingCash', string>; salarySeparated: boolean; costsComplete: boolean; notes: string[] }
interface Result { id: string | null; name: string; baseline: boolean; months: { month: number; revenue: string; result: string; closingCash: string }[]; totals: { revenue: string; result: string; endCash: string; lowestCash: string; lowestMonth: number }; vsBaseline: { result: string; endCash: string } | null }
interface Sim { base: Base; months: number; results: Result[]; note: string }

const EMPTY = { name: '', salary: '', rent: '', sales: '', price: '', investment: '', nbRevenue: '', nbFixed: '', nbStart: '1', nbInvest: '', cbRevenue: '', cbVariable: '', cbFixed: '', cbFrom: '1' };
type Form = typeof EMPTY;
const n = (v: string) => (v.trim() === '' ? undefined : Number(v.replace(',', '.')));
const amt = (v: string) => (v.trim() === '' ? undefined : normalizeAmount(v));
function toParams(f: Form): Params {
  return {
    salaryIncreasePct: n(f.salary), rentIncreasePct: n(f.rent), salesChangePct: n(f.sales), priceChangePct: n(f.price), investment: amt(f.investment),
    newBranch: f.nbRevenue || f.nbFixed ? { revenue: amt(f.nbRevenue) ?? '0', fixedCosts: amt(f.nbFixed) ?? '0', startMonth: Number(f.nbStart) || 1, investment: amt(f.nbInvest) } : null,
    closeBranch: f.cbRevenue || f.cbFixed ? { revenue: amt(f.cbRevenue) ?? '0', variableCosts: amt(f.cbVariable) ?? '0', fixedCosts: amt(f.cbFixed) ?? '0', fromMonth: Number(f.cbFrom) || 1 } : null,
  };
}
const describe = (p: Params) => [
  p.salaryIncreasePct ? `Maaş %${p.salaryIncreasePct}` : '', p.rentIncreasePct ? `Kira %${p.rentIncreasePct}` : '', p.salesChangePct ? `Satış adedi %${p.salesChangePct}` : '', p.priceChangePct ? `Fiyat %${p.priceChangePct}` : '',
  p.investment ? 'Yatırım' : '', p.newBranch ? 'Yeni şube' : '', p.closeBranch ? 'Şube kapatma' : '',
].filter(Boolean).join(' · ') || 'Değişiklik yok';

export default function ScenariosPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const base = useApi<Base>(`/planlama/senaryo-tabani${businessId ? `?businessId=${businessId}` : ''}`);
  const list = useApi<{ items: Scenario[] }>('/planlama/senaryolar');
  const [f, setF] = useState<Form>(EMPTY);
  const [picked, setPicked] = useState<string[]>([]);
  const [sim, setSim] = useState<Sim | null>(null);
  const [confirmUi, confirm] = useConfirm();
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const run = useSubmit(async (ids: string[], draft: boolean) => {
    const r = await api<Sim>('/planlama/senaryolar/hesapla', { method: 'POST', json: { businessId: businessId || null, ids, drafts: draft ? [{ name: f.name || 'Kaydedilmemiş senaryo', params: toParams(f) }] : [], months: 12 } });
    setSim(r);
  });
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api('/planlama/senaryolar', { method: 'POST', json: { name: f.name, businessId: businessId || null, params: toParams(f) } });
    setF(EMPTY);
    list.reload();
  });
  const remove = async (s: Scenario) => {
    if (!(await confirm({ title: 'Senaryoyu arşivle', message: `"${s.name}" senaryo listesinden kaldırılır. Gerçek finansal kayıtlar etkilenmez.`, undo: 'Arşivlenen senaryo listede görünmez; gerekirse aynı değerlerle yeniden oluşturulabilir.', confirmLabel: 'Senaryoyu arşivle' }))) return;
    await api(`/planlama/senaryolar/${s.id}`, { method: 'DELETE' });
    setPicked(picked.filter((x) => x !== s.id));
    list.reload();
  };
  const field = (k: keyof Form, label: string, hint?: string, unit = '%') => <Field label={`${label} (${unit})`} optional hint={hint}>{(id) => <input id={id} inputMode="decimal" value={f[k]} onChange={set(k)} />}</Field>;
  return (
    <>
      {confirmUi}
      <PageHeader title="Senaryo simülasyonu" description="Maaş, kira, satış, fiyat, yatırım, yeni şube ve şube kapatma etkisini 12 ay için deneyin. Simülasyon gerçek kayıtları değiştirmez." />
      <ProcedureNote>
        <ul>
          <li>Taban, son 3 tamamlanmış ayın aylık ortalamasıdır (satış, değişken gider, maaş, kira, diğer sabit gider) ve bugünkü kullanılabilir nakittir.</li>
          <li>Satış adedi değişimi satış ve değişken gideri birlikte etkiler; fiyat değişimi yalnız satışı etkiler.</li>
          <li>Sonuçlar tahmindir; kaydedilen senaryo yalnız senaryo listesine yazılır, defter kayıtlarına dokunmaz.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => { setBusiness(e.target.value); setSim(null); }}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm grup" /></select>}</Field>
      </form>
      <div className="stack">
        {base.loading && !base.data ? <Loading /> : base.error ? <ErrorState error={base.error} onRetry={base.reload} /> : base.data ? (
          <Card title="Taban (aylık ortalama)" subtitle={`${date(base.data.period.from)} – ${date(base.data.period.to)}`}>
            <dl className="dj-dl">
              <dt>Net satış</dt><dd><Money value={base.data.base.revenue} /></dd>
              <dt>Değişken gider</dt><dd><Money value={base.data.base.variableCosts} /></dd>
              {base.data.salarySeparated ? <><dt>Maaş ve SGK</dt><dd><Money value={base.data.base.salaries} /></dd></> : null}
              <dt>Kira</dt><dd><Money value={base.data.base.rent} /></dd>
              <dt>Diğer sabit gider</dt><dd><Money value={base.data.base.otherFixed} /></dd>
              <dt>Bugünkü nakit</dt><dd><Money value={base.data.base.openingCash} /></dd>
            </dl>
            {base.data.notes.map((x) => <Alert key={x} tone="warning" title="Not">{x}</Alert>)}
          </Card>
        ) : null}

        <Card title="Yeni senaryo">
          <form onSubmit={(e) => void save.run(e)} className="stack">
            <Field label="Senaryo adı">{(id) => <input id={id} required minLength={2} maxLength={80} value={f.name} onChange={set('name')} placeholder="Örn. Kira artışı ve fiyat güncellemesi" />}</Field>
            <div className="dj-scenario-grid">
              {base.data?.salarySeparated ? field('salary', 'Maaş artışı') : null}
              {field('rent', 'Kira artışı')}
              {field('sales', 'Satış adedi değişimi', 'Düşüş için eksi girin')}
              {field('price', 'Fiyat değişimi')}
              {field('investment', 'Yatırım', 'İlk ay nakitten düşer', '₺')}
            </div>
            <details className="dj-advanced">
              <summary>Yeni şube veya şube kapatma</summary>
              <fieldset className="dj-fieldset"><legend>Yeni şube</legend>
                <div className="dj-scenario-grid">{field('nbRevenue', 'Aylık satış', undefined, '₺')}{field('nbFixed', 'Aylık sabit gider', undefined, '₺')}{field('nbStart', 'Açılış ayı', '1 = gelecek ay', 'ay')}{field('nbInvest', 'Açılış yatırımı', undefined, '₺')}</div>
              </fieldset>
              <fieldset className="dj-fieldset"><legend>Şube kapatma</legend>
                <div className="dj-scenario-grid">{field('cbRevenue', 'Şubenin aylık satışı', undefined, '₺')}{field('cbVariable', 'Değişken gideri', undefined, '₺')}{field('cbFixed', 'Sabit gideri', undefined, '₺')}{field('cbFrom', 'Kapanış ayı', undefined, 'ay')}</div>
              </fieldset>
            </details>
            {save.error ? <ErrorState error={save.error} /> : null}
            {run.error ? <ErrorState error={run.error} /> : null}
            <div className="dj-form-actions">
              <Button type="button" busy={run.busy} onClick={() => void run.run(picked, true)}>Kaydetmeden hesapla</Button>
              <Button type="submit" variant="primary" busy={save.busy}>Senaryoyu kaydet</Button>
            </div>
          </form>
        </Card>

        <Card title="Kayıtlı senaryolar" subtitle="Karşılaştırmak için en fazla 6 senaryo seçin">
          {list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data?.items.length ? <EmptyState title="Kayıtlı senaryo yok" reason="Yukarıdan bir senaryo oluşturup kaydedin." /> : (
            <>
              <ul className="dj-brief-list">
                {list.data.items.map((s) => (
                  <li key={s.id}>
                    <label className="dj-checks"><input type="checkbox" checked={picked.includes(s.id)} disabled={!picked.includes(s.id) && picked.length >= 6} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} /> <strong>{s.name}</strong></label>
                    <span className="muted dj-small"> {describe(s.params)}</span>{' '}
                    <button type="button" className="dj-linklike" onClick={() => void remove(s)} aria-label={`${s.name} senaryosunu arşivle`}>Arşivle</button>
                  </li>
                ))}
              </ul>
              <div className="dj-form-actions"><Button variant="primary" disabled={!picked.length} busy={run.busy} onClick={() => void run.run(picked, false)}>Seçilenleri karşılaştır</Button></div>
            </>
          )}
        </Card>

        {sim ? (
          <Card title="Karşılaştırma (12 ay)" subtitle={sim.note}>
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Senaryo</th><th className="num">Toplam satış</th><th className="num">Toplam sonuç</th><th className="num">Mevcut duruma göre sonuç</th><th className="num">{sim.months}. ay sonu nakit</th><th className="num">Mevcut duruma göre nakit</th><th className="num">En düşük nakit</th><th>Durum</th></tr></thead>
                <tbody>
                  {sim.results.map((r, i) => (
                    <tr key={`${r.id ?? 'd'}${i}`} className={r.baseline ? 'dj-row-total' : undefined}>
                      <td>{r.name}</td><td className="num"><Money value={r.totals.revenue} /></td><td className="num"><Money value={r.totals.result} sign /></td>
                      <td className="num">{r.baseline ? <span className="muted">Karşılaştırma tabanı</span> : <Money value={r.vsBaseline?.result ?? '0'} sign />}</td>
                      <td className="num"><Money value={r.totals.endCash} /></td>
                      <td className="num">{r.baseline ? <span className="muted">—</span> : <Money value={r.vsBaseline?.endCash ?? '0'} sign />}</td>
                      <td className="num"><Money value={r.totals.lowestCash} /> <span className="muted dj-small">({r.totals.lowestMonth}. ay)</span></td>
                      <td>{Number(r.totals.lowestCash) < 0 ? <StatusBadge tone="critical">Nakit açığı</StatusBadge> : <StatusBadge tone="good">Nakit yeterli</StatusBadge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {sim.base.costsComplete ? null : <Alert tone="warning" title="Maliyet verisi eksik">Sonuçlar kesin değildir.</Alert>}
          </Card>
        ) : null}
      </div>
    </>
  );
}
