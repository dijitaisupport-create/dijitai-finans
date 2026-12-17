'use client';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, monthName, TYPE_LABEL } from '@/lib/format';
import { Card, EmptyState, ErrorState, Loading, Money, Segmented, StatusBadge, Tone } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface Pay { journalId: string; date: string; amount: string; atOnce: boolean; account: string | null; method: string | null; recordedBy: string }
interface Item {
  journalId: string; businessId: string; type: string; date: string; dueDate: string | null; dueBasis: 'DUE_DATE' | 'DOCUMENT_DATE';
  total: string; paid: string; remaining: string;
  paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID'; paymentStatusLabel: string;
  dueStatus: 'CLOSED' | 'NOT_DUE' | 'DUE_SOON' | 'DUE_TODAY' | 'OVERDUE'; dueStatusLabel: string; overdueDays: number | null;
  lastPaymentDate: string | null; invoiceNo: string | null; waybillNo: string | null; documents: number | null; createdBy: string; payments: Pay[];
}
interface SideData { items: Item[]; payments: (Omit<Pay, 'atOnce'> & { businessId: string; type: string })[]; advance: string }
interface Tx { asOf: string; purchases: SideData; sales: SideData }
interface PeriodRow { period: string; purchases: string; payments: string; sales: string; collections: string; payableEnd: string; receivableEnd: string }

const PAY_TONE: Record<Item['paymentStatus'], Tone> = { PAID: 'good', PARTIAL: 'warning', UNPAID: 'neutral' };
const DUE_TONE: Record<Item['dueStatus'], Tone> = { CLOSED: 'neutral', NOT_DUE: 'info', DUE_SOON: 'warning', DUE_TODAY: 'warning', OVERDUE: 'critical' };

