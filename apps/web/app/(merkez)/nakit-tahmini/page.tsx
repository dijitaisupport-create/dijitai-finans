'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface Horizon { days: number; end: string; firmIn: string; firmOut: string; estimatedIn: string; estimatedOut: string; closingFirm: string; closingWithEstimates: string; lowest: { date: string; amount: string } }
interface Forecast {
  today: string; opening: string; salaryIncluded: boolean; gaps: string[];
  overdue: { in: string; out: string; count: number };
  horizons: Horizon[];
  weeks: { start: string; end: string; firmNet: string; estimatedNet: string; closing: string }[];
  bySource: { source: string; label: string; count: number; total: string }[];
  upcoming: { date: string; amount: string; certainty: 'FIRM' | 'ESTIMATED'; source: string; label: string; businessId: string }[];
  overdueItems: { date: string; amount: string; source: string; label: string; businessId: string }[];
}

const neg = (v: string) => Number(v) < 0;

export default function CashForecastPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const { data, error, loading, reload } = useApi<Forecast>(`/nakit-tahmini${businessId ? `?businessId=${businessId}` : ''}`);
  return (
    <>
      <PageHeader title="Nakit tahmini" description="Bugünkü kullanılabilir banka ve kasa bakiyesinden başlayarak önümüzdeki 7, 30 ve 90 günde beklenen giriş ve çıkışlar." />
      <ProcedureNote>
        <ul>
          <li><strong>Kesin:</strong> kaydı girilmiş, vadesi belli alacak ve borçlar (vadeli satış, tahakkuk etmiş kira, vadeli gider ve maliyet).</li>
          <li><strong>Tahmini:</strong> henüz kaydı olmayan beklenen hareketler: tahakkuk edilmemiş kiralar (KDV hariç), kaydedilmemiş masraf kartları, ödenmemiş maaşlar (ay sonu varsayılır) ve bankaya geçecek POS (komisyon öncesi).</li>
          <li>Vadesi geçmiş kalemler tahsil veya ödeme edilmiş sayılmaz; ayrıca gösterilir. Tutarı belli olmayan kalemler sıfır yazılmaz, tahmine katılmaz ve aşağıda belirtilir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {data.gaps.map((g) => <Alert key={g} tone="warning" title="Tahmine katılmayan">{g}</Alert>)}
          <div className="dj-forecast-grid">
            <div className="dj-kpi">
              <span className="dj-kpi-label">Bugün kullanılabilir nakit</span>
              <span className="dj-kpi-value"><Money value={data.opening} /></span>
              <span className="dj-kpi-meta">Banka + kasa, {date(data.today)} · anlık bakiye</span>
            </div>
            {data.horizons.map((h) => (
              <div key={h.days} className="dj-kpi" data-status={neg(h.closingWithEstimates) || neg(h.lowest.amount) ? 'provisional' : undefined}>
                <span className="dj-kpi-label">{h.days} gün sonra ({date(h.end)})</span>
                <span className="dj-kpi-value"><Money value={h.closingWithEstimates} /></span>
                <span className="dj-kpi-meta">Yalnız kesin kalemlerle: <Money value={h.closingFirm} /></span>
                <span className="dj-kpi-meta">En düşük nokta: <Money value={h.lowest.amount} /> · {date(h.lowest.date)}</span>
                {neg(h.lowest.amount) ? <StatusBadge tone="critical">Nakit açığı bekleniyor</StatusBadge> : null}
              </div>
            ))}
          </div>

          <Card title="Ufuklara göre giriş ve çıkış">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Ufuk</th><th className="num">Kesin giriş</th><th className="num">Kesin çıkış</th><th className="num">Tahmini giriş</th><th className="num">Tahmini çıkış</th><th className="num">Beklenen bakiye</th></tr></thead>
                <tbody>
                  {data.horizons.map((h) => (
                    <tr key={h.days}><td>{h.days} gün</td><td className="num"><Money value={h.firmIn} /></td><td className="num"><Money value={h.firmOut} /></td><td className="num"><Money value={h.estimatedIn} /></td><td className="num"><Money value={h.estimatedOut} /></td><td className="num"><strong><Money value={h.closingWithEstimates} /></strong></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="grid-2">
            <Card title="Kaynağa göre (90 gün)">
              {data.bySource.length === 0 ? <EmptyState title="Beklenen hareket yok" reason="Vadeli alacak, borç, kira, masraf kartı veya maaş kaydı bulunmuyor." /> : (
                <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Kaynak</th><th className="num">Kalem</th><th className="num">Net tutar</th></tr></thead>
                  <tbody>{data.bySource.map((s) => <tr key={s.source}><td>{s.label}</td><td className="num">{s.count.toLocaleString('tr-TR')}</td><td className="num"><Money value={s.total} sign /></td></tr>)}</tbody></table></div>
              )}
            </Card>
            <Card title="Vadesi geçmiş" subtitle="Tahmine katılmaz; tahsilat ve ödeme planı ayrıca yapılmalı.">
              {data.overdue.count === 0 ? <p className="muted" style={{ margin: 0 }}>Vadesi geçmiş açık kalem yok.</p> : (
                <dl className="dj-dl">
                  <dt>Tahsil edilmemiş alacak</dt><dd><Money value={data.overdue.in} /></dd>
                  <dt>Ödenmemiş borç</dt><dd><Money value={data.overdue.out} /></dd>
                  <dt>Kalem sayısı</dt><dd>{data.overdue.count.toLocaleString('tr-TR')}</dd>
                </dl>
              )}
            </Card>
          </div>

          <Card title="Haftalık görünüm">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Hafta</th><th className="num">Kesin net</th><th className="num">Tahmini net</th><th className="num">Hafta sonu bakiye</th></tr></thead>
                <tbody>{data.weeks.map((w) => <tr key={w.start}><td>{date(w.start)} – {date(w.end)}</td><td className="num"><Money value={w.firmNet} sign /></td><td className="num"><Money value={w.estimatedNet} sign /></td><td className="num" style={neg(w.closing) ? { color: 'var(--dj-critical)' } : undefined}><Money value={w.closing} /></td></tr>)}</tbody>
              </table>
            </div>
          </Card>

          <Card title="Önümüzdeki 30 gün" subtitle="Tarih sırasıyla beklenen hareketler">
            {data.upcoming.length === 0 ? <EmptyState title="30 gün içinde beklenen hareket yok" reason="Vadeli kayıt, kira, masraf kartı veya maaş bulunmuyor." /> : (
              <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Tarih</th><th>Kalem</th><th>İşletme</th><th>Durum</th><th className="num">Tutar</th></tr></thead>
                <tbody>{data.upcoming.map((u, i) => <tr key={i}><td>{date(u.date)}</td><td>{u.label}</td><td>{bizName(meta, u.businessId)}</td><td><StatusBadge tone={u.certainty === 'FIRM' ? 'info' : 'neutral'}>{u.certainty === 'FIRM' ? 'Kesin' : 'Tahmini'}</StatusBadge></td><td className="num"><Money value={u.amount} sign /></td></tr>)}</tbody></table></div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
