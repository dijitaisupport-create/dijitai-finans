'use client';
import { InstallHint } from '@/components/install-hint';
import Link from 'next/link';
import { Brandmark } from '@/components/brand';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, type Me } from '@/lib/hooks';
import { OwnerPlanSection } from '@/components/plan/owner-plan';
import { date } from '@/lib/format';
import { Alert, Card, Dialog, EmptyState, ErrorState, Field, KpiTile, Loading, Money, Segmented } from '@/components/ui';
import { PasskeyManager } from '@/components/quick-login';
import { HBarList } from '@/components/ui/charts';

type K = { value: string | null; previous: string | null; percent: string | null; status: string; measure: string; note: string | null };
interface Ozet {
  period: { kind: string; current: { from: string; to: string }; previous: { from: string; to: string }; label: string };
  headline: Record<'netRevenue' | 'costsAndExpenses' | 'managementResult' | 'availableCash', K>;
  balances: Record<'receivables' | 'payables' | 'posPending', K>;
  cash?: { informal: null | { accounts: number; balance: string; inflow: string; outflow: string }; ownerNet: { value: string; previous: string } };
  missingSources: string[];
  activities: { activityId: string | null; name: string; netRevenue: string }[];
  businesses: { businessId: string; name: string; netRevenue: string; result: string }[];
  branches: { branchId: string; businessId: string; name: string; netRevenue: string; result: string }[];
  unbranched: { businessId: string; allocation: string | null; netRevenue: string; result: string }[];
  options: { businesses: { id: string; name: string }[]; branches: { id: string; name: string; businessId: string | null }[]; activities: { id: string; name: string }[] };
}
const toKpi = (k: K) => ({ current: k.value, previous: k.previous, percent: k.percent, status: k.status, measure: k.measure, note: k.note });
const prevMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };

/**
 * Patron Özeti: yalnız izinli toplu istatistikler. Satır detayı, isim, açıklama,
 * dışa aktarım ve düzenleme yoktur. Tıklamalar yalnız toplu görünümü değiştirir.
 */
