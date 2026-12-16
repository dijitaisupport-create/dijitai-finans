'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { monthName, todayTr } from '@/lib/format';
import { Alert, Button, Card, Dialog, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, StatusBadge } from '@/components/ui';

type T = { budget: string | null; actual: string; expectedMonthEnd?: string | null };
interface Year {
  year: number;
  months: { month: string; state: 'closed' | 'current' | 'future'; hasBudget: boolean; totals: Record<'revenue' | 'expenses' | 'result', T> }[];
  totals: Record<'revenue' | 'expenses' | 'result', { budget: string | null; actual: string | null; expectedYearEnd: string | null }>;
}
const STATE = { closed: { tone: 'neutral', label: 'Kapandı' }, current: { tone: 'info', label: 'Devam ediyor' }, future: { tone: 'neutral', label: 'Gelecek' } } as const;

/** Yıllık bütçe görünümü: 12 ay, yıl toplamı, yıl sonu beklentisi ve yıllık tutarı aylara dağıtma */
export function BudgetYear({ businessId, branchId, editable }: { businessId: string; branchId: string; editable: boolean }) {
  const thisYear = Number(todayTr().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const q = new URLSearchParams({ year: String(year) });
  if (businessId) q.set('businessId', businessId);
  if (branchId) q.set('branchId', branchId);
  const r = useApi<Year>(`/butce/yil?${q}`);
  const [open, setOpen] = useState(false);
  const d = r.data;
  const cell = (v: string | null | undefined, sign = false) => (v === null || v === undefined ? <span className="muted">—</span> : <Money value={v} sign={sign} />);
  return (
    <div className="stack">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Button size="sm" aria-label="Önceki yıl" onClick={() => setYear(year - 1)}>‹</Button>
        <strong>{year}</strong>
        <Button size="sm" aria-label="Sonraki yıl" onClick={() => setYear(year + 1)} disabled={year >= thisYear + 2}>›</Button>
        {editable && businessId ? <Button variant="primary" onClick={() => setOpen(true)}>Yıllık bütçe gir</Button> : null}
      </div>
      {!businessId ? <Alert tone="info" title="Tüm işletmelerin toplamı">Yıllık bütçe girmek için bir işletme seçin.</Alert> : null}
      {r.loading && !d ? <Loading /> : r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : d ? (
        <>
          <div className="dj-plan-grid">
            {([['revenue', 'Net satış'], ['expenses', 'Maliyet ve gider'], ['result', 'Yönetimsel sonuç']] as const).map(([k, label]) => (
              <div key={k} className="dj-plan-cell">
                <span className="dj-plan-label">{label} · {d.year}</span>
                <span className="dj-plan-value">{cell(d.totals[k].actual, k === 'result')}</span>
                <span className="dj-plan-meta">Bütçe: {d.totals[k].budget === null ? 'girilmedi' : <Money value={d.totals[k].budget} sign={k === 'result'} />} · Yıl sonu beklenen: {d.totals[k].expectedYearEnd === null ? 'hesaplanamaz' : <Money value={d.totals[k].expectedYearEnd} sign={k === 'result'} />}</span>
              </div>
            ))}
          </div>
          <Card title="Aylara göre" subtitle="Yıl sonu beklentisi: geçen aylar gerçekleşen, bu ay ay sonu beklentisi, gelecek aylar bütçe. Gelecek bir ayın bütçesi yoksa hesaplanmaz.">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Ay</th><th>Durum</th><th className="num">Satış bütçesi</th><th className="num">Gerçekleşen satış</th><th className="num">Gider bütçesi</th><th className="num">Gerçekleşen gider</th><th className="num">Gider aşımı</th><th className="num">Sonuç</th></tr></thead>
                <tbody>
                  {d.months.map((m) => {
                    const over = m.totals.expenses.budget !== null && Number(m.totals.expenses.actual) > Number(m.totals.expenses.budget) ? String(Number(m.totals.expenses.actual) - Number(m.totals.expenses.budget)) : null;
                    return (
                      <tr key={m.month}>
                        <td>{monthName(m.month)}</td>
                        <td><StatusBadge tone={STATE[m.state].tone}>{STATE[m.state].label}</StatusBadge></td>
                        <td className="num">{cell(m.totals.revenue.budget)}</td>
                        <td className="num">{m.state === 'future' ? <span className="muted">—</span> : cell(m.totals.revenue.actual)}</td>
                        <td className="num">{cell(m.totals.expenses.budget)}</td>
                        <td className="num">{m.state === 'future' ? <span className="muted">—</span> : cell(m.totals.expenses.actual)}</td>
                        <td className="num">{over ? <StatusBadge tone="warning"><Money value={over} /></StatusBadge> : <span className="muted">—</span>}</td>
                        <td className="num">{m.state === 'future' ? <span className="muted">—</span> : cell(m.totals.result.actual, true)}</td>
                      </tr>
                    );
                  })}
                  <tr className="dj-row-total"><td>Yıl</td><td /><td className="num">{cell(d.totals.revenue.budget)}</td><td className="num">{cell(d.totals.revenue.actual)}</td><td className="num">{cell(d.totals.expenses.budget)}</td><td className="num">{cell(d.totals.expenses.actual)}</td><td /><td className="num">{cell(d.totals.result.actual, true)}</td></tr>
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : null}
      {open ? <AnnualDialog year={year} businessId={businessId} branchId={branchId} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); r.reload(); }} /> : null}
    </div>
  );
}

