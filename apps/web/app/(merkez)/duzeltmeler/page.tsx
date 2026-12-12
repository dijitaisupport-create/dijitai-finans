'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, dateTime, TYPE_LABEL } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface Item {
  id: string; date: string; createdAt: string; by: string; byId: string | null; reason: string | null; payrollHidden: boolean; businessIds: string[]; lateMonth: boolean;
  original: { id: string; type: string; date: string; memo: string | null; createdAt: string; by: string; amount: string | null; transferId: string | null };
}
interface View { from: string; to: string; summary: { count: number; lateMonth: number; amount: string; hiddenPayroll: number }; byUser: { userId: string | null; name: string; count: number }[]; items: Item[]; truncated: boolean }

export default function CorrectionsPage() {
  const meta = useMeta();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [biz, setBiz] = useState('');
  const [user, setUser] = useState('');
  const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(biz ? { businessId: biz } : {}), ...(user ? { userId: user } : {}) }).toString();
  const { data, error, loading, reload } = useApi<View>(`/duzeltmeler${qs ? `?${qs}` : ''}`);
  // Kişi listesi filtre uygulanmamış sonuçtan gelir; seçili kişi listede kalsın
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const known = data ? data.byUser.filter((u) => u.userId).map((u) => ({ id: u.userId!, name: u.name })) : [];
  if (!user && known.length && known.some((k) => !people.find((p) => p.id === k.id))) setPeople([...people, ...known.filter((k) => !people.find((p) => p.id === k.id))]);
  const s = data?.summary;

  return (
    <>
      <PageHeader title="Düzeltme geçmişi" description="Kesinleşen kayıtlar silinmez. Her düzeltme gerekçeli bir ters kayıttır. Burada kimin, ne zaman, hangi kaydı neden düzelttiğini görürsünüz." />
      <ProcedureNote>
        <ul>
          <li>Tarih aralığı düzeltmenin yapıldığı güne göre süzülür. İlk kaydın tarihi ayrıca gösterilir.</li>
          <li><strong>Geç düzeltme</strong>: ilk kaydın ayı geçtikten sonra yapılan düzeltme. Ay kapanışından önce kontrol edin.</li>
          <li>Doğru tutar gerekiyorsa ters kayıttan sonra yeni kayıt girilir. Kayda tıklayarak ayrıntısını ve geçmişini açabilirsiniz.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from || data?.from || ''} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="Bitiş">{(id) => <input id={id} type="date" value={to || data?.to || ''} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={biz} onChange={(e) => setBiz(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <Field label="Düzelten">{(id) => <select id={id} value={user} onChange={(e) => setUser(e.target.value)}><SelectOptions items={people} placeholder="Herkes" /></select>}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data && s ? (
        <div className="stack">
          <div className="dj-dayend-summary" role="list" aria-label="Düzeltme özeti">
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Düzeltme</span><span className="dj-kpi-value">{s.count.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">{date(data.from)} – {date(data.to)}</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Geç düzeltme</span><span className="dj-kpi-value">{s.lateMonth.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">İlk kaydın ayı geçtikten sonra</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Düzeltilen kayıtların tutarı</span><span className="dj-kpi-value"><Money value={s.amount} /></span><span className="dj-kpi-meta">{s.hiddenPayroll ? `${s.hiddenPayroll} maaş kaydı bordro izni gerektirdiği için hariç` : 'İlk kayıtların toplamı'}</span></div>
          </div>
          {data.truncated ? <Alert tone="warning" title="İlk 500 düzeltme gösteriliyor">Tarih aralığını daraltın.</Alert> : null}
          <Card title="Düzeltmeler" subtitle={data.byUser.length ? data.byUser.map((u) => `${u.name}: ${u.count}`).join(' · ') : undefined}>
            {!data.items.length ? (
              <EmptyState title="Bu aralıkta düzeltme yok" reason="Seçilen tarih ve filtrelerle yapılmış ters kayıt bulunmuyor." />
            ) : (
              <ul className="dj-interco-list">
                {data.items.map((i) => (
                  <li key={i.id}>
                    <div className="dj-interco-head">
                      <span><strong>{TYPE_LABEL[i.original.type] ?? i.original.type}</strong> · {i.businessIds.map((b) => bizName(meta, b)).join(', ')}</span>
                      <span className="row" style={{ gap: 6 }}>
                        {i.original.amount ? <strong><Money value={i.original.amount} /></strong> : <span className="muted">Tutar gizli</span>}
                        {i.lateMonth ? <StatusBadge tone="warning">Geç düzeltme</StatusBadge> : null}
                      </span>
                    </div>
                    <p className="dj-dayend-note">Gerekçe: {i.reason ? <strong>{i.reason}</strong> : <span className="muted">Bordro izni gerekir</span>}</p>
                    <div className="dj-interco-legs">
                      <div>
                        <span className="muted">İlk kayıt</span>
                        <span>{date(i.original.date)} · {i.original.by} girdi ({dateTime(i.original.createdAt)})</span>
                        {i.original.memo ? <span className="muted dj-interco-memo">{i.original.memo}</span> : null}
                        <Link href={`/hareketler/${i.original.id}`}>İlk kaydı aç</Link>
                      </div>
                      <div>
                        <span className="muted">Ters kayıt</span>
                        <span>{i.by} · {dateTime(i.createdAt)}</span>
                        <span>Kayıt tarihi {date(i.date)}</span>
                        <Link href={`/hareketler/${i.id}`}>Ters kaydı aç</Link>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