export default function OwnerSummary() {
  const me = useApi<Me>('/auth/ben');
  const [mode, setMode] = useState<'mtd' | 'full_month'>('mtd');
  const [keys, setKeys] = useState(false);
  const [month, setMonth] = useState(prevMonth());
  const [businessId, setBiz] = useState('');
  const [branchId, setBranch] = useState('');
  const [activityId, setAct] = useState('');
  const path = useMemo(() => {
    const p = new URLSearchParams({ compare: mode });
    if (mode === 'full_month') p.set('month', month);
    if (businessId) p.set('businessId', businessId);
    if (branchId) p.set('branchId', branchId);
    if (activityId) p.set('activityId', activityId);
    return `/ozet?${p}`;
  }, [mode, month, businessId, branchId, activityId]);
  const { data, error, loading, reload } = useApi<Ozet>(me.data ? path : null);
  const logout = async () => { await api('/auth/cikis', { method: 'POST' }); window.location.replace('/giris'); };
  const prev = data ? `${date(data.period.previous.from)}–${date(data.period.previous.to)}` : '';
  return (
    <>
      <header className="apptop">
        <span className="row" style={{ alignItems: 'center', gap: 10 }}>
          <Brandmark width={96} />
          <span className="apptop-sub">Patron Özeti</span>
        </span>
        <div className="row" style={{ alignItems: 'center' }}>
          {me.data?.user.role === 'CENTER_ADMIN' ? <Link className="dj-btn" data-size="sm" href="/panel">Panele dön</Link> : null}
          <span style={{ fontSize: 'var(--dj-text-sm)' }}>{me.data?.user.name}</span>
          <button className="dj-btn" data-size="sm" onClick={() => setKeys(true)}>Geçiş anahtarı</button>
          <button className="dj-btn" data-size="sm" onClick={logout}>Çıkış yap</button>
        </div>
      </header>
      <Dialog open={keys} onClose={() => setKeys(false)} title="Parolasız giriş">
        {keys ? <PasskeyManager /> : null}
      </Dialog>
      <main className="main" style={{ margin: '0 auto' }}>
        <h1 style={{ fontSize: 'var(--dj-text-2xl)', marginBottom: 'var(--dj-space-2)' }}>Grup özeti</h1>
        <p className="muted" style={{ marginTop: 0 }}>Yönetimsel toplamlar. Yasal konsolidasyon değildir.</p>
        <div style={{ marginBottom: 'var(--dj-space-4)' }}><InstallHint who="Özet" /></div>
        <form className="dj-filters" onSubmit={(e) => e.preventDefault()} aria-label="Özet filtreleri">
          <div className="dj-field" style={{ maxWidth: 'none', flex: '0 0 auto' }}>
            <span style={{ fontSize: 'var(--dj-text-sm)', color: 'var(--dj-text-secondary)', fontWeight: 500 }}>Dönem</span>
            <Segmented label="Dönem türü" value={mode} onChange={setMode} options={[{ value: 'mtd', label: 'Bu ay' }, { value: 'full_month', label: 'Tam ay' }]} />
          </div>
          {mode === 'full_month' ? <Field label="Ay">{(id) => <input id={id} type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}</Field> : null}
          {data ? (
            <>
              <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => { setBiz(e.target.value); setBranch(''); }}><option value="">Tüm işletmeler</option>{data.options.businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
              <Field label="Şube">{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)} disabled={!businessId}><option value="">{businessId ? 'Tüm şubeler' : 'Önce işletme seçin'}</option>{data.options.branches.filter((b) => b.businessId === businessId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
              <Field label="Faaliyet">{(id) => <select id={id} value={activityId} onChange={(e) => setAct(e.target.value)}><option value="">Tüm faaliyetler</option>{data.options.activities.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>
            </>
          ) : null}
        </form>
        <ErrorState error={error ?? me.error} onRetry={reload} />
        {(loading && !data) || me.loading ? <Loading /> : null}
        {data ? (
          <div className="stack" aria-busy={loading}>
            <p style={{ margin: 0 }}><strong>{date(data.period.current.from)} – {date(data.period.current.to)}</strong> <span className="muted">· karşılaştırma: {prev} ({data.period.label})</span></p>
            {data.headline.netRevenue.status === 'missing' && data.headline.availableCash.status === 'missing' ? <EmptyState title="Bu kapsamda henüz veri yok" reason="Merkez ekibi kayıtları girdikçe özet burada oluşur. Eksik veri sıfır olarak gösterilmez." /> : null}
            {data.missingSources.length ? <Alert tone="warning" title="Bazı kaynaklar eksik: sonuç geçici">Eksik: {data.missingSources.join(', ')}</Alert> : null}
            <section className="grid-kpi" aria-label="Ana göstergeler">
              <KpiTile size="lg" label="Dönem geliri" kpi={toKpi(data.headline.netRevenue)} />
              <KpiTile size="lg" label="Gider ve maliyet" kpi={toKpi(data.headline.costsAndExpenses)} upIsGood={false} />
              <KpiTile size="lg" label="Yönetimsel sonuç" kpi={toKpi(data.headline.managementResult)} />
              <KpiTile size="lg" label="Dönem sonu kullanılabilir nakit" kpi={toKpi(data.headline.availableCash)} />
            </section>
            {mode === 'mtd' && !branchId && !activityId ? <OwnerPlanSection businessId={businessId} /> : null}
            <div className="grid-2">
              <Card title="Faaliyet dağılımı" subtitle="Net gelir. Bir faaliyete dokunarak özeti o faaliyete daraltabilirsiniz.">
                {data.activities.length ? <HBarList items={data.activities.map((a) => ({ id: a.activityId, label: a.name, value: Number(a.netRevenue) }))} selected={activityId || null} onSelect={(id) => setAct(id ?? '')} /> : <EmptyState title="Bu dönemde gelir yok" reason="Seçili kapsamda gelir oluşmadı." />}
              </Card>
              <Card title="Borç, alacak ve bekleyen POS" subtitle="Dönem sonu anlık bakiyeler">
                <div className="grid-kpi">
                  <KpiTile label="Toplam alacak" kpi={toKpi(data.balances.receivables)} />
                  <KpiTile label="Toplam borç" kpi={toKpi(data.balances.payables)} upIsGood={false} />
                  <KpiTile label="Bankaya geçmemiş POS" kpi={toKpi(data.balances.posPending)} />
                </div>
              </Card>
            </div>
            {data.cash && (data.cash.informal || Number(data.cash.ownerNet.value) !== 0 || Number(data.cash.ownerNet.previous) !== 0) ? (
              <Card title="Kasa: belgesiz kasalar ve elden nakit" subtitle="Toplam değerler. Belgesiz kasa bakiyesi dönem sonu kullanılabilir nakdin içindedir.">
                <div className="grid-kpi">
                  {data.cash.informal ? (
                    <>
                      <KpiTile label={`Belgesiz kasalarda (${data.cash.informal.accounts} kasa)`} kpi={{ current: data.cash.informal.balance, percent: null, status: 'final', measure: 'point_balance' }} />
                      <KpiTile label="Belgesiz kasalara giren" kpi={{ current: data.cash.informal.inflow, percent: null, status: 'final', measure: 'period_total' }} />
                      <KpiTile label="Belgesiz kasalardan çıkan" kpi={{ current: data.cash.informal.outflow, percent: null, status: 'final', measure: 'period_total' }} upIsGood={false} />
                    </>
                  ) : null}
                  <KpiTile label="Elden nakit çıkışı (net)" kpi={{ current: data.cash.ownerNet.value, previous: data.cash.ownerNet.previous, percent: Number(data.cash.ownerNet.previous) === 0 ? null : String(((Number(data.cash.ownerNet.value) - Number(data.cash.ownerNet.previous)) / Math.abs(Number(data.cash.ownerNet.previous))) * 100), status: 'final', measure: 'period_total' }} />
                </div>
              </Card>
            ) : null}
            <Card title="İşletme ve şube performansı" subtitle="İşletmeye dokunarak özeti daraltın.">
              {data.businesses.length ? (
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th>İşletme / şube</th><th className="num">Net gelir</th><th className="num">Yönetimsel sonuç</th></tr></thead>
                    <tbody>
                      {data.businesses.map((b) => (
                        <FragmentRows key={b.businessId}>
                          <tr className="dj-row-total" data-clickable="true" onClick={() => { setBiz(b.businessId); setBranch(''); }}>
                            <td>{b.name}</td><td className="num"><Money value={b.netRevenue} /></td><td className="num"><Money value={b.result} /></td>
                          </tr>
                          {data.branches.filter((r) => r.businessId === b.businessId).map((r) => (
                            <tr key={r.branchId} className="dj-row-sub" data-clickable="true" onClick={() => { setBiz(b.businessId); setBranch(r.branchId); }}>
                              <td>{r.name}</td><td className="num"><Money value={r.netRevenue} /></td><td className="num"><Money value={r.result} /></td>
                            </tr>
                          ))}
                          {data.unbranched.filter((r) => r.businessId === b.businessId).map((r) => (
                            <tr key={`${r.allocation}`} className="dj-row-sub">
                              <td>{r.allocation === 'UNALLOCATED' ? 'Dağıtılmamış' : 'Merkez (şubesiz)'}</td><td className="num"><Money value={r.netRevenue} /></td><td className="num"><Money value={r.result} /></td>
                            </tr>
                          ))}
                        </FragmentRows>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState title="Bu dönemde hareket yok" reason="Seçili kapsamda işletme sonucu oluşmadı." />}
            </Card>
          </div>
        ) : null}
      </main>
    </>
  );
}
function FragmentRows({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