function AnnualDialog({ year, businessId, branchId, onClose, onSaved }: { year: number; businessId: string; branchId: string; onClose: () => void; onSaved: () => void }) {
  const [lines, setLines] = useState<{ kind: 'REVENUE' | 'OPEX' | 'COGS'; category: string; amount: string }[]>([{ kind: 'REVENUE', category: '', amount: '' }]);
  const [mode, setMode] = useState<'EQUAL' | 'MONTHLY'>('EQUAL');
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const save = useSubmit(async () => {
    const valid = lines.filter((l) => l.amount.trim());
    if (!valid.length) throw new Error('En az bir satıra tutar girin');
    await api('/butce/yillik', { method: 'PUT', json: { businessId, branchId: branchId || null, year, mode, lines: valid.map((l) => ({ kind: l.kind, category: l.kind === 'REVENUE' ? '' : l.category, amount: normalizeAmount(l.amount) })) } });
    onSaved();
  });
  return (
    <Dialog open onClose={onClose} title={`${year} yıllık bütçe`}>
      <form className="dj-form" onSubmit={(e) => { e.preventDefault(); void save.run(); }}>
        <p className="muted dj-small">Girilen tutar 12 aya dağıtılır ve bu kalemlerin aylık bütçesinin yerine geçer. Kayıt oluşturmaz, yalnız hedeftir.</p>
        <Field label="Tutar türü">{(id) => <select id={id} value={mode} onChange={(e) => setMode(e.target.value as 'EQUAL' | 'MONTHLY')}><option value="EQUAL">Yıllık toplam (12 aya eşit bölünür)</option><option value="MONTHLY">Aylık tutar (her aya aynı)</option></select>}</Field>
        {lines.map((l, i) => (
          <fieldset key={i} className="dj-fieldset">
            <legend>Satır {i + 1}</legend>
            <Field label="Tür">{(id) => <select id={id} value={l.kind} onChange={(e) => set(i, { kind: e.target.value as 'REVENUE' })}><option value="REVENUE">Net satış hedefi</option><option value="COGS">Satılan ürün/hizmet maliyeti</option><option value="OPEX">Faaliyet gideri</option></select>}</Field>
            {l.kind !== 'REVENUE' ? <Field label="Kalem adı">{(id) => <input id={id} value={l.category} maxLength={60} required onChange={(e) => set(i, { category: e.target.value })} />}</Field> : null}
            <MoneyInput id={`yil-${i}`} label={mode === 'EQUAL' ? 'Yıllık tutar (TL)' : 'Aylık tutar (TL)'} value={l.amount} onChange={(v) => set(i, { amount: v })} />
          </fieldset>
        ))}
        <Button type="button" onClick={() => setLines((ls) => [...ls, { kind: 'OPEX', category: '', amount: '' }])}>Satır ekle</Button>
        {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
        <div className="dj-form-actions">
          <Button type="button" onClick={onClose}>Vazgeç</Button>
          <Button type="submit" variant="primary" busy={save.busy}>Yıllık bütçeyi kaydet</Button>
        </div>
      </form>
    </Dialog>
  );
}
