'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Me, useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, KpiData, KpiTile, Loading, Money, PageHeader } from '@/components/ui';
import { Finding, FindingDialog, FindingItem } from './_parts';

interface Summary {
  today: string; yesterday: string; digestHour: number; summary: string[];
  metrics: {
    yesterday: { date: string; netRevenue: KpiData };
    monthToDate: { netRevenue: KpiData; managementResult: KpiData };
    position: { availableCash: KpiData; cash7: string | null; cash30: string | null };
  };
  todayPayments: { count: number; total: string; salaryIncluded: boolean };
  missingDocs: { count: number; amount: string };
  cashDiffs: { pending: number; amount: string };
  priceChanges: number;
  branchPerformance: { date: string; top: Perf[]; bottom: Perf[] };
  priorities: Finding[]; openFindings: number; lastAnalysisAt: string | null; method: string;
}
interface Perf { business: string; branch: string; netRevenue: string; result: string }

/** Dijitai AI › Günlük yönetici özeti: rakamlar hesap motorundan, öncelikler kurala dayalı denetçilerden */
export default function AiSummaryPage() {
  const { data, error, loading, reload } = useApi<Summary>('/ai/ozet');
  const me = useApi<Me>('/auth/ben');
  const [open, setOpen] = useState<string | null>(null);
  const [ran, setRan] = useState<string | null>(null);
  const run = useSubmit(async () => {
    const r = await api<{ results: { status: string; created: number }[] }>('/ai/analiz', { method: 'POST', json: {} });
    const created = r.results.reduce((a, x) => a + x.created, 0);
    const failed = r.results.filter((x) => x.status !== 'OK').length;
    setRan(`Analiz tamamlandı: ${created} yeni bulgu${failed ? `, ${failed} denetçi çalışamadı (Analiz geçmişine bakın)` : ''}.`);
    await reload();
  });
  const m = data?.metrics;
  return (
    <>
      <PageHeader
        title="Günlük yönetici özeti"
        description="Bugünün nakit durumu, ödemeleri ve önce ilgilenilmesi gereken konular. Rakamlar paneldeki hesaplamayla aynıdır."
        actions={<Button variant="primary" busy={run.busy} onClick={() => void run.run()}>Analizi şimdi çalıştır</Button>}
      />
      {run.error ? <Alert tone="critical" title="Analiz çalışmadı">{run.error.message}</Alert> : null}
      {ran ? <Alert tone="good" title={ran} /> : null}
      {loading && !data ? <Loading label="Özet hazırlanıyor…" /> : error ? <ErrorState error={error} onRetry={reload} /> : data && m ? (
        <div className="stack">
          <Card title="Kısaca">
            <div className="dj-brief-text">{data.summary.map((s, i) => <p key={i}>{s}</p>)}</div>
          </Card>
          <section aria-labelledby="ai-numbers" className="stack">
            <h2 id="ai-numbers" className="dj-section-title">Bugün</h2>
            <div className="dj-brief-kpis">
              <KpiTile label="Kullanılabilir nakit" kpi={m.position.availableCash} href="/hesaplar" />
              <div className="dj-kpi">
                <span className="dj-kpi-label">Bugün yapılacak ödemeler</span>
                <span className="dj-kpi-value"><Money value={data.todayPayments.total} /></span>
                <span className="dj-kpi-meta">{data.todayPayments.count} ödeme{data.todayPayments.salaryIncluded ? '' : ' · maaşlar hariç'}</span>
                <Link className="dj-kpi-link" href="/odenecekler">Ödeneceklere git →</Link>
              </div>
              <div className="dj-kpi">
                <span className="dj-kpi-label">7 / 30 gün sonra tahmini nakit</span>
                <span className="dj-kpi-value">{m.position.cash7 === null ? '—' : <Money value={m.position.cash7} />}</span>
                <span className="dj-kpi-meta">30 gün: {m.position.cash30 === null ? '—' : <Money value={m.position.cash30} />}</span>
                <Link className="dj-kpi-link" href="/nakit-tahmini">Nakit tahminine git →</Link>
              </div>
              <KpiTile label={`Dün net satış (${date(m.yesterday.date)})`} kpi={m.yesterday.netRevenue} previousLabel="Geçen ayın aynı günü" />
              <div className="dj-kpi">
                <span className="dj-kpi-label">Eksik belge (bu ay)</span>
                <span className="dj-kpi-value">{data.missingDocs.count}</span>
                <span className="dj-kpi-meta"><Money value={data.missingDocs.amount} /></span>
                <Link className="dj-kpi-link" href="/belgeler">Belgelere git →</Link>
              </div>
              <div className="dj-kpi">
                <span className="dj-kpi-label">Onay bekleyen kasa farkı</span>
                <span className="dj-kpi-value">{data.cashDiffs.pending}</span>
                <span className="dj-kpi-meta"><Money value={data.cashDiffs.amount} />{data.priceChanges ? ` · ${data.priceChanges} fiyat değişikliği` : ''}</span>
                <Link className="dj-kpi-link" href="/gun-sonu">Gün sonuna git →</Link>
              </div>
            </div>
          </section>

          <section aria-labelledby="ai-prio" className="stack">
            <div className="dj-interco-head">
              <h2 id="ai-prio" className="dj-section-title">Önce bunlara bakın</h2>
              {data.openFindings > data.priorities.length ? <Link href="/ai/bulgular">Tüm açık bulgular ({data.openFindings}) →</Link> : null}
            </div>
            {!data.lastAnalysisAt ? (
              <EmptyState title="Henüz analiz yapılmadı" reason={`Denetçiler her sabah ${data.digestHour}.00'de kendiliğinden çalışır. Şimdi görmek için analizi çalıştırın.`} action={<Button variant="primary" busy={run.busy} onClick={() => void run.run()}>Analizi şimdi çalıştır</Button>} />
            ) : !data.priorities.length ? (
              <EmptyState title="Açık bulgu yok" reason="Son analizde denetçilerin hiçbir kuralı tetiklenmedi veya tüm bulgular kapatıldı." />
            ) : (
              <ul className="dj-brief-list">{data.priorities.map((f) => <FindingItem key={f.id} f={f} onOpen={setOpen} />)}</ul>
            )}
          </section>

          {data.branchPerformance.top.length ? (
            <Card title={`Şube performansı (${date(data.branchPerformance.date)})`} subtitle="Dünün net satışına göre">
              <div className="dj-table-wrap"><table className="dj-table">
                <thead><tr><th scope="col">Şube</th><th scope="col" className="num">Net satış</th><th scope="col" className="num">Sonuç</th></tr></thead>
                <tbody>
                  {data.branchPerformance.top.map((p, i) => <tr key={`t${i}`}><td>{p.business} › {p.branch}</td><td className="num"><Money value={p.netRevenue} /></td><td className="num"><Money value={p.result} /></td></tr>)}
                  {data.branchPerformance.bottom.length ? <tr className="dj-row-section"><td colSpan={3} className="muted">En düşük</td></tr> : null}
                  {data.branchPerformance.bottom.map((p, i) => <tr key={`b${i}`}><td>{p.business} › {p.branch}</td><td className="num"><Money value={p.netRevenue} /></td><td className="num"><Money value={p.result} /></td></tr>)}
                </tbody>
              </table></div>
            </Card>
          ) : null}
          <p className="muted dj-dayend-note">{data.method} Son analiz: {data.lastAnalysisAt ? dateTime(data.lastAnalysisAt) : 'yok'}. Öneriler hiçbir işlemi kendiliğinden yapmaz.</p>
        </div>
      ) : null}
      <FindingDialog id={open} onClose={() => setOpen(null)} onChanged={reload} canAssignOthers={!!me.data && (me.data.user.role === 'CENTER_ADMIN' || me.data.user.permissions.includes('approve'))} me={me.data?.user.id ?? null} />
    </>
  );
}
