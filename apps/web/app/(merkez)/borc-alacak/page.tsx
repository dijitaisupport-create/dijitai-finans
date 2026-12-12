'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, tl } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';
import { Aging, AgingBar, BUCKET_LABEL, BUCKETS } from '@/components/aging';

interface Side {
  ledgerTotal: string;
  total: Aging;
  assigned: Aging;
  unassigned: Aging & { lineCount: number };
  rows: (Aging & { counterpartyId: string; name: string; active: boolean })[];
}
interface Summary { asOf: string; receivables: Side; payables: Side }

export default function ReceivablesPayables() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [asOf, setAsOf] = useState('');
  const [tab, setTab] = useState<'receivables' | 'payables'>('receivables');
  const qs = new URLSearchParams();
  if (businessId) qs.set('businessId', businessId);
  if (asOf) qs.set('asOf', asOf);
  const d = useApi<Summary>(`/borc-alacak${qs.size ? `?${qs}` : ''}`);
  const s = d.data?.[tab];
  const sideLabel = tab === 'receivables' ? 'alacak' : 'borç';
  return (
    <>
      <PageHeader title="Borç ve alacak" description="Cari bazında açık bakiyeler ve vade yaşlandırması. Anlık bakiyedir (seçilen tarih itibarıyla)." actions={<Link className="dj-btn" href="/cariler">Carileri yönet</Link>} />
      <ProcedureNote>
        <ul>
          <li>Toplam, defterdeki alacak/borç bakiyesidir: carilere bağlı tutarlar + cari atanmamış tutarlar. Cari atanmamış tutar gizlenmez, ayrı satırda gösterilir.</li>
          <li>Ödemeler aynı işletmedeki en eski açık kaleme mahsup edilir (FIFO). Vade girilmemişse kayıt tarihi vade sayılır.</li>
          <li>Açık kalem yokken gelen fazla ödeme “avans / fazla ödeme” olarak ayrı izlenir ve bakiyeden düşer.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <Field label="Tarih itibarıyla" optional>{(id) => <input id={id} type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />}</Field>
      </form>
      <ErrorState error={d.error} onRetry={d.reload} />
      {d.loading && !d.data ? <Loading /> : null}
      {d.data ? (
        <div className="stack">
          <div className="grid-kpi">
            {([
              ['Toplam alacak', d.data.receivables.total.balance, d.data.receivables.total.advance],
              ['Vadesi geçen alacak', d.data.receivables.total.overdue, null],
              ['Toplam borç', d.data.payables.total.balance, d.data.payables.total.advance],
              ['Vadesi geçen borç', d.data.payables.total.overdue, null],
            ] as const).map(([l, v, adv]) => (
              <div className="dj-kpi" key={l}>
                <div className="dj-kpi-label">{l}</div>
                <div className="dj-kpi-value"><Money value={v} /></div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {date(d.data!.asOf)} itibarıyla{adv && Number(adv) > 0 ? <> · avans/fazla ödeme {tl(adv)} düşüldü</> : null}{!adv ? ' · avans düşülmeden' : null}
                </div>
              </div>
            ))}
          </div>
          <Segmented label="Gösterilen taraf" value={tab} onChange={setTab} options={[{ value: 'receivables', label: 'Alacaklar' }, { value: 'payables', label: 'Borçlar' }]} />
          {s ? (
            <>
              <Card title={`${tab === 'receivables' ? 'Alacak' : 'Borç'} yaşlandırması`} subtitle={`Defter bakiyesi ${Number(s.ledgerTotal).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺`}>
                <AgingBar aging={s.total} label={`Toplam ${sideLabel} yaşlandırması`} />
                <div className="dj-table-wrap" style={{ marginTop: 12 }}>
                  <table className="dj-table">
                    <thead><tr><th>Cari</th>{BUCKETS.map((b) => <th key={b} className="num">{BUCKET_LABEL[b]}</th>)}<th className="num">Avans</th><th className="num">Bakiye</th></tr></thead>
                    <tbody>
                      {s.rows.map((r) => (
                        <tr key={r.counterpartyId}>
                          <td><Link href={`/cariler/${r.counterpartyId}`}>{r.name}</Link>{r.oldestOverdueDays && r.oldestOverdueDays > 60 ? <> <StatusBadge tone="critical">{r.oldestOverdueDays} gün gecikme</StatusBadge></> : null}</td>
                          {BUCKETS.map((b) => <td key={b} className="num">{Number(r.buckets[b]) ? <Money value={r.buckets[b]} /> : <span className="muted">—</span>}</td>)}
                          <td className="num">{Number(r.advance) ? <Money value={-Number(r.advance)} /> : <span className="muted">—</span>}</td>
                          <td className="num"><strong><Money value={r.balance} /></strong></td>
                        </tr>
                      ))}
                      {s.unassigned.lineCount ? (
                        <tr>
                          <td><em>Cari atanmamış</em> <span className="muted">({s.unassigned.lineCount} satır)</span></td>
                          {BUCKETS.map((b) => <td key={b} className="num">{Number(s.unassigned.buckets[b]) ? <Money value={s.unassigned.buckets[b]} /> : <span className="muted">—</span>}</td>)}
                          <td className="num">{Number(s.unassigned.advance) ? <Money value={-Number(s.unassigned.advance)} /> : <span className="muted">—</span>}</td>
                          <td className="num"><strong><Money value={s.unassigned.balance} /></strong></td>
                        </tr>
                      ) : null}
                    </tbody>
                    <tfoot>
                      <tr>
                        <th>Toplam</th>
                        {BUCKETS.map((b) => <td key={b} className="num"><strong><Money value={s.total.buckets[b]} /></strong></td>)}
                        <td className="num"><strong><Money value={-Number(s.total.advance)} /></strong></td>
                        <td className="num"><strong><Money value={s.total.balance} /></strong></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                {!s.rows.length && !s.unassigned.lineCount ? <EmptyState title={`Açık ${sideLabel} yok`} reason={tab === 'receivables' ? 'Vadeli satış veya kira tahakkuku kaydedildiğinde burada görünür.' : 'Vadeli gider veya maliyet kaydedildiğinde burada görünür.'} /> : null}
              </Card>
              {Number(s.unassigned.balance) !== 0 ? (
                <Alert tone="warning" title={`Cari atanmamış ${sideLabel}: ${Number(s.unassigned.balance).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺`}>
                  Bu tutar cari seçilmeden girilen veya aktarılan kayıtlardan gelir. Toplama dahildir; kimden/kime olduğu bilinmediği için cari bazında takip edilemez. Yeni kayıtlarda cari seçin; yanlış kayıt ters kayıtla düzeltilip cariyle yeniden girilebilir.
                </Alert>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
