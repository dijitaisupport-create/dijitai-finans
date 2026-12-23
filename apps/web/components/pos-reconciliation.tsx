'use client';
import { CHANNEL_LABEL } from '@/components/cash-dialogs';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Card, EmptyState, ErrorState, Field, Loading, Money, StatusBadge } from '@/components/ui';

interface Settlement { journalId: string; date: string; bank: string; fromImport: boolean; gross: string; net: string; commission: string; actualRate: string | null; expectedRate: string | null; expectedNet: string | null; difference: string | null; status: 'MATCH' | 'COMMISSION_DIFF' | 'RATE_UNKNOWN' }
interface PosAcc { id: string; name: string; channel?: string; settlementDays?: number | null; lateDays?: number; rate: string | null; cardSales: string; settledGross: string; settledNet: string; commission: string; expectedCommission: string | null; commissionDifference: string | null; unexpected: number; settlements: Settlement[]; pending: string; missing: string; missingDays: string[] }
interface PosRec { range: { from: string; to: string }; today: string; tolerance: string; lateDays: number; accounts: PosAcc[]; totals: { cardSales: string; settledGross: string; settledNet: string; commission: string; pending: string; missing: string; unexpected: number; rateMissing: number } }

const pctTr = (v: string | null) => (v === null ? '—' : `%${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 2 })}`);

