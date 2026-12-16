'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, ErrorState, Field, Loading, Money, PageHeader, StatusBadge, useConfirm } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';
import { RECEIPT_STATUS, ReceiptStatus } from '@/components/receipt-status';

interface Line { id: string; lineNo: number; name: string; unit: string | null; quantity: string; unitPrice: string | null; returned: string; invoiced: string; open: string; invoices: { number: string; quantity: string }[] }
interface Detail {
  id: string; businessId: string; branchId: string | null; warehouseId: string | null; counterpartyId: string; counterparty: string;
  waybillNo: string; waybillDate: string; receivedDate: string; source: 'MANUAL' | 'DEPO_OPERASYON'; externalRef: string | null; note: string | null;
  cancelled: { at: string; reason: string } | null; status: ReceiptStatus; lines: Line[];
  returns: { id: string; waybillNo: string; date: string; cancelled: boolean }[];
  invoices: { id: string; number: string; issueDate: string }[];
}
const q = (v: string, unit?: string | null) => `${Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`;

export default function GoodsReceiptDetailPage() {
  const { id } = useParams<{ id: string }>();
  const meta = useMeta();
  const d = useApi<Detail>(`/mal-kabul/${id}`);
  const [returning, setReturning] = useState(false);
  const [confirmEl, confirm] = useConfirm();
  const [reason, setReason] = useState('');
  const cancel = useSubmit(async (why: string) => {
    await api(`/mal-kabul/${id}/iptal`, { method: 'POST', json: { reason: why } });
    await d.reload();
  });
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  const r = d.data;
  const canImport = meta.permissions.includes('import');
  const canApprove = meta.permissions.includes('approve');
  const hasOpen = r.lines.some((l) => Number(l.open) > 0);
  const hasReturnable = r.lines.some((l) => Number(l.quantity) - Number(l.returned) - Number(l.invoiced) > 0);
  const st = RECEIPT_STATUS[r.status];
  return (
    <>
      <PageHeader
        title={`İrsaliye ${r.waybillNo}`}
        description={<>{r.counterparty} · teslim {date(r.receivedDate)} · <Link href="/mal-kabul">Mal kabulü listesine dön</Link></>}
        actions={!r.cancelled && canImport && hasReturnable ? <Button onClick={() => setReturning(true)}>İade kaydet</Button> : undefined}
      />
      <div className="stack">
      <Card title="Kabul bilgisi" actions={<StatusBadge tone={st.tone}>{st.label}</StatusBadge>}>
        <dl className="dj-dl">
          <dt>Tedarikçi</dt><dd><Link href={`/cariler/${r.counterpartyId}?businessId=${r.businessId}`}>{r.counterparty}</Link></dd>
          <dt>İşletme</dt><dd>{bizName(meta, r.businessId)} · {branchName(meta, r.branchId)}</dd>
          <dt>İrsaliye</dt><dd>{r.waybillNo} · {date(r.waybillDate)}</dd>
          <dt>Teslim</dt><dd>{date(r.receivedDate)}</dd>
          <dt>Kaynak</dt><dd>{r.source === 'DEPO_OPERASYON' ? `Depo Operasyon${r.externalRef ? ` (${r.externalRef})` : ''}` : 'Elle girildi'}</dd>
          {r.note ? <><dt>Not</dt><dd>{r.note}</dd></> : null}
          <dt>Faturalar</dt><dd>{r.invoices.length ? r.invoices.map((i, n) => <span key={i.id}>{n ? ', ' : ''}<Link href={`/e-fatura?fatura=${i.id}`}>{i.number}</Link> ({date(i.issueDate)})</span>) : <span className="muted">Henüz eşleşen fatura yok. Fatura gelince e-Fatura ekranında “İrsaliye eşleştirmesi” bölümünden bağlayın.</span>}</dd>
          {r.returns.length ? <><dt>İadeler</dt><dd>{r.returns.map((x, n) => <span key={x.id}>{n ? ', ' : ''}<Link href={`/mal-kabul/${x.id}`}>{x.waybillNo}</Link> ({date(x.date)}){x.cancelled ? ' iptal' : ''}</span>)}</dd></> : null}
        </dl>
        {r.cancelled ? <Alert tone="info" title="Bu kabul iptal edildi">{r.cancelled.reason}</Alert> : null}
        {!r.cancelled && canApprove && !r.invoices.length ? (
          <details className="dj-advanced">
            <summary>Kabulü iptal et</summary>
            <form className="dj-form" onSubmit={async (e: FormEvent) => {
              e.preventDefault();
              const ok = await confirm({ title: 'Mal kabulünü iptal et', confirmLabel: 'İptal et', danger: true, message: <p style={{ margin: 0 }}>Kayıt silinmez; iptal edildi olarak işaretlenir{r.warehouseId ? ' ve depoya giren miktar ters hareketle düşülür' : ''}. Para hareketi yoktur.</p>, undo: 'İptal geri alınamaz; gerekirse kabulü yeniden girin.' });
              if (ok) void cancel.run(reason.trim());
            }}>
              <Field label="Gerekçe" hint="ör. yanlış tedarikçiye girildi">{(fid) => <input id={fid} value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={300} required />}</Field>
              {cancel.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="İptal edilemedi">{cancel.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button type="submit" busy={cancel.busy} disabled={reason.trim().length < 5}>Kabulü iptal et</Button></div>
            </form>
          </details>
        ) : null}
      </Card>
      <Card title="Satırlar" subtitle="Açık miktar: teslim alınan − iade − faturalanan. Açık miktar kalmayınca kabul faturalanmış sayılır.">
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead><tr><th>Ürün</th><th className="num">Teslim</th><th className="num">İade</th><th className="num">Faturalanan</th><th className="num">Açık</th><th className="num">Birim fiyat</th></tr></thead>
            <tbody>
              {r.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.name}{l.invoices.length ? <div className="muted" style={{ fontSize: 12 }}>{l.invoices.map((i) => `${i.number}: ${q(i.quantity, l.unit)}`).join(' · ')}</div> : null}</td>
                  <td className="num">{q(l.quantity, l.unit)}</td>
                  <td className="num">{Number(l.returned) ? q(l.returned, l.unit) : '—'}</td>
                  <td className="num">{Number(l.invoiced) ? q(l.invoiced, l.unit) : '—'}</td>
                  <td className="num">{Number(l.open) ? <strong>{q(l.open, l.unit)}</strong> : '—'}</td>
                  <td className="num">{l.unitPrice ? <Money value={l.unitPrice} /> : <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {!hasOpen && !r.cancelled ? <p className="muted" style={{ margin: 0 }}>Bu irsaliyede faturası beklenen miktar kalmadı.</p> : null}
      </div>
      <Dialog open={returning} onClose={() => setReturning(false)} title="İade kaydet">
        {returning ? <ReturnForm r={r} onDone={async () => { setReturning(false); await d.reload(); }} onClose={() => setReturning(false)} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

function ReturnForm({ r, onDone, onClose }: { r: Detail; onDone: () => Promise<void>; onClose: () => void }) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const [waybillNo, setWaybillNo] = useState('');
  const [dt, setDt] = useState(today);
  const [qty, setQty] = useState<Record<string, string>>({});
  const returnable = r.lines.map((l) => ({ ...l, max: Number(l.quantity) - Number(l.returned) - Number(l.invoiced) })).filter((l) => l.max > 0);
  const chosen = returnable.filter((l) => qty[l.id]?.trim());
  const save = useSubmit(async () => {
    await api(`/mal-kabul/${r.id}/iade`, { method: 'POST', json: { waybillNo: waybillNo.trim(), date: dt, lines: chosen.map((l) => ({ lineId: l.id, quantity: qty[l.id].trim() })) } });
    await onDone();
  });
  return (
    <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ margin: 0 }}>Faturalanmamış miktar iade edilebilir. Faturası gelmiş mal için tedarikçiden iade faturası istenir.</p>
      <div className="dj-form">
        <Field label="İade irsaliye no">{(id) => <input id={id} value={waybillNo} onChange={(e) => setWaybillNo(e.target.value)} maxLength={60} required />}</Field>
        <Field label="İade tarihi">{(id) => <input id={id} type="date" value={dt} max={today} onChange={(e) => setDt(e.target.value)} required />}</Field>
        {returnable.map((l) => (
          <Field key={l.id} label={l.name} optional hint={`En çok ${q(String(l.max), l.unit)}`}>{(id) => <input id={id} inputMode="decimal" value={qty[l.id] ?? ''} onChange={(e) => setQty((s) => ({ ...s, [l.id]: e.target.value }))} placeholder="0" />}</Field>
        ))}
      </div>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button type="button" onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" busy={save.busy} disabled={!waybillNo.trim() || !chosen.length}>İadeyi kaydet</Button></div>
    </form>
  );
}
