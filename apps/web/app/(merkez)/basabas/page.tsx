'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { monthName, todayTr } from '@/lib/format';
import { Alert, Button, Card, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface BE {
  netRevenue: string; variableCosts: string; fixedCosts: string; salesDays: number;
  status: 'final' | 'provisional' | 'not_computable'; reason: string | null;
  contribution: string | null; contributionRatioPct: string | null; breakEvenRevenue: string | null; marginOfSafety: string | null;
  dailyTarget: string | null; monthlyTarget: string | null; workingDays: number | null; workingDaysBasis: 'sales_days' | 'calendar_days' | null; missing: string[];
}
interface Resp { month: string; from: string; to: string; days: number; partial: boolean; by: 'business' | 'branch'; total: BE; items: (BE & { id: string; name: string })[] }
interface Behaviors { items: { category: string; behavior: 'FIXED' | 'VARIABLE'; defined: boolean }[]; editable: boolean }

const STATUS: Record<BE['status'], { tone: 'good' | 'warning' | 'neutral'; label: string }> = { final: { tone: 'good', label: 'Kesin' }, provisional: { tone: 'warning', label: 'Geçici (maliyet eksik)' }, not_computable: { tone: 'neutral', label: 'Hesaplanamadı' } };
const lastMonths = (today: string, n: number) => Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - i, 1)); return d.toISOString().slice(0, 7); });

export default function BreakEvenPage() {
  const meta = useMeta();
  const today = todayTr();
  const months = lastMonths(today, 13);
  const [month, setMonth] = useState(months[1]);
  const [businessId, setBusiness] = useState('');
  const [by, setBy] = useState<'business' | 'branch'>('business');
  const r = useApi<Resp>(`/planlama/basabas?month=${month}&by=${by}${businessId ? `&businessId=${businessId}` : ''}`);
  const beh = useApi<Behaviors>('/planlama/maliyet-davranisi');
  const t = r.data?.total;
  return (
    <>
      <PageHeader title="Başa baş noktası" description="Sabit ve değişken giderlere göre zarar etmemek için gereken ciro ve önerilen satış hedefi." />
      <ProcedureNote>
        <ul>
          <li><strong>Katkı payı</strong> = net satış − değişken giderler (satılan ürün/hizmet maliyeti ve değişken işaretli kalemler, ör. POS komisyonu).</li>
          <li><strong>Başa baş cirosu</strong> = sabit giderler ÷ katkı oranı; aylık satış hedefi budur. <strong>Günlük hedef</strong> = aylık hedef ÷ gerçek çalışma günü (o ay satış yapılan gün; satış günü yoksa takvim günü).</li>
          <li>Değişken gider satışı karşılamıyorsa veya sabit gider kaydı yoksa hedef önerilmez.</li>
          <li>Maliyet kaydı eksikse sonuç <strong>geçici</strong> gösterilir; kesin sonuç üretilmez. Tutarlar KDV hariç, gider tarihine göredir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => <select id={id} value={month} onChange={(e) => setMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthName(m)}{m === today.slice(0, 7) ? ' (devam ediyor)' : ''}</option>)}</select>}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <Segmented label="Kırılım" value={by} onChange={setBy} options={[{ value: 'business', label: 'Şirket' }, { value: 'branch', label: 'Şube' }]} />
      </form>
      {r.loading && !r.data ? <Loading /> : r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : r.data && t ? (
        <div className="stack">
          {t.status !== 'final' ? <Alert tone={t.status === 'provisional' ? 'warning' : 'info'} title={STATUS[t.status].label}>{t.reason}{t.missing.length ? ` Eksik: ${t.missing.slice(0, 4).join(', ')}.` : ''}</Alert> : null}
          {r.data.partial ? <Alert tone="info" title="Ay devam ediyor">Hesap ay başından bugüne kadar olan kayıtlarla yapıldı; sabit giderlerin bir kısmı henüz girilmemiş olabilir.</Alert> : null}
          <div className="dj-plan-grid">
            <div className="dj-plan-cell"><span className="dj-plan-label">Başa baş cirosu</span><span className="dj-plan-value">{t.breakEvenRevenue ? <Money value={t.breakEvenRevenue} /> : '—'}</span><span className="dj-plan-meta">{monthName(r.data.month)}</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Gerçekleşen net satış</span><span className="dj-plan-value"><Money value={t.netRevenue} /></span><span className="dj-plan-meta">{t.salesDays} satış günü</span></div>
            <div className="dj-plan-cell" data-status={t.marginOfSafety && Number(t.marginOfSafety) < 0 ? 'critical' : undefined}><span className="dj-plan-label">Başa başa göre fark</span><span className="dj-plan-value">{t.marginOfSafety ? <Money value={t.marginOfSafety} sign /> : '—'}</span><span className="dj-plan-meta">+ üstünde, − altında</span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Önerilen günlük satış hedefi</span><span className="dj-plan-value">{t.dailyTarget ? <Money value={t.dailyTarget} /> : '—'}</span><span className="dj-plan-meta">{t.dailyTarget ? <>{t.workingDays} {t.workingDaysBasis === 'sales_days' ? 'çalışma gününe' : 'takvim gününe'} göre · aylık <Money value={t.monthlyTarget} /></> : 'Hedef önerilemiyor'}</span></div>
          </div>
          <Card title={by === 'branch' ? 'Şubelere göre' : 'Şirketlere göre'}>
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>{by === 'branch' ? 'Şube' : 'Şirket'}</th><th className="num">Net satış</th><th className="num">Değişken gider</th><th className="num">Sabit gider</th><th className="num">Katkı oranı</th><th className="num">Başa baş cirosu</th><th className="num">Günlük hedef</th><th>Durum</th></tr></thead>
                <tbody>
                  {r.data.items.map((i) => (
                    <tr key={i.id}><td>{i.name}</td><td className="num"><Money value={i.netRevenue} /></td><td className="num"><Money value={i.variableCosts} /></td><td className="num"><Money value={i.fixedCosts} /></td><td className="num">{i.contributionRatioPct ? `%${Number(i.contributionRatioPct).toLocaleString('tr-TR')}` : '—'}</td><td className="num">{i.breakEvenRevenue ? <Money value={i.breakEvenRevenue} /> : '—'}</td><td className="num">{i.dailyTarget ? <Money value={i.dailyTarget} /> : '—'}</td><td><StatusBadge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</StatusBadge></td></tr>
                  ))}
                  <tr className="dj-row-total"><td>Toplam</td><td className="num"><Money value={t.netRevenue} /></td><td className="num"><Money value={t.variableCosts} /></td><td className="num"><Money value={t.fixedCosts} /></td><td className="num">{t.contributionRatioPct ? `%${Number(t.contributionRatioPct).toLocaleString('tr-TR')}` : '—'}</td><td className="num">{t.breakEvenRevenue ? <Money value={t.breakEvenRevenue} /> : '—'}</td><td className="num">{t.dailyTarget ? <Money value={t.dailyTarget} /> : '—'}</td><td><StatusBadge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</StatusBadge></td></tr>
                </tbody>
              </table>
            </div>
            {by === 'branch' ? <p className="muted dj-small">Şube kırılımında şubesiz merkez giderleri şubelere dağıtılmaz; toplam satırı tüm kapsamı içerir.</p> : null}
          </Card>
          {beh.data ? <Behavior data={beh.data} onSaved={() => { beh.reload(); r.reload(); }} /> : null}
        </div>
      ) : null}
    </>
  );
}