/** POS ve banka mutabakatı: brüt satış, bankaya geçen, komisyon, beklenen ve fark; bankaya geçmemiş günler */
export function PosReconciliation() {
  const [month, setMonth] = useState('');
  const qs = month ? `?from=${month}-01&to=${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, '0')}` : '';
  const r = useApi<PosRec>(`/pos/mutabakat${qs}`);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card
      title="POS ve banka mutabakatı"
      subtitle="Kart satışı (brüt), bankaya geçen net, komisyon ve sözleşme oranına göre fark. Oranı girilmemiş POS için fark hesaplanmaz. Banka ekstresi aktarılırken POS geçişleri otomatik eşleşir."
      actions={<Field label="Ay">{(id) => <input id={id} type="month" value={month || r.data?.range.from.slice(0, 7) || ''} max={r.data?.today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />}</Field>}
    >
      {r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : !r.data ? <Loading /> : !r.data.accounts.length ? (
        <EmptyState title="Bekleyen POS hesabı yok" reason="Kartlı satış yapan şube için Banka ve kasa ekranından bekleyen POS hesabı açın." action={<Link className="dj-btn" href="/hesaplar">Banka ve kasa</Link>} />
      ) : (
        <div className="stack">
          <p style={{ margin: 0 }}>
            {date(r.data.range.from)} – {date(r.data.range.to)}: kart satışı <strong><Money value={r.data.totals.cardSales} /></strong>, bankaya geçen brüt <strong><Money value={r.data.totals.settledGross} /></strong>, komisyon <strong><Money value={r.data.totals.commission} /></strong>.
            {' '}{Number(r.data.totals.missing) > 0 ? <StatusBadge tone="critical">Ödeme süresi aşılmış, bankaya geçmemiş <Money value={r.data.totals.missing} /></StatusBadge> : <StatusBadge tone="good">Eksik tahsilat yok</StatusBadge>}
            {' '}{r.data.totals.unexpected ? <StatusBadge tone="warning">{r.data.totals.unexpected} geçişte beklenmeyen komisyon</StatusBadge> : null}
            {' '}{r.data.totals.rateMissing ? <StatusBadge tone="neutral">{r.data.totals.rateMissing} POS hesabında oran girilmedi</StatusBadge> : null}
          </p>
          <div className="dj-table-wrap">
            <table className="dj-table dj-pos-table">
              <thead><tr><th>POS hesabı</th><th className="num">Kart satışı</th><th className="num">Bankaya geçen brüt</th><th className="num">Net giriş</th><th className="num">Komisyon</th><th className="num">Beklenen komisyon</th><th className="num">Fark</th><th className="num">Bekleyen</th><th>Durum</th></tr></thead>
              <tbody>
                {r.data.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <button type="button" className="dj-linklike" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{a.name}</button>{a.channel && a.channel !== 'CARD' ? <div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>{CHANNEL_LABEL[a.channel]} · {a.lateDays} günden eski alacak gecikmiş sayılır</div> : null}
                      <div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>Oran {a.rate ? pctTr(a.rate) : 'girilmedi'} · {a.settlements.length} geçiş</div>
                    </td>
                    <td className="num"><Money value={a.cardSales} /></td>
                    <td className="num"><Money value={a.settledGross} /></td>
                    <td className="num"><Money value={a.settledNet} /></td>
                    <td className="num"><Money value={a.commission} /></td>
                    <td className="num">{a.expectedCommission === null ? <span className="muted">Oran yok</span> : <Money value={a.expectedCommission} />}</td>
                    <td className="num">{a.commissionDifference === null ? <span className="muted">—</span> : <Money value={a.commissionDifference} sign />}</td>
                    <td className="num"><Money value={a.pending} /></td>
                    <td>
                      {Number(a.missing) > 0 ? <StatusBadge tone="critical">Eksik tahsilat <Money value={a.missing} /></StatusBadge> : null}{' '}
                      {a.unexpected ? <StatusBadge tone="warning">{a.unexpected} komisyon farkı</StatusBadge> : null}
                      {!Number(a.missing) && !a.unexpected ? (a.rate ? <StatusBadge tone="good">Uyumlu</StatusBadge> : <StatusBadge tone="neutral">Oran girilmedi, komisyon kontrol edilmedi</StatusBadge>) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {open ? (() => {
            const a = r.data.accounts.find((x) => x.id === open)!;
            return (
              <div className="stack">
                <h3 style={{ margin: 0, fontSize: 'var(--dj-text-md, 16px)' }}>{a.name}: geçişler</h3>
                {a.missingDays.length ? <p style={{ margin: 0 }}>Bankaya geçmemiş satış günleri: {a.missingDays.map(date).join(', ')}. Banka ekstresini aktarın veya geçişi Gün sonu ekranından girin.</p> : null}
                {a.settlements.length ? (
                  <div className="dj-table-wrap">
                    <table className="dj-table dj-pos-table">
                      <thead><tr><th>Tarih</th><th>Banka</th><th className="num">Brüt</th><th className="num">Net</th><th className="num">Komisyon</th><th className="num">Oran</th><th className="num">Beklenen net</th><th className="num">Fark</th><th>Durum</th></tr></thead>
                      <tbody>
                        {a.settlements.map((s) => (
                          <tr key={s.journalId}>
                            <td><Link href={`/hareketler/${s.journalId}`}>{date(s.date)}</Link><div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>{s.fromImport ? 'Ekstreden' : 'Elle'}</div></td>
                            <td>{s.bank}</td>
                            <td className="num"><Money value={s.gross} /></td>
                            <td className="num"><Money value={s.net} /></td>
                            <td className="num"><Money value={s.commission} /></td>
                            <td className="num">{pctTr(s.actualRate)}</td>
                            <td className="num">{s.expectedNet ? <Money value={s.expectedNet} /> : <span className="muted">—</span>}</td>
                            <td className="num">{s.difference ? <Money value={s.difference} sign /> : <span className="muted">—</span>}</td>
                            <td>{s.status === 'MATCH' ? <StatusBadge tone="good">Uyumlu</StatusBadge> : s.status === 'COMMISSION_DIFF' ? <StatusBadge tone="warning">Komisyon farkı</StatusBadge> : <StatusBadge tone="neutral">Oran yok</StatusBadge>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <p className="muted" style={{ margin: 0 }}>Bu dönemde geçiş yok.</p>}
              </div>
            );
          })() : null}
        </div>
      )}
    </Card>
  );
}
