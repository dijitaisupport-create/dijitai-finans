'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { monthName } from '@/lib/format';
import { Alert, Button, Card, Dialog, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { branchName, useMeta } from '@/components/shell/meta';

interface Br { branchId: string; revenue: string; cogs: string; opex: string; directResult: string; allocated: string | null; resultAfter: string | null; cogsMissing: boolean }
interface Report {
  month: string; businessId: string; canAllocate: boolean; reason: string | null;
  rule: { validFromMonth: string; basis: string; basisLabel: string } | null;
  branches: Br[];
  center: { revenue: string; cogs: string; opex: string; centerCost: string; unallocatedCost: string; pool: string };
  totals: { before: string; after: string | null };
}
type View = 'before' | 'after';
const BASES = [
  { value: 'REVENUE', label: 'Net satış payına göre' },
  { value: 'HEADCOUNT', label: 'Personel sayısına göre' },
  { value: 'EQUAL', label: 'Şubelere eşit' },
  { value: 'FIXED', label: 'Sabit oranlarla' },
];
const shiftMonth = (m: string, d: number) => {
  const [y, mm] = m.split('-').map(Number);
  const t = new Date(Date.UTC(y, mm - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};

export default function BranchProfitPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState(meta.businesses[0]?.id ?? '');
  const [month, setMonth] = useState('');
  const [view, setView] = useState<View>('before');
  const [editing, setEditing] = useState(false);
  const { data, error, loading, reload } = useApi<Report>(businessId ? `/sube-karliligi?businessId=${businessId}${month ? `&month=${month}` : ''}` : null);
  const m = data?.month ?? month;
  const after = view === 'after' && !!data?.canAllocate;
  const isAdmin = meta.role === 'CENTER_ADMIN';
  return (
    <>
      <PageHeader title="Şube kârlılığı" description="Şubelerin net satışı, maliyeti, gideri ve yönetimsel sonucu; merkez giderlerinin şubelere dağıtılmış hali ayrı görünümde." actions={isAdmin && businessId ? <Button onClick={() => setEditing(true)}>Dağıtım kuralını düzenle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li><strong>Dağıtım öncesi:</strong> her şube yalnız kendi kayıtlarıyla görünür; şubesiz merkez gelir ve giderleri ayrı satırdadır.</li>
          <li><strong>Dağıtım sonrası:</strong> şubesiz maliyet ve giderler (merkeze ait ve dağıtılmamış) işletmenin kuralına göre şubelere paylaştırılır. Defter kaydı oluşmaz; iki görünümün toplamı aynıdır, birlikte toplanmaz.</li>
          <li>Satışı olup maliyet kaydı olmayan şubede sonuç kesin değildir ve işaretlenir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="İşletme seçin" /></select>}</Field>
        <Field label="Ay">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki ay" onClick={() => m && setMonth(shiftMonth(m, -1))}>‹</Button>
            <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} style={{ maxWidth: 180 }} />
            <Button size="sm" type="button" aria-label="Sonraki ay" onClick={() => m && setMonth(shiftMonth(m, 1))}>›</Button>
          </div>
        )}</Field>
        <div style={{ alignSelf: 'end' }}><Segmented label="Görünüm" value={view} onChange={setView} options={[{ value: 'before', label: 'Dağıtım öncesi' }, { value: 'after', label: 'Dağıtım sonrası' }]} /></div>
      </form>
      {!businessId ? <Alert tone="info" title="İşletme seçin">Şube kârlılığı işletme bazında hesaplanır.</Alert> : loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          <p className="muted" style={{ margin: 0 }}>
            {monthName(data.month)} · dönem toplamı · {data.rule ? `Dağıtım kuralı: ${data.rule.basisLabel} (${monthName(data.rule.validFromMonth)} itibarıyla)` : 'Dağıtım kuralı tanımlı değil'}
          </p>
          {view === 'after' && !data.canAllocate ? <Alert tone="warning" title="Dağıtım yapılamadı">{data.reason}</Alert> : null}
          <Card title={after ? 'Dağıtım sonrası' : 'Dağıtım öncesi'}>
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Şube</th><th className="num">Net satış</th><th className="num">Maliyet</th><th className="num">Gider</th><th className="num">Doğrudan sonuç</th>{after ? <><th className="num">Merkez payı</th><th className="num">Sonuç</th></> : null}<th>Durum</th></tr></thead>
                <tbody>
                  {data.branches.map((b) => (
                    <tr key={b.branchId}>
                      <td>{branchName(meta, b.branchId)}</td>
                      <td className="num"><Money value={b.revenue} /></td>
                      <td className="num"><Money value={b.cogs} /></td>
                      <td className="num"><Money value={b.opex} /></td>
                      <td className="num"><Money value={b.directResult} /></td>
                      {after ? <><td className="num"><Money value={String(-Number(b.allocated))} /></td><td className="num"><strong><Money value={b.resultAfter} /></strong></td></> : null}
                      <td>{b.cogsMissing ? <StatusBadge tone="warning">Maliyet eksik, kesin değil</StatusBadge> : <StatusBadge tone="neutral">Kayıtlara göre</StatusBadge>}</td>
                    </tr>
                  ))}
                  <tr>
                    <td>Merkez (şubesiz){!after && Number(data.center.unallocatedCost) ? <div className="muted" style={{ fontSize: 12 }}>Dağıtılmamış: <Money value={data.center.unallocatedCost} /></div> : null}</td>
                    <td className="num"><Money value={data.center.revenue} /></td>
                    <td className="num">{after ? <span className="muted">Dağıtıldı</span> : <Money value={data.center.cogs} />}</td>
                    <td className="num">{after ? <span className="muted">Dağıtıldı</span> : <Money value={data.center.opex} />}</td>
                    <td className="num"><Money value={after ? data.center.revenue : String(Number(data.center.revenue) - Number(data.center.pool))} /></td>
                    {after ? <><td className="num"><Money value={data.center.pool} /></td><td className="num"><strong><Money value={data.center.revenue} /></strong></td></> : null}
                    <td />
                  </tr>
                  <tr className="dj-row-total">
                    <td colSpan={after ? 6 : 4}>İşletme toplamı (yönetimsel sonuç)</td>
                    <td className="num"><strong><Money value={after ? data.totals.after : data.totals.before} /></strong></td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      ) : null}
      <Dialog open={editing} onClose={() => setEditing(false)} title="Dağıtım kuralı">
        {editing && data ? <RuleForm businessId={businessId} month={data.month} branchIds={data.branches.map((b) => b.branchId)} current={data.rule?.basis ?? 'REVENUE'} onDone={async () => { setEditing(false); await reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function RuleForm({ businessId, month, branchIds, current, onDone }: { businessId: string; month: string; branchIds: string[]; current: string; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [basis, setBasis] = useState(current);
  const [from, setFrom] = useState(month);
  const [weights, setWeights] = useState<Record<string, string>>(Object.fromEntries(branchIds.map((b) => [b, ''])));
  const sum = Object.values(weights).reduce((s, v) => s + (Number(v.replace(',', '.')) || 0), 0);
  const save = useSubmit(async () => {
    await api(`/dagitim-kurali/${businessId}`, { method: 'PUT', json: { validFromMonth: from, basis, weights: basis === 'FIXED' ? Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Number(v.replace(',', '.')) || 0])) : undefined } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Dağıtım ölçüsü">{(id) => <select id={id} value={basis} onChange={(e) => setBasis(e.target.value)}>{BASES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}</select>}</Field>
      <Field label="Geçerli olduğu ilk ay" hint="Sonraki aylar da bu kuralı kullanır; geçmiş aylar etkilenmez">{(id) => <input id={id} type="month" value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
      {basis === 'FIXED' ? (
        <fieldset style={{ gridColumn: '1 / -1', border: '1px solid var(--dj-border)', borderRadius: 8, padding: 12 }}>
          <legend>Şube oranları (%)</legend>
          {branchIds.map((b) => <Field key={b} label={branchName(meta, b)}>{(id) => <input id={id} inputMode="decimal" value={weights[b] ?? ''} onChange={(e) => setWeights((w) => ({ ...w, [b]: e.target.value }))} style={{ maxWidth: 120 }} />}</Field>)}
          <p style={{ margin: 0 }}>{Math.abs(sum - 100) < 0.001 ? <StatusBadge tone="good">Toplam %100</StatusBadge> : <StatusBadge tone="warning">Toplam %{sum.toLocaleString('tr-TR')}; %100 olmalı</StatusBadge>}</p>
        </fieldset>
      ) : null}
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kural kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!from || (basis === 'FIXED' && Math.abs(sum - 100) > 0.001)}>Kuralı kaydet</Button></div>
    </form>
  );
}
