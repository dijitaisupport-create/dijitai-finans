'use client';
import { useApi } from '@/lib/hooks';
import { CAL_TYPE, date, monthName, pct } from '@/lib/format';
import { Alert, Card, ErrorState, Loading, Money, StatusBadge } from '@/components/ui';

interface OwnerPlan {
  today: string; month: string;
  realized: { inflow: string; outflow: string; financingIn: string; financingOut: string };
  expected: { firm: { inflow: string; outflow: string }; estimated: { inflow: string; outflow: string } };
  overdue: { inflow: string; outflow: string };
  currentCash: string;
  periodEndCash: { firmOnly: string; withEstimates: string };
  cashRisk: { firstGapDate: string | null; lowest: { date: string; closing: string } | null; level: 'low' | 'medium' | 'high' };
  calendar: { weeks: { from: string; to: string; inflow: string; outflow: string; closing: string; gapDays: number }[]; types: { type: string; inflow: string; outflow: string }[] };
  targets: {
    budget: { revenueBudget: string | null; revenueActual: string; revenueExpectedMonthEnd: string | null; expenseBudget: string | null; expenseActual: string; expenseExpectedMonthEnd: string | null } | null;
    breakEven: { basedOn: string; status: 'final' | 'provisional'; dailyTarget: string | null; targetToDate: string | null; actualToDate: string; achievedPct: string | null } | null;
  };
  branches: { branchId: string | null; businessId: string; name: string; netRevenue: string; previous: string | null; percent: string | null; comparable: boolean; result: string }[];
  notes: string[];
}

const RISK = { low: { tone: 'good', label: 'Düşük' }, medium: { tone: 'warning', label: 'Orta' }, high: { tone: 'critical', label: 'Yüksek' } } as const;
const add = (a: string, b: string) => (Number(a) + Number(b)).toFixed(2);
const ratio = (a: string | null, b: string | null) => (a !== null && b !== null && Number(b) > 0 ? `%${Math.round((Number(a) / Number(b)) * 100).toLocaleString('tr-TR')}` : null);

/**
 * Patron Özeti planlama bölümü: yalnız toplamlar (/ozet/plan). Önce dört özet; takvim, hedef ve şube ayrıntısı
 * "Planlama ayrıntıları" altında açılır.
 */