/** Paket 09.16: her alış/satış için toplam, ödenen, kalan, vade; ödeme durumu ve vade durumu ayrı rozetler */
export function CounterpartyTransactions({ id, businessId, kind }: { id: string; businessId: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH' }) {
  const meta = useMeta();
  const [side, setSide] = useState<'purchases' | 'sales'>(kind === 'CUSTOMER' ? 'sales' : 'purchases');
  const [open, setOpen] = useState<string | null>(null);
  const d = useApi<Tx>(`/cariler/${id}/islemler${businessId ? `?businessId=${businessId}` : ''}`);
  if (d.loading && !d.data) return <Loading />;
  if (d.error && !d.data) return <ErrorState error={d.error} onRetry={d.reload} />;
  const data = d.data![side];
  const isBuy = side === 'purchases';
  return (
    <Card
      title={isBuy ? 'Alışlar ve ödeme durumu' : 'Satışlar ve tahsilat durumu'}
      subtitle="Ödeme durumu gerçekleşen ödemelerden hesaplanır; ödemeler en eski belgeden kapanır. Vade durumu ayrıdır: bir kayıt hem kısmi ödenmiş hem vadesi geçmiş olabilir."
      actions={kind === 'BOTH' ? <Segmented label="Taraf" value={side} onChange={setSide} options={[{ value: 'purchases', label: 'Alışlar' }, { value: 'sales', label: 'Satışlar' }]} /> : undefined}
    >
      {Number(data.advance) > 0 ? <p className="muted">Belgeye dağıtılmamış {isBuy ? 'ödeme (avans)' : 'tahsilat (avans)'}: <Money value={data.advance} /></p> : null}
      {!data.items.length ? (
        <EmptyState title={isBuy ? 'Alış kaydı yok' : 'Satış kaydı yok'} reason={isBuy ? 'Bu cariye bağlı fatura, peşin alış veya vadeli gider girilmemiş.' : 'Bu cariye bağlı satış veya kira tahakkuku yok.'} />
      ) : (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead>
              <tr>
                <th>Tarih</th><th>Belge</th><th className="num">Toplam</th><th className="num">{isBuy ? 'Ödenen' : 'Tahsil edilen'}</th><th className="num">Kalan</th><th>Vade</th><th>Durum</th><th><span className="sr-only">Ayrıntı</span></th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((it) => (
                <Fragment key={it.journalId}>
                  <tr>
                    <td>{date(it.date)}<div className="muted" style={{ fontSize: 12 }}>{TYPE_LABEL[it.type] ?? it.type}{meta.businesses.length > 1 ? ` · ${bizName(meta, it.businessId)}` : ''}</div></td>
                    <td>{it.invoiceNo ? `Fatura ${it.invoiceNo}` : 'Fatura no yok'}{it.waybillNo ? <div className="muted" style={{ fontSize: 12 }}>İrsaliye {it.waybillNo}</div> : null}{it.documents !== null ? <div className="muted" style={{ fontSize: 12 }}>{it.documents ? `${it.documents} belge` : 'Belge eklenmemiş'}</div> : null}</td>
                    <td className="num"><Money value={it.total} /></td>
                    <td className="num"><Money value={it.paid} /></td>
                    <td className="num">{Number(it.remaining) > 0 ? <strong><Money value={it.remaining} /></strong> : '—'}</td>
                    <td>{it.dueBasis === 'DUE_DATE' ? date(it.dueDate) : <span className="muted">Vade yok</span>}{it.overdueDays ? <div className="dj-neg" style={{ fontSize: 12 }}>{it.overdueDays} gün geçti</div> : null}</td>
                    <td>
                      <div className="stack" style={{ gap: 4 }}>
                        <StatusBadge tone={PAY_TONE[it.paymentStatus]}>{it.paymentStatusLabel}</StatusBadge>
                        {it.dueStatus !== 'CLOSED' ? <StatusBadge tone={DUE_TONE[it.dueStatus]}>{it.dueStatusLabel}</StatusBadge> : null}
                      </div>
                    </td>
                    <td><button type="button" className="dj-btn" data-size="sm" aria-expanded={open === it.journalId} onClick={() => setOpen(open === it.journalId ? null : it.journalId)}>{open === it.journalId ? 'Gizle' : isBuy ? 'Ödemeler' : 'Tahsilatlar'}</button></td>
                  </tr>
                  {open === it.journalId ? (
                    <tr>
                      <td colSpan={8}>
                        <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Kaydeden: {it.createdBy} · <Link href={`/hareketler/${it.journalId}`}>Kaynak kaydı aç</Link></div>
                        {it.payments.length ? (
                          <ul className="dj-mgr-list">
                            {it.payments.map((p, i) => (
                              <li key={`${p.journalId}-${i}`}>
                                <span>{date(p.date)} · {p.atOnce ? (isBuy ? 'Peşin ödeme' : 'Peşin tahsilat') : <Link href={`/hareketler/${p.journalId}`}>{isBuy ? 'Ödeme' : 'Tahsilat'}</Link>}{p.method ? ` · ${p.method}` : ''}{p.account ? ` (${p.account})` : ''} · kaydeden {p.recordedBy}</span>
                                <strong><Money value={p.amount} /></strong>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="muted">Henüz {isBuy ? 'ödeme' : 'tahsilat'} yok.</p>
                        )}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** Paket 09.16: aylık ve yıllık alış, ödeme, satış, tahsilat ve dönem sonu bakiyeleri */
export function CounterpartyPeriods({ id, businessId, kind }: { id: string; businessId: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH' }) {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const d = useApi<{ year: number; monthly: PeriodRow[]; yearly: PeriodRow[] }>(`/cariler/${id}/donemler?yil=${year}${businessId ? `&businessId=${businessId}` : ''}`);
  const buy = kind !== 'CUSTOMER';
  const sell = kind !== 'SUPPLIER';
  const table = (rows: PeriodRow[], label: (p: string) => string) => (
    <div className="dj-table-wrap">
      <table className="dj-table">
        <thead>
          <tr>
            <th>Dönem</th>
            {buy ? <><th className="num">Alış</th><th className="num">Ödeme</th><th className="num">Dönem sonu borç</th></> : null}
            {sell ? <><th className="num">Satış</th><th className="num">Tahsilat</th><th className="num">Dönem sonu alacak</th></> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.period}>
              <td>{label(r.period)}</td>
              {buy ? <><td className="num"><Money value={r.purchases} /></td><td className="num"><Money value={r.payments} /></td><td className="num"><Money value={r.payableEnd} /></td></> : null}
              {sell ? <><td className="num"><Money value={r.sales} /></td><td className="num"><Money value={r.collections} /></td><td className="num"><Money value={r.receivableEnd} /></td></> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="stack">
      <Card
        title={`Aylık özet · ${year}`}
        subtitle="Alış ve satış kayıt tarihine göre; peşin alışın ödemesi aynı gün ödeme sayılır. Bakiye açılıştan itibaren kümülatiftir."
        actions={
          <div className="row">
            <button type="button" className="dj-btn" data-size="sm" onClick={() => setYear(year - 1)}>‹ {year - 1}</button>
            {year < thisYear ? <button type="button" className="dj-btn" data-size="sm" onClick={() => setYear(year + 1)}>{year + 1} ›</button> : null}
          </div>
        }
      >
        {d.loading && !d.data ? <Loading /> : d.error && !d.data ? <ErrorState error={d.error} onRetry={d.reload} /> : table(d.data!.monthly, monthName)}
      </Card>
      {d.data ? <Card title="Yıllık özet">{table(d.data.yearly, (p) => p)}</Card> : null}
    </div>
  );
}
