'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, pct } from '@/lib/format';
import { Alert, Button, ErrorState, Loading, Money, StatusBadge, Tone, useConfirm } from '@/components/ui';

type RowStatus = 'MATCH' | 'PARTIAL' | 'OVER' | 'NO_RECEIPT' | 'NOT_INVOICED' | 'NO_QUANTITY';
interface MatchRow { key: string; name: string; unit: string; received: string; invoiced: string | null; quantityDifference: string | null; receiptUnitPrice: string | null; invoiceUnitPrice: string | null; priceChangePct: string | null; priceAlert: boolean; status: RowStatus }
interface MatchView {
  invoice: { id: string; number: string; waybillNo: string | null };
  linked: boolean;
  candidates: { id: string; waybillNo: string; receivedDate: string; open: boolean; lines: number; linked: boolean }[];
  suggested: string[];
  selected?: string[];
  suggestionReason?: string | null;
  analysis: { rows: MatchRow[]; summary: { match: number; partial: number; over: number; noReceipt: number; notInvoiced: number; priceAlerts: number } } | null;
  unitPricePct?: number;
  reason?: string;
}
const ROW: Record<RowStatus, { tone: Tone; label: string }> = {
  MATCH: { tone: 'good', label: 'Uyumlu' },
  PARTIAL: { tone: 'warning', label: 'Eksik faturalandı' },
  OVER: { tone: 'critical', label: 'Teslimden fazla' },
  NO_RECEIPT: { tone: 'warning', label: 'İrsaliyede yok' },
  NOT_INVOICED: { tone: 'neutral', label: 'Faturada yok' },
  NO_QUANTITY: { tone: 'neutral', label: 'Miktar okunamadı' },
};
const q = (v: string | null, unit?: string, sign = false) => {
  if (v === null) return '—';
  const n = Number(v);
  const s = Math.abs(n).toLocaleString('tr-TR', { maximumFractionDigits: 3 });
  return `${sign && n > 0 ? '+' : n < 0 ? '−' : ''}${s}${unit ? ` ${unit}` : ''}`;
};

/** e-Fatura (alış) detayında irsaliye / mal kabulü eşleştirmesi. Para hareketi oluşturmaz; yalnız miktar ve fiyat kontrolü. */
export function ReceiptMatchCard({ eInvoiceId, canImport }: { eInvoiceId: string; canImport: boolean }) {
  const [chosen, setChosen] = useState<string[] | null>(null);
  const path = `/mal-kabul/fatura/${eInvoiceId}${chosen ? `?receiptIds=${chosen.join(',')}` : ''}`;
  const v = useApi<MatchView>(path);
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async (ids: string[]) => {
    await api(`/mal-kabul/fatura/${eInvoiceId}`, { method: 'POST', json: { receiptIds: ids } });
    setChosen(null);
    await v.reload();
  });
  const unlink = useSubmit(async () => {
    await api(`/mal-kabul/fatura/${eInvoiceId}`, { method: 'DELETE' });
    setChosen(null);
    await v.reload();
  });
  if (v.error) return <ErrorState error={v.error} onRetry={v.reload} />;
  if (!v.data) return <Loading label="İrsaliyeler yükleniyor…" />;
  const d = v.data;
  const selected = chosen ?? d.selected ?? d.suggested;
  const toggle = (id: string) => setChosen(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <section className="dj-receipt-match" aria-labelledby={`rm-${eInvoiceId}`}>
      <h3 id={`rm-${eInvoiceId}`} style={{ margin: 0, fontSize: 16 }}>İrsaliye eşleştirmesi</h3>
      {d.reason ? <p className="muted" style={{ margin: 0 }}>{d.reason}</p> : !d.candidates.length ? (
        <p className="muted" style={{ margin: 0 }}>Bu tedarikçinin faturası beklenen mal kabulü yok. Mal teslim alındıysa <Link href="/mal-kabul">Mal kabulü</Link> ekranından girebilirsiniz; eşleştirme isteğe bağlıdır.</p>
      ) : (
        <>
          <p className="muted" style={{ margin: 0 }}>{d.linked ? 'Bu fatura aşağıdaki irsaliyelerle eşleştirildi.' : `Önerilen: ${d.suggestionReason ?? 'açık kabuller'}. Seçimi değiştirebilirsiniz.`} Eşleştirme para hareketi oluşturmaz; teslim alınan miktar ile faturalananı karşılaştırır.</p>
          <ul className="dj-pick-list">
            {d.candidates.map((c) => (
              <li key={c.id}>
                <label>
                  <input type="checkbox" checked={selected.includes(c.id)} disabled={d.linked || !canImport} onChange={() => toggle(c.id)} />
                  <span><Link href={`/mal-kabul/${c.id}`}>{c.waybillNo}</Link> · {date(c.receivedDate)} · {c.lines} satır{c.linked ? ' · eşleşti' : !c.open ? ' · açık miktar yok' : ''}</span>
                </label>
              </li>
            ))}
          </ul>
          {d.analysis && d.analysis.rows.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Ürün</th><th className="num">Teslim</th><th className="num">Faturada</th><th className="num">Fark</th><th className="num">Fiyat</th></tr></thead>
                <tbody>
                  {d.analysis.rows.map((r) => (
                    <tr key={r.key}>
                      <td>{r.name}<div><StatusBadge tone={ROW[r.status].tone}>{ROW[r.status].label}</StatusBadge>{r.priceAlert ? <> <StatusBadge tone="warning">Fiyat farkı</StatusBadge></> : null}</div></td>
                      <td className="num">{q(r.received, r.unit)}</td>
                      <td className="num">{q(r.invoiced, r.unit)}</td>
                      <td className="num">{r.quantityDifference && Number(r.quantityDifference) ? q(r.quantityDifference, r.unit, true) : '—'}</td>
                      <td className="num">{r.priceChangePct === null ? <span className="muted">—</span> : <>{pct(r.priceChangePct)}{r.receiptUnitPrice && r.invoiceUnitPrice ? <div className="muted" style={{ fontSize: 12 }}><Money value={r.receiptUnitPrice} /> → <Money value={r.invoiceUnitPrice} /></div> : null}</>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {d.analysis && d.analysis.summary.priceAlerts ? <Alert tone="warning" title={`${d.analysis.summary.priceAlerts} üründe irsaliye fiyatından %${d.unitPricePct ?? 15} üzeri fark var`}>Tedarikçiyle anlaşılan fiyatı kontrol edin.</Alert> : null}
          {save.error ? <Alert tone="critical" title="Eşleştirilemedi">{save.error.message}</Alert> : null}
          {unlink.error ? <Alert tone="critical" title="Eşleştirme kaldırılamadı">{unlink.error.message}</Alert> : null}
          {canImport ? (
            <div className="row">
              {d.linked ? (
                <Button busy={unlink.busy} onClick={async () => {
                  if (await confirm({ title: 'Eşleştirmeyi kaldır', confirmLabel: 'Kaldır', message: <p style={{ margin: 0 }}>İrsaliyelerdeki faturalanan miktar geri açılır. Fatura kaydı ve gider etkilenmez.</p>, undo: 'Yeniden eşleştirebilirsiniz.' })) void unlink.run();
                }}>Eşleştirmeyi kaldır</Button>
              ) : (
                <Button variant="primary" busy={save.busy} disabled={!selected.length} onClick={() => void save.run(selected)}>Seçili irsaliyelerle eşleştir</Button>
              )}
            </div>
          ) : null}
        </>
      )}
      {confirmEl}
    </section>
  );
}
