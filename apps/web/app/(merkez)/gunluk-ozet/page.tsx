'use client';
import Link from 'next/link';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Card, EmptyState, ErrorState, KpiData, KpiTile, Loading, Money, PageHeader, StatusBadge, Tone } from '@/components/ui';

interface Item { key: string; severity: 'critical' | 'warning' | 'info'; area: string; title: string; reason: string; action: string; amount: string | null; count: number | null; href: string; source: string }
interface Brief {
  today: string; yesterday: string; summary: string[]; generatedAt: string; method: string; items: Item[];
  metrics: {
    yesterday: { date: string; netRevenue: KpiData; costsAndExpenses: KpiData; managementResult: KpiData };
    monthToDate: { from: string; to: string; previousFrom: string; previousTo: string; netRevenue: KpiData; costsAndExpenses: KpiData; managementResult: KpiData };
    position: { availableCash: KpiData; posPending: KpiData; receivablesOverdue: string; payablesOverdue: string; cash7: string | null; cash30: string | null };
  };
}

const SEV: Record<Item['severity'], { tone: Tone; label: string }> = {
  critical: { tone: 'critical', label: 'Acil' },
  warning: { tone: 'warning', label: 'Dikkat' },
  info: { tone: 'info', label: 'Bilgi' },
};
const longDate = (d: string) => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

export default function DailyBriefPage() {
  const { data, error, loading, reload } = useApi<Brief>('/gunluk-ozet');
  const m = data?.metrics;
  const src = (metric: string, from: string, to: string) => `/kaynak?metric=${metric}&from=${from}&to=${to}`;
  return (
    <>
      <PageHeader title="Günlük özet" description={data ? `${longDate(data.today)}. Dünün ve ayın rakamları ile bugün ilgilenilmesi gereken konular.` : 'Dünün ve ayın rakamları ile bugün ilgilenilmesi gereken konular.'} />
      {loading && !data ? <Loading label="Özet hazırlanıyor…" /> : error ? <ErrorState error={error} onRetry={reload} /> : data && m ? (
        <div className="stack">
          <Card title="Kısaca">
            <div className="dj-brief-text">{data.summary.map((s, i) => <p key={i}>{s}</p>)}</div>
          </Card>

          <section aria-labelledby="brief-numbers" className="stack">
            <h2 id="brief-numbers" className="dj-section-title">Rakamlar</h2>
            <div className="dj-brief-kpis">
              <KpiTile label={`Dün net satış (${date(m.yesterday.date)})`} kpi={m.yesterday.netRevenue} previousLabel="Geçen ayın aynı günü" href={src('netRevenue', m.yesterday.date, m.yesterday.date)} />
              <KpiTile label="Ay başından net satış" kpi={m.monthToDate.netRevenue} previousLabel="Geçen ayın aynı dönemi" href={src('netRevenue', m.monthToDate.from, m.monthToDate.to)} />
              <KpiTile label="Ay başından yönetimsel sonuç" kpi={m.monthToDate.managementResult} previousLabel="Geçen ayın aynı dönemi" />
              <KpiTile label="Kullanılabilir nakit" kpi={m.position.availableCash} href={src('availableCash', m.monthToDate.from, m.monthToDate.to)} />
              <KpiTile label="Bankaya geçmemiş POS" kpi={m.position.posPending} upIsGood={false} href={src('posPending', m.monthToDate.from, m.monthToDate.to)} />
              <div className="dj-kpi">
                <span className="dj-kpi-label">Vadesi geçmiş alacak / borç</span>
                <span className="dj-kpi-value"><Money value={m.position.receivablesOverdue} /></span>
                <span className="dj-kpi-meta">Borç: <Money value={m.position.payablesOverdue} /></span>
                <Link className="dj-kpi-link" href="/borc-alacak">Borç ve alacağa git →</Link>
              </div>
              <div className="dj-kpi">
                <span className="dj-kpi-label">30 gün sonra tahmini nakit</span>
                <span className="dj-kpi-value">{m.position.cash30 === null ? '—' : <Money value={m.position.cash30} />}</span>
                <span className="dj-kpi-meta">7 gün: {m.position.cash7 === null ? '—' : <Money value={m.position.cash7} />} · kesin + tahmini</span>
                <Link className="dj-kpi-link" href="/nakit-tahmini">Nakit tahminine git →</Link>
              </div>
            </div>
          </section>

          <section aria-labelledby="brief-items" className="stack">
            <h2 id="brief-items" className="dj-section-title">Bugün ilgilenilecekler</h2>
            {!data.items.length ? (
              <EmptyState title="Bugün dikkat gerektiren konu yok" reason="Kontrol listeleri, gün sonu, nakit tahmini ve borç/alacak kurallarının hiçbiri tetiklenmedi." />
            ) : (
              <ul className="dj-brief-list">
                {data.items.map((i) => (
                  <li key={i.key} data-severity={i.severity}>
                    <div className="dj-interco-head">
                      <span className="row" style={{ gap: 8 }}><StatusBadge tone={SEV[i.severity].tone}>{SEV[i.severity].label}</StatusBadge><span className="muted">{i.area}</span></span>
                      {i.amount ? <strong><Money value={i.amount} /></strong> : null}
                    </div>
                    <h3 className="dj-brief-title">{i.title}</h3>
                    <p className="dj-dayend-note"><span className="muted">Neden: </span>{i.reason}</p>
                    <p className="dj-dayend-note"><span className="muted">Önerilen adım: </span>{i.action}</p>
                    <div className="dj-interco-head">
                      <span className="muted dj-dayend-note">Kaynak: {i.source}</span>
                      <Link className="dj-btn" data-size="sm" href={i.href}>Ekrana git</Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <p className="muted dj-dayend-note">Bu özet kurallara dayalıdır; rakamlar paneldeki hesaplamayla aynıdır. Öneriler hiçbir işlemi kendiliğinden yapmaz. Hazırlanma: {new Date(data.generatedAt).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}.</p>
        </div>
      ) : null}
    </>
  );
}
