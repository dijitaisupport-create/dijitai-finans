'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, monthName } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';
import { PlanStatusCard } from '@/components/plan/status';

type View = 'day' | 'week' | 'month';
interface Period { key: string; from: string; to: string; opening: string; inflow: string; outflow: string; closing: string; firmClosing: string; lowestClosing: string; gapDays: number; byType: Record<string, string> }
interface Calendar {
  today: string; view: View; days: number; opening: string; firstGapDate: string | null; lowest: { date: string; closing: string } | null;
  periods: Period[]; types: { type: string; inflow: string; outflow: string; count: number }[];
  overdue: { count: number; inflow: string; outflow: string }; salaryIncluded: boolean; gaps: string[];
}

export const CAL_TYPE: Record<string, string> = {
  SALARY: 'Maaş', RENT_EXPENSE: 'Kira (ödenen)', SGK: 'SGK', TAX: 'Vergi', SUPPLIER: 'Tedarikçi', LOAN: 'Kredi', CREDIT_CARD: 'Kredi kartı', POS: 'POS geçişi',
  RENT_INCOME: 'Kira geliri', COLLECTION: 'Tahsilat', OTHER_EXPENSE: 'Diğer ödeme', PEOPLE_TAX: 'Personel, SGK ve vergi',
};
const VIEW_LABEL: Record<View, string> = { day: 'Gün', week: 'Hafta', month: 'Ay' };

export default function FinancialCalendarPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [view, setView] = useState<View>('day');
  const cal = useApi<Calendar>(`/planlama/takvim?view=${view}${businessId ? `&businessId=${businessId}` : ''}`);
  const label = (p: Period) => (view === 'day' ? date(p.from) : view === 'week' ? `${date(p.from)} – ${date(p.to)}` : monthName(p.key));
  return (
    <>
      <PageHeader title="Finansal takvim" description="Ödenecek ve tahsil edilecek tutarlar, her günün tahmini kapanış bakiyesi ve nakit açığı olabilecek günler." />
      <ProcedureNote>
        <ul>
          <li><strong>Kesin:</strong> kaydı girilmiş vadeli alacak ve borçlar, kredi taksitleri. <strong>Tahmini:</strong> kaydı olmayan beklenenler (kira geliri, masraf kartı, maaş, POS geçişi).</li>
          <li>Kapanış = önceki kapanış + giriş − çıkış. Kapanış eksiye düşen gün <strong>nakit açığı</strong> olarak işaretlenir.</li>
          <li>Vadesi geçmiş kalemler ne zaman ödeneceği belli olmadığı için takvime girmez; ayrıca gösterilir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <Segmented label="Görünüm" value={view} onChange={setView} options={(['day', 'week', 'month'] as View[]).map((v) => ({ value: v, label: VIEW_LABEL[v] }))} />
      </form>
      <div className="stack">
        <PlanStatusCard businessId={businessId || undefined} />
        {cal.loading && !cal.data ? <Loading /> : cal.error ? <ErrorState error={cal.error} onRetry={cal.reload} /> : cal.data ? (
          <>
            {cal.data.firstGapDate
              ? <Alert tone="critical" title={`Nakit açığı riski: ${date(cal.data.firstGapDate)}`}>Bu tarihte tahmini kapanış eksiye düşüyor. En düşük nokta {cal.data.lowest ? <><Money value={cal.data.lowest.closing} /> ({date(cal.data.lowest.date)})</> : '—'}. Tahsilatları öne almayı veya ödemeleri planlamayı değerlendirin.</Alert>
              : <Alert tone="good" title="Görünür dönemde nakit açığı beklenmiyor">En düşük tahmini kapanış {cal.data.lowest ? <><Money value={cal.data.lowest.closing} /> ({date(cal.data.lowest.date)})</> : '—'}.</Alert>}
            {cal.data.gaps.map((g) => <Alert key={g} tone="warning" title="Takvime katılmayan">{g}</Alert>)}
            <Card title={`${VIEW_LABEL[view]} görünümü`} actions={<span className="muted dj-small">Başlangıç: <Money value={cal.data.opening} /></span>}>
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>{VIEW_LABEL[view]}</th><th className="num">Giriş</th><th className="num">Çıkış</th><th className="num">Tahmini kapanış</th><th className="num">Yalnız kesinlerle</th><th>Durum</th></tr></thead>
                  <tbody>
                    {cal.data.periods.map((p) => (
                      <tr key={p.key} className={p.gapDays ? 'dj-cal-gap' : undefined}>
                        <td>{label(p)}{Object.keys(p.byType).length ? <div className="muted dj-small">{Object.entries(p.byType).map(([t, v]) => `${CAL_TYPE[t] ?? t} ${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 0 })}`).join(' · ')}</div> : null}</td>
                        <td className="num"><Money value={p.inflow} /></td>
                        <td className="num"><Money value={p.outflow} /></td>
                        <td className="num"><strong><Money value={p.closing} /></strong></td>
                        <td className="num"><Money value={p.firmClosing} /></td>
                        <td>{p.gapDays ? <StatusBadge tone="critical">{view === 'day' ? 'Nakit açığı' : `${p.gapDays} gün açık`}</StatusBadge> : <StatusBadge tone="good">Yeterli</StatusBadge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <div className="grid-2">
              <Card title="Türe göre" subtitle={`Önümüzdeki ${cal.data.days} gün`}>
                {cal.data.types.length === 0 ? <EmptyState title="Beklenen hareket yok" reason="Vadeli kayıt, kira, masraf kartı, kredi veya maaş bulunmuyor." /> : (
                  <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Tür</th><th className="num">Giriş</th><th className="num">Çıkış</th></tr></thead>
                    <tbody>{cal.data.types.map((t) => <tr key={t.type}><td>{CAL_TYPE[t.type] ?? t.type}</td><td className="num"><Money value={t.inflow} /></td><td className="num"><Money value={t.outflow} /></td></tr>)}</tbody></table></div>
                )}
                {cal.data.salaryIncluded ? null : <p className="muted dj-small">Maaşlar bordro izni gerektirdiği için dahil değil.</p>}
              </Card>
              <Card title="Vadesi geçmiş" subtitle="Takvime katılmaz">
                <dl className="dj-dl">
                  <dt>Tahsil edilmemiş</dt><dd><Money value={cal.data.overdue.inflow} /></dd>
                  <dt>Ödenmemiş</dt><dd><Money value={cal.data.overdue.outflow} /></dd>
                  <dt>Kalem</dt><dd>{cal.data.overdue.count.toLocaleString('tr-TR')}</dd>
                </dl>
              </Card>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
