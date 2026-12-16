'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { monthName } from '@/lib/format';
import { Card, EmptyState, ErrorState, Loading, Money } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface Cmp { current: string; previous: string; previousFull: string; difference: string; percent: string | null }
interface Head extends Cmp { key: string; label: string; items: (Cmp & { name: string })[]; units: (Cmp & { businessId: string; branchId: string | null })[] }
interface Heads { month: string; isCurrentMonth: boolean; periods: { current: { from: string; to: string }; previous: { from: string; to: string } }; total: Cmp; heads: Head[] }

const range = (r: { from: string; to: string }) => `${Number(r.from.slice(8))}–${Number(r.to.slice(8))} ${monthName(r.from.slice(0, 7))}`;
const pct = (p: string | null) => (p === null ? <span className="muted">—</span> : `${Number(p) > 0 ? '+' : Number(p) < 0 ? '−' : ''}%${Math.abs(Number(p)).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`);

/**
 * Masraf başlıkları: kartlı veya rastgele girilen tüm giderler başlığa göre toplanır. Bu ay ile geçen ayın aynı günleri
 * aynı ölçüyle (dönem toplamı) karşılaştırılır; başlık açılınca kalemler ve firma/şube kırılımı görünür.
 */
export function ExpenseHeads({ month, businessId, branchId }: { month: string; businessId: string; branchId: string }) {
  const meta = useMeta();
  const qs = new URLSearchParams();
  if (month) qs.set('month', month);
  if (businessId) qs.set('businessId', businessId);
  if (branchId) qs.set('branchId', branchId);
  const { data, error, loading, reload } = useApi<Heads>(`/masraf-basliklari${qs.size ? `?${qs}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;
  const cur = data.isCurrentMonth ? `Bu ay (${range(data.periods.current)})` : monthName(data.month);
  const prev = data.isCurrentMonth ? `Geçen ay (${range(data.periods.previous)})` : monthName(data.periods.previous.from.slice(0, 7));
  return (
    <Card title="Masraf başlıkları" subtitle={`Tüm giderler, gider dönemine göre. ${cur} ile ${prev} aynı ölçüyle (dönem toplamı) karşılaştırılır. Başlığa tıklayınca kalemler ve firma/şube kırılımı açılır.`}>
      {!data.heads.length ? (
        <EmptyState title="Bu dönemde gider yok" reason="Seçilen dönem ve kapsamda kaydedilmiş gider bulunmuyor. Gider girildikçe burada başlıklara göre toplanır." />
      ) : (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead><tr><th>Başlık</th><th className="num">{cur}</th><th className="num">{prev}</th><th className="num">Fark</th><th className="num">Değişim</th><th className="num">Geçen ayın tamamı</th></tr></thead>
            <tbody>
              {data.heads.map((h) => [
                <tr key={h.key}>
                  <td><button type="button" className="dj-linkbtn" aria-expanded={open === h.key} onClick={() => setOpen(open === h.key ? null : h.key)}>{open === h.key ? '▾' : '▸'} {h.label}</button></td>
                  <td className="num"><strong><Money value={h.current} /></strong></td>
                  <td className="num"><Money value={h.previous} /></td>
                  <td className="num"><Money value={h.difference} sign /></td>
                  <td className="num">{pct(h.percent)}</td>
                  <td className="num"><Money value={h.previousFull} /></td>
                </tr>,
                ...(open === h.key
                  ? [
                      ...h.items.map((i) => (
                        <tr key={`${h.key}:i:${i.name}`} className="dj-row-sub">
                          <td>{i.name}</td>
                          <td className="num"><Money value={i.current} /></td>
                          <td className="num"><Money value={i.previous} /></td>
                          <td className="num"><Money value={i.difference} sign /></td>
                          <td className="num">{pct(i.percent)}</td>
                          <td className="num"><Money value={i.previousFull} /></td>
                        </tr>
                      )),
                      <tr key={`${h.key}:u`} className="dj-row-section"><th colSpan={6} scope="colgroup">{h.label}: firma ve şubeye göre</th></tr>,
                      ...h.units.map((u) => (
                        <tr key={`${h.key}:u:${u.businessId}:${u.branchId}`} className="dj-row-sub">
                          <td>{bizName(meta, u.businessId)} · {u.branchId ? branchName(meta, u.branchId) : 'Merkez / şubesiz'}</td>
                          <td className="num"><Money value={u.current} /></td>
                          <td className="num"><Money value={u.previous} /></td>
                          <td className="num"><Money value={u.difference} sign /></td>
                          <td className="num">{pct(u.percent)}</td>
                          <td className="num"><Money value={u.previousFull} /></td>
                        </tr>
                      )),
                    ]
                  : []),
              ])}
              <tr className="dj-row-total">
                <th scope="row">Toplam masraf</th>
                <td className="num"><strong><Money value={data.total.current} /></strong></td>
                <td className="num"><strong><Money value={data.total.previous} /></strong></td>
                <td className="num"><strong><Money value={data.total.difference} sign /></strong></td>
                <td className="num">{pct(data.total.percent)}</td>
                <td className="num"><strong><Money value={data.total.previousFull} /></strong></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
