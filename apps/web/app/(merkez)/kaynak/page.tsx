'use client';
import Link from 'next/link';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { useApi } from '@/lib/hooks';
import { date, TYPE_LABEL } from '@/lib/format';
import { Card, EmptyState, ErrorState, Loading, Money, PageHeader } from '@/components/ui';
import { branchName, bizName, useMeta } from '@/components/shell/meta';

const METRIC_LABEL: Record<string, string> = {
  netRevenue: 'Net faaliyet geliri', cogs: 'Satılan ürün/hizmet maliyeti', opex: 'Faaliyet giderleri', costsAndExpenses: 'Maliyet ve giderler', category: 'Gider kalemi',
  collections: 'Tahsilatlar', payments: 'Ödemeler', availableCash: 'Kullanılabilir nakit', receivables: 'Alacak', payables: 'Borç', posPending: 'Bekleyen POS',
};

interface Drill {
  metric: string;
  measure: string;
  range: { from: string | null; to: string };
  total: string;
  journalCount: number;
  items: { id: string; date: string; type: string; memo: string | null; businessId: string; branchId: string | null; amount: string }[];
}

function SourceList() {
  const meta = useMeta();
  const sp = useSearchParams();
  const { data, error, loading, reload } = useApi<Drill>(`/panel/kaynak?${sp.toString()}`);
  const metric = sp.get('metric') ?? '';
  return (
    <>
      <PageHeader
        title={`Kaynak kayıtlar: ${METRIC_LABEL[metric] ?? metric}${sp.get('category') ? ` · ${sp.get('category')}` : ''}`}
        description={data ? (data.measure === 'point_balance' ? `${date(data.range.to)} itibarıyla bakiyeyi oluşturan kayıtlar.` : `${date(data.range.from)} – ${date(data.range.to)} dönemindeki kayıtlar.`) : undefined}
        actions={<Link className="dj-btn" href="/panel">← Panele dön</Link>}
      />
      <ErrorState error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : null}
      {data ? (
        <Card title={`Toplam ${data.journalCount} kayıt`} subtitle={<>Panelde görünen tutar: <strong><Money value={data.total} /></strong>. Son 100 kayıt listelenir.</>}>
          {data.items.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>İşlem</th><th>İşletme / şube</th><th>Açıklama</th><th className="num">Etki</th></tr></thead>
                <tbody>
                  {data.items.map((i) => (
                    <tr key={i.id}>
                      <td>{date(i.date)}</td>
                      <td><Link href={`/hareketler/${i.id}`}>{TYPE_LABEL[i.type] ?? i.type}</Link></td>
                      <td>{bizName(meta, i.businessId)} · {branchName(meta, i.branchId)}</td>
                      <td>{i.memo ?? <span className="muted">—</span>}</td>
                      <td className="num"><Money value={i.amount} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="Kayıt yok" reason="Bu gösterge seçili dönemde ve kapsamda sıfır; tutarı oluşturan kayıt bulunmuyor." />
          )}
        </Card>
      ) : null}
    </>
  );
}

export default function SourcePage() {
  return (
    <Suspense fallback={<Loading />}>
      <SourceList />
    </Suspense>
  );
}