export function OwnerPlanSection({ businessId }: { businessId: string }) {
  const { data: d, error, loading, reload } = useApi<OwnerPlan>(`/ozet/plan${businessId ? `?businessId=${businessId}` : ''}`);
  if (loading && !d) return <Card title="Bu ay ve önümüzdeki günler"><Loading /></Card>;
  if (error) return <Card title="Bu ay ve önümüzdeki günler"><ErrorState error={error} onRetry={reload} /></Card>;
  if (!d) return null;
  const expIn = add(d.expected.firm.inflow, d.expected.estimated.inflow);
  const expOut = add(d.expected.firm.outflow, d.expected.estimated.outflow);
  const be = d.targets.breakEven;
  const bud = d.targets.budget;
  return (
    <Card title="Bu ay ve önümüzdeki günler" subtitle={`${monthName(d.month)} · gerçekleşen ay başından bugüne, beklenen ay sonuna kadar. Kesin ve tahmini ayrı tutulur.`}>
      <div className="stack">
        {d.cashRisk.level !== 'low' ? (
          <Alert tone={d.cashRisk.level === 'high' ? 'critical' : 'warning'} title={`Nakit riski: ${RISK[d.cashRisk.level].label}`}>
            {d.cashRisk.firstGapDate ? `Beklenen ödemelerle ${date(d.cashRisk.firstGapDate)} tarihinde nakit açığı oluşabilir.` : 'Tahmini ay sonu nakit eksiye düşüyor.'}
            {d.cashRisk.lowest ? <> En düşük beklenen bakiye {date(d.cashRisk.lowest.date)}: <Money value={d.cashRisk.lowest.closing} />.</> : null}
          </Alert>
        ) : null}
        <div className="dj-plan-grid">
          <div className="dj-plan-cell"><span className="dj-plan-label">Şimdiye kadar gelen</span><span className="dj-plan-value"><Money value={d.realized.inflow} /></span><span className="dj-plan-meta">Şimdiye kadar harcanan <Money value={d.realized.outflow} /></span></div>
          <div className="dj-plan-cell"><span className="dj-plan-label">Gelmesi beklenen</span><span className="dj-plan-value"><Money value={expIn} /></span><span className="dj-plan-meta">Kesin <Money value={d.expected.firm.inflow} /> · tahmini <Money value={d.expected.estimated.inflow} /></span></div>
          <div className="dj-plan-cell"><span className="dj-plan-label">Ödenmesi gereken</span><span className="dj-plan-value"><Money value={expOut} /></span><span className="dj-plan-meta">Kesin <Money value={d.expected.firm.outflow} /> · tahmini <Money value={d.expected.estimated.outflow} /></span></div>
          <div className="dj-plan-cell" data-status={Number(d.periodEndCash.withEstimates) < 0 ? 'critical' : undefined}><span className="dj-plan-label">Tahmini ay sonu nakit</span><span className="dj-plan-value"><Money value={d.periodEndCash.withEstimates} /></span><span className="dj-plan-meta">Mevcut nakit <Money value={d.currentCash} /> · yalnız kesinlerle <Money value={d.periodEndCash.firmOnly} /></span></div>
        </div>
        {Number(d.overdue.inflow) > 0 || Number(d.overdue.outflow) > 0 ? <p className="dj-small" style={{ margin: 0 }}><StatusBadge tone="warning">Vadesi geçmiş</StatusBadge> Tahsil edilmemiş <Money value={d.overdue.inflow} /> · ödenmemiş <Money value={d.overdue.outflow} /></p> : null}
        <details className="dj-advanced">
          <summary>Planlama ayrıntıları: takvim, hedefler ve şubeler</summary>
          <div className="stack" style={{ marginTop: 'var(--dj-space-3)' }}>
            <div className="grid-2">
              <div>
                <h3 className="dj-small" style={{ margin: '0 0 var(--dj-space-2)' }}>Hedef gerçekleşme</h3>
                <dl className="dj-dl">
                  <dt>Satış bütçesi</dt><dd>{bud && bud.revenueBudget !== null ? <><Money value={bud.revenueActual} /> / <Money value={bud.revenueBudget} /> {ratio(bud.revenueActual, bud.revenueBudget)}{bud.revenueExpectedMonthEnd ? <div className="muted dj-small">Ay sonu beklenen <Money value={bud.revenueExpectedMonthEnd} /></div> : null}</> : <span className="muted">Bütçe girilmedi</span>}</dd>
                  <dt>Gider bütçesi</dt><dd>{bud && bud.expenseBudget !== null ? <><Money value={bud.expenseActual} /> / <Money value={bud.expenseBudget} /> {ratio(bud.expenseActual, bud.expenseBudget)}{bud.expenseExpectedMonthEnd ? <div className="muted dj-small">Ay sonu beklenen <Money value={bud.expenseExpectedMonthEnd} /></div> : null}</> : <span className="muted">Bütçe girilmedi</span>}</dd>
                  <dt>Başa baş hedefi</dt><dd>{be && be.targetToDate ? <><Money value={be.actualToDate} /> / <Money value={be.targetToDate} /> {be.achievedPct ? `%${Number(be.achievedPct).toLocaleString('tr-TR')}` : ''}<div className="muted dj-small">{monthName(be.basedOn)} giderlerine göre{be.status === 'provisional' ? ', geçici (maliyet eksik)' : ''}</div></> : <span className="muted">Hesaplanamadı</span>}</dd>
                </dl>
              </div>
              <div>
                <h3 className="dj-small" style={{ margin: '0 0 var(--dj-space-2)' }}>Önümüzdeki 30 gün (türe göre)</h3>
                {d.calendar.types.length ? (
                  <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Tür</th><th className="num">Giriş</th><th className="num">Çıkış</th></tr></thead><tbody>
                    {d.calendar.types.map((t) => <tr key={t.type}><td>{CAL_TYPE[t.type] ?? t.type}</td><td className="num">{Number(t.inflow) ? <Money value={t.inflow} /> : '—'}</td><td className="num">{Number(t.outflow) ? <Money value={t.outflow} /> : '—'}</td></tr>)}
                  </tbody></table></div>
                ) : <p className="muted">Önümüzdeki 30 günde beklenen hareket yok.</p>}
              </div>
            </div>
            {d.calendar.weeks.length ? (
              <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Hafta</th><th className="num">Giriş</th><th className="num">Çıkış</th><th className="num">Tahmini kapanış</th><th>Durum</th></tr></thead><tbody>
                {d.calendar.weeks.map((w) => <tr key={w.from}><td style={{ whiteSpace: 'nowrap' }}>{date(w.from).slice(0, 5)}–{date(w.to).slice(0, 5)}</td><td className="num"><Money value={w.inflow} /></td><td className="num"><Money value={w.outflow} /></td><td className="num"><Money value={w.closing} /></td><td>{w.gapDays ? <StatusBadge tone="critical">{w.gapDays} gün açık</StatusBadge> : <StatusBadge tone="good">Yeterli</StatusBadge>}</td></tr>)}
              </tbody></table></div>
            ) : null}
            {d.branches.length ? (
              <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Şube performansı (bu ay)</th><th className="num">Net satış</th><th className="num">Geçen aya göre</th><th className="num">Sonuç</th></tr></thead><tbody>
                {d.branches.map((b) => <tr key={`${b.businessId}-${b.branchId ?? 'm'}`}><td>{b.name}</td><td className="num"><Money value={b.netRevenue} /></td><td className="num">{b.percent !== null ? pct(b.percent) : <span className="muted">{b.comparable ? '—' : 'Karşılaştırılamaz'}</span>}</td><td className="num"><Money value={b.result} sign /></td></tr>)}
              </tbody></table></div>
            ) : null}
            <p className="muted dj-small" style={{ margin: 0 }}>{d.notes.join(' ')}</p>
          </div>
        </details>
      </div>
    </Card>
  );
}