function Behavior({ data, onSaved }: { data: Behaviors; onSaved: () => void }) {
  const [draft, setDraft] = useState<Record<string, 'FIXED' | 'VARIABLE'>>({});
  const save = useSubmit(async () => {
    const items = Object.entries(draft).map(([category, behavior]) => ({ category, behavior }));
    if (!items.length) return;
    await api('/planlama/maliyet-davranisi', { method: 'PUT', json: { items } });
    setDraft({});
    onSaved();
  });
  return (
    <details className="dj-advanced">
      <summary>Gider kalemlerinin sabit/değişken ayarı</summary>
      <p className="muted dj-small">Tanımlanmamış kalemler sabit kabul edilir; satılan ürün maliyeti ve POS komisyonu değişkendir. Ayar finansal kayıtları değiştirmez.</p>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <thead><tr><th>Gider kalemi</th><th>Davranış</th></tr></thead>
          <tbody>
            {data.items.map((i) => (
              <tr key={i.category}>
                <td>{i.category}</td>
                <td>
                  {data.editable ? (
                    <select aria-label={`${i.category} davranışı`} value={draft[i.category] ?? i.behavior} onChange={(e) => setDraft({ ...draft, [i.category]: e.target.value as 'FIXED' | 'VARIABLE' })}>
                      <option value="FIXED">Sabit</option>
                      <option value="VARIABLE">Değişken</option>
                    </select>
                  ) : i.behavior === 'FIXED' ? 'Sabit' : 'Değişken'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {save.error ? <ErrorState error={save.error} /> : null}
      {data.editable ? <div className="dj-form-actions"><Button variant="primary" busy={save.busy} disabled={!Object.keys(draft).length} onClick={() => void save.run()}>Ayarları kaydet</Button></div> : null}
    </details>
  );
}
