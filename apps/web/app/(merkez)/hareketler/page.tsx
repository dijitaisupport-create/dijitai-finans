'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense, useMemo, useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, TYPE_LABEL } from '@/lib/format';
import { Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, StatusBadge } from '@/components/ui';
import { ScopeFilters, scopeQuery, ScopeValue } from '@/components/filters/ScopeFilters';
import { branchName, bizName, useMeta } from '@/components/shell/meta';

interface List {
  page: number;
  hasMore: boolean;
  items: { id: string; date: string; type: string; memo: string | null; businessId: string; total: string; reversed: boolean; isReversal: boolean; categories: string | null; branchIds: string[]; party?: { type: string; label: string; name: string | null; id: string | null } }[];
}

const monthStart = () => new Date().toISOString().slice(0, 8) + '01';
const today = () => new Date().toISOString().slice(0, 10);

export default function MovementsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Movements />
    </Suspense>
  );
}

function Movements() {
  const params = useSearchParams();
  const meta = useMeta();
  const [scope, setScope] = useState<ScopeValue>({ businessId: '', branchId: '', activityId: '' });
  // Başka ekrandan gelen filtre (ör. Gider başlıkları › kalem): ?category=…&month=YYYY-AA
  const pm = params.get('month');
  const linkedMonth = pm && /^\d{4}-\d{2}$/.test(pm) ? pm : null;
  const monthEnd = (m: string) => {
    const [y, mm] = m.split('-').map(Number);
    const end = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    return end < today() ? end : today();
  };
  const [from, setFrom] = useState(linkedMonth ? `${linkedMonth}-01` : monthStart());
  const [to, setTo] = useState(linkedMonth ? monthEnd(linkedMonth) : today());
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [category, setCategory] = useState((params.get('category') ?? '').slice(0, 60));
  const path = useMemo(() => `/hareketler?from=${from}&to=${to}&page=${page}${type ? `&type=${type}` : ''}${category ? `&category=${encodeURIComponent(category)}` : ''}${scopeQuery(scope) ? `&${scopeQuery(scope)}` : ''}`, [from, to, page, type, category, scope]);
  const { data, error, loading, reload } = useApi<List>(path);
  return (
    <>
      <PageHeader title="Gelir ve gider hareketleri" description="Satış, gider, maliyet, tahsilat, ödeme ve kira kayıtları. Kesinleşen kayıt silinmez; düzeltme ters kayıtla yapılır." actions={<Link className="dj-btn" data-variant="primary" href="/hareketler/yeni">Hareket kaydet</Link>} />
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()} aria-label="Hareket filtreleri">
        <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />}</Field>
        <Field label="Bitiş">{(id) => <input id={id} type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />}</Field>
        <Field label="İşlem türü">
          {(id) => (
            <select id={id} value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
              <option value="">Tümü</option>
              {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          )}
        </Field>
        <ScopeFilters value={scope} onChange={(v) => { setScope(v); setPage(1); }} />
        {category ? <Button type="button" size="sm" onClick={() => { setCategory(''); setPage(1); }} aria-label={`Kalem filtresini kaldır: ${category}`}>Kalem: {category} ✕</Button> : null}
      </form>
      <ErrorState error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : null}
      {data ? (
        <Card>
          {data.items.length ? (
            <>
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Tarih</th><th>İşlem</th><th>İşletme</th><th>Şube</th><th>Kalem</th><th>Karşı taraf</th><th>Açıklama</th><th className="num">Tutar</th></tr></thead>
                  <tbody>
                    {data.items.map((i) => (
                      <tr key={i.id}>
                        <td>{date(i.date)}</td>
                        <td>
                          <Link href={`/hareketler/${i.id}`}>{TYPE_LABEL[i.type] ?? i.type}</Link>{' '}
                          {i.reversed ? <StatusBadge tone="neutral">Ters çevrildi</StatusBadge> : null}
                          {i.isReversal ? <StatusBadge tone="info">Düzeltme</StatusBadge> : null}
                        </td>
                        <td>{bizName(meta, i.businessId)}</td>
                        <td>{i.branchIds.length ? i.branchIds.map((b) => branchName(meta, b)).join(', ') : 'Şubesiz'}</td>
                        <td>{i.categories ?? '—'}</td>
                        <td>{i.party && i.party.type !== 'NONE' ? <>{i.party.type === 'SUPPLIER' || i.party.type === 'CUSTOMER' || i.party.type === 'PUBLIC' || i.party.type === 'BANK' || i.party.type === 'OTHER' ? (i.party.id && i.party.name ? <Link href={`/cariler/${i.party.id}`}>{i.party.name}</Link> : i.party.name) : i.party.name}{i.party.name ? <div className="dj-small muted">{i.party.label}</div> : i.party.label}</> : <span className="muted">—</span>}</td>
                        <td>{i.memo ?? <span className="muted">—</span>}</td>
                        <td className="num"><Money value={i.total} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
                <span className="muted">Sayfa {data.page}</span>
                <div className="row">
                  <Button size="sm" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>Önceki sayfa</Button>
                  <Button size="sm" disabled={!data.hasMore} onClick={() => setPage((p) => p + 1)}>Sonraki sayfa</Button>
                </div>
              </div>
            </>
          ) : (
            <EmptyState title="Bu filtrelerle kayıt yok" reason="Tarih aralığını genişletin veya filtreleri temizleyin." action={<Link className="dj-btn" href="/hareketler/yeni">İlk hareketi kaydet</Link>} />
          )}
        </Card>
      ) : null}
    </>
  );
}
