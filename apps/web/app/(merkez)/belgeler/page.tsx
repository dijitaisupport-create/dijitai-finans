'use client';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useApi } from '@/lib/hooks';
import { date, TYPE_LABEL } from '@/lib/format';
import { Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { branchName, bizName, useMeta } from '@/components/shell/meta';

interface Missing {
  month: string; total: number;
  quotaGaps?: { id: string; businessId: string; branchId: string | null; label: string; target: string; journalId: string | null; createdAt: string }[];
  byBusiness: { businessId: string; count: number }[];
  items: { journalId: string; businessId: string; branchId: string | null; type: string; date: string; memo: string | null; amount: string | null }[];
}

const shiftMonth = (m: string, d: number) => {
  const [y, mm] = m.split('-').map(Number);
  const t = new Date(Date.UTC(y, mm - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};

export default function MissingDocumentsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <MissingDocuments />
    </Suspense>
  );
}

function MissingDocuments() {
  const meta = useMeta();
  // Ay kapanışı ekranından gelen ?month=YYYY-MM bağlantısı
  const initial = useSearchParams().get('month');
  const [month, setMonth] = useState(initial && /^\d{4}-\d{2}$/.test(initial) ? initial : '');
  const [businessId, setBusiness] = useState('');
  const qs = new URLSearchParams();
  if (month) qs.set('month', month);
  if (businessId) qs.set('businessId', businessId);
  const { data, error, loading, reload } = useApi<Missing>(`/belgeler/eksik${qs.size ? `?${qs}` : ''}`);
  const m = data?.month ?? month;
  return (
    <>
      <PageHeader title="Eksik belgeler" description="Gider, maliyet, ödeme ve veresiye satış kayıtlarından kaynak belgesi (fatura, dekont) eklenmemiş olanlar." />
      <ProcedureNote>
        <ul>
          <li>Bir kaydı açıp alttaki <strong>Belgeler</strong> bölümünden fatura veya dekont eklediğinizde kayıt bu listeden çıkar.</li>
          <li>e-Fatura havuzundan onaylanan kayıtlar faturasıyla birlikte geldiği için listede görünmez. Ters kayıtla düzeltilmiş kayıtlar da sayılmaz.</li>
          <li>Belge eklemek ve indirmek ayrı “Belgeler” izni ister. Bu liste yalnız kayıt bilgisini gösterir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki ay" onClick={() => m && setMonth(shiftMonth(m, -1))}>‹</Button>
            <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} />
            <Button size="sm" type="button" aria-label="Sonraki ay" onClick={() => m && setMonth(shiftMonth(m, 1))}>›</Button>
          </div>
        )}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      {data?.quotaGaps?.length ? (
        <Card title={`Belge alanı dolduğu için eklenemeyen ${data.quotaGaps.length.toLocaleString('tr-TR')} kritik belge`} subtitle="Kayıtlar korundu. Belge alanı açıldığında belgeyi aynı kayda yükleyin; satır kendiliğinden kapanır.">
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Tarih</th><th>Belge</th><th>Kayıt</th><th>İşletme</th><th>Şube</th><th><span className="sr-only">Eylem</span></th></tr></thead>
              <tbody>
                {data.quotaGaps.map((g) => (
                  <tr key={g.id}>
                    <td>{date(g.createdAt.slice(0, 10))}</td>
                    <td><StatusBadge tone="warning">{g.label} eksik</StatusBadge></td>
                    <td>{g.target}</td>
                    <td>{bizName(meta, g.businessId)}</td>
                    <td>{g.branchId ? branchName(meta, g.branchId) : 'Merkez'}</td>
                    <td>{g.journalId ? <Link className="dj-btn" data-size="sm" href={`/hareketler/${g.journalId}`}>Belge ekle</Link> : <span className="muted">Şubeden eklenir</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <Card title={`${data.total.toLocaleString('tr-TR')} kayıtta belge eksik`} subtitle={data.byBusiness.length > 1 ? data.byBusiness.map((b) => `${bizName(meta, b.businessId)}: ${b.count}`).join(' · ') : undefined}>
          {data.items.length === 0 ? (
            <EmptyState title="Bu ay belgesi eksik kayıt yok" reason="Seçilen ayda belge gerektiren tüm kayıtlara fatura veya dekont eklenmiş." />
          ) : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>Tür</th><th>Açıklama</th><th>İşletme</th><th>Şube</th><th className="num">Tutar</th><th><span className="sr-only">Eylem</span></th></tr></thead>
                <tbody>
                  {data.items.map((r) => (
                    <tr key={r.journalId}>
                      <td>{date(r.date)}</td>
                      <td>{TYPE_LABEL[r.type] ?? r.type}</td>
                      <td>{r.memo ?? '—'}</td>
                      <td>{bizName(meta, r.businessId)}</td>
                      <td>{r.branchId ? branchName(meta, r.branchId) : 'Merkez'}</td>
                      <td className="num">{r.amount ? <Money value={r.amount} /> : '—'}</td>
                      <td><Link className="dj-btn" data-size="sm" href={`/hareketler/${r.journalId}`}>Belge ekle</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.total > data.items.length ? <p className="muted">İlk {data.items.length} kayıt gösteriliyor. İşletme seçerek daraltın.</p> : null}
        </Card>
      ) : null}
    </>
  );
}
