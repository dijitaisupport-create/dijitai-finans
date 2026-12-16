'use client';
import Link from 'next/link';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Card, ErrorState, Loading, Money, StatusBadge } from '@/components/ui';

export interface PlanStatus {
  today: string; month: string; periodEnd: string;
  realized: { operatingIn: string; operatingOut: string; financingIn: string; financingOut: string; note: string };
  currentCash: string;
  expected: { firm: { inflow: string; outflow: string }; estimated: { inflow: string; outflow: string } };
  overdue: { count: number; inflow: string; outflow: string };
  periodEndCash: { firmOnly: string; withEstimates: string };
  salaryIncluded: boolean; gaps: string[];
}

/**
 * Gerçekleşen ve beklenen finans (Grup Finans Paneli): ay başından bugüne gelen/harcanan, ay sonuna kadar gelmesi ve
 * ödenmesi beklenen (kesin ve tahmini ayrı), mevcut ve tahmini dönem sonu nakit. Özet önce; ayrıntı tabloda.
 */
export function PlanStatusCard({ businessId }: { businessId?: string }) {
  const { data, error, loading, reload } = useApi<PlanStatus>(`/planlama/durum${businessId ? `?businessId=${businessId}` : ''}`);
  if (loading && !data) return <Card title="Gerçekleşen ve beklenen"><Loading /></Card>;
  if (error) return <Card title="Gerçekleşen ve beklenen"><ErrorState error={error} onRetry={reload} /></Card>;
  if (!data) return null;
  const neg = Number(data.periodEndCash.withEstimates) < 0;
  const inSum = (Number(data.expected.firm.inflow) + Number(data.expected.estimated.inflow)).toFixed(2);
  const outSum = (Number(data.expected.firm.outflow) + Number(data.expected.estimated.outflow)).toFixed(2);
  return (
    <Card title="Gerçekleşen ve beklenen" subtitle={`Ay başından bugüne gerçekleşen, ${date(data.periodEnd)} tarihine kadar beklenen. Açılış ve hesaplar arası transfer hariç.`} actions={<Link href="/finansal-takvim">Finansal takvim →</Link>}>
      <div className="dj-plan-grid" aria-label="Gerçekleşen ve beklenen özet">
        <div className="dj-plan-cell"><span className="dj-plan-label">Şimdiye kadar gelen</span><span className="dj-plan-value"><Money value={data.realized.operatingIn} /></span><span className="dj-plan-meta">Ay başından bugüne, faaliyetten</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Gelmesi beklenen</span><span className="dj-plan-value"><Money value={inSum} /></span><span className="dj-plan-meta">Kesin <Money value={data.expected.firm.inflow} /> · tahmini <Money value={data.expected.estimated.inflow} /></span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Şimdiye kadar harcanan</span><span className="dj-plan-value"><Money value={data.realized.operatingOut} /></span><span className="dj-plan-meta">Ay başından bugüne, faaliyetten</span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Ödenmesi gereken</span><span className="dj-plan-value"><Money value={outSum} /></span><span className="dj-plan-meta">Kesin <Money value={data.expected.firm.outflow} /> · tahmini <Money value={data.expected.estimated.outflow} /></span></div>
        <div className="dj-plan-cell"><span className="dj-plan-label">Mevcut nakit</span><span className="dj-plan-value"><Money value={data.currentCash} /></span><span className="dj-plan-meta">Banka + kasa, anlık bakiye</span></div>
        <div className="dj-plan-cell" data-status={neg ? 'critical' : undefined}><span className="dj-plan-label">Tahmini ay sonu nakit</span><span className="dj-plan-value"><Money value={data.periodEndCash.withEstimates} /></span><span className="dj-plan-meta">Yalnız kesinlerle <Money value={data.periodEndCash.firmOnly} /></span>{neg ? <StatusBadge tone="critical">Nakit açığı bekleniyor</StatusBadge> : null}</div>
      </div>
      <details className="dj-advanced">
        <summary>Ayrıntı: kredi ve ortak hareketleri, vadesi geçmişler</summary>
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead><tr><th></th><th className="num">Giriş</th><th className="num">Çıkış</th></tr></thead>
            <tbody>
              <tr><td>Gerçekleşen · faaliyet</td><td className="num"><Money value={data.realized.operatingIn} /></td><td className="num"><Money value={data.realized.operatingOut} /></td></tr>
              <tr><td>Gerçekleşen · kredi, ortak ve avans</td><td className="num"><Money value={data.realized.financingIn} /></td><td className="num"><Money value={data.realized.financingOut} /></td></tr>
              <tr><td>Kesin gelecek (kayıtlı vade)</td><td className="num"><Money value={data.expected.firm.inflow} /></td><td className="num"><Money value={data.expected.firm.outflow} /></td></tr>
              <tr><td>Tahmini (kaydı olmayan beklenen)</td><td className="num"><Money value={data.expected.estimated.inflow} /></td><td className="num"><Money value={data.expected.estimated.outflow} /></td></tr>
              <tr><td>Vadesi geçmiş ({data.overdue.count.toLocaleString('tr-TR')} kalem, tahmine katılmaz)</td><td className="num"><Money value={data.overdue.inflow} /></td><td className="num"><Money value={data.overdue.outflow} /></td></tr>
            </tbody>
          </table>
        </div>
        <p className="muted dj-small">{data.realized.note}</p>
      </details>
      {data.gaps.map((g) => <Alert key={g} tone="warning" title="Tahmine katılmayan">{g}</Alert>)}
    </Card>
  );
}
