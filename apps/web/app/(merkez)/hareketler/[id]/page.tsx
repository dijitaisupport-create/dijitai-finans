'use client';
import Link from 'next/link';
import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime, KIND_LABEL, TYPE_LABEL } from '@/lib/format';
import { Alert, Button, Card, Dialog, ErrorState, Field, Loading, Money, PageHeader, StatusBadge } from '@/components/ui';
import { actName, branchName, bizName, useMeta } from '@/components/shell/meta';
import { DocumentsCard } from '@/components/documents';

interface Detail {
  id: string; type: string; date: string; memo: string | null; createdAt: string; createdBy: string; reversalOfId: string | null; reversedById: string | null; correctionReason: string | null; documentNo?: string | null; waybillNo?: string | null;
  lines: { id: string; kind: string; businessId: string; branchId: string | null; allocation: string | null; activityId: string | null; counterpartyBusinessId: string | null; category: string | null; account: string | null; amount: string }[];
  source: { kind: 'import'; fileName: string; fileSha256: string; sourceLabel: string; rowNumber: number; reference: string | null; batchId: string } | { kind: 'transfer'; transferId: string; verificationStatus: string } | { kind: 'manual' };
  history: { action: string; at: string; by: string }[];
}

export default function JournalDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const meta = useMeta();
  const router = useRouter();
  const { data, error, loading, reload } = useApi<Detail>(`/hareketler/${id}`);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const rev = useSubmit(async () => {
    const r = await api<{ id: string }>(`/hareketler/${id}/ters-kayit`, { method: 'POST', json: { reason } });
    setOpen(false);
    router.push(`/hareketler/${r.id}`);
  });
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;
  const debit = data.lines.filter((l) => Number(l.amount) > 0);
  const canReverse = !data.reversedById && !data.reversalOfId;
  return (
    <>
      <PageHeader
        title={`${TYPE_LABEL[data.type] ?? data.type} · ${date(data.date)}`}
        description={[data.memo, data.documentNo ? `Fatura no ${data.documentNo}` : null, data.waybillNo ? `İrsaliye no ${data.waybillNo}` : null].filter(Boolean).join(' · ') || undefined}
        actions={
          <>
            <Link className="dj-btn" href="/hareketler">← Hareketler</Link>
            {canReverse ? <Button variant="danger" onClick={() => setOpen(true)}>Ters kayıtla düzelt</Button> : null}
          </>
        }
      />
      <div className="stack">
        {data.reversedById ? <Alert tone="info" title="Bu kayıt ters kayıtla düzeltildi" action={<Link href={`/hareketler/${data.reversedById}`}>Düzeltme kaydı →</Link>} /> : null}
        {data.reversalOfId ? <Alert tone="info" title={`Düzeltme kaydı: ${data.correctionReason ?? ''}`} action={<Link href={`/hareketler/${data.reversalOfId}`}>Orijinal kayıt →</Link>} /> : null}
        <Card title="Yevmiye satırları" subtitle="Borç (+) ve alacak (−) satırları her işletme için sıfıra dengelenir.">
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Hesap türü</th><th>Hesap / kalem</th><th>İşletme</th><th>Şube</th><th>Faaliyet</th><th className="num">Borç</th><th className="num">Alacak</th></tr></thead>
              <tbody>
                {data.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{KIND_LABEL[l.kind] ?? l.kind}</td>
                    <td>{l.account ?? l.category ?? '—'}{l.counterpartyBusinessId ? ` (karşı taraf: ${bizName(meta, l.counterpartyBusinessId)})` : ''}</td>
                    <td>{bizName(meta, l.businessId)}</td>
                    <td>{l.branchId ? branchName(meta, l.branchId) : l.allocation === 'UNALLOCATED' ? 'Dağıtılmamış' : 'Merkez'}</td>
                    <td>{l.activityId ? actName(meta, l.activityId) : '—'}</td>
                    <td className="num">{Number(l.amount) > 0 ? <Money value={l.amount} /> : ''}</td>
                    <td className="num">{Number(l.amount) < 0 ? <Money value={String(-Number(l.amount))} /> : ''}</td>
                  </tr>
                ))}
                <tr className="dj-row-total"><td colSpan={5}>Toplam</td><td className="num"><Money value={debit.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0) / 100} /></td><td className="num"><Money value={debit.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0) / 100} /></td></tr>
              </tbody>
            </table>
          </div>
        </Card>
        <div className="grid-2">
          <Card title="Kaynak">
            {data.source.kind === 'import' ? (
              <dl>
                <dt className="muted">Aktarım</dt><dd><Link href={`/aktarim/${data.source.batchId}`}>{data.source.fileName}</Link> ({data.source.sourceLabel})</dd>
                <dt className="muted">Dosya satırı</dt><dd>{data.source.rowNumber}{data.source.reference ? ` · Ref: ${data.source.reference}` : ''}</dd>
                <dt className="muted">Dosya özeti (SHA-256)</dt><dd style={{ overflowWrap: 'anywhere', fontFamily: 'monospace', fontSize: 12 }}>{data.source.fileSha256}</dd>
              </dl>
            ) : data.source.kind === 'transfer' ? (
              <p>Para transferi · <StatusBadge tone={data.source.verificationStatus === 'VERIFIED' ? 'good' : data.source.verificationStatus === 'REJECTED' ? 'critical' : 'warning'}>{data.source.verificationStatus === 'VERIFIED' ? 'Doğrulandı' : data.source.verificationStatus === 'REJECTED' ? 'Reddedildi' : 'Doğrulama bekliyor'}</StatusBadge> <Link href="/transferler">Transferler →</Link></p>
            ) : (
              <p>Elle girildi · {data.createdBy} · {dateTime(data.createdAt)}</p>
            )}
          </Card>
          <Card title="Düzeltme geçmişi">
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {data.history.map((h, i) => <li key={i}>{dateTime(h.at)} · {h.by} · {h.action === 'journal.post' ? 'Kaydedildi' : h.action === 'journal.reverse' ? 'Ters kayıtla düzeltildi' : h.action}</li>)}
            </ul>
          </Card>
        </div>
        <DocumentsCard target={{ journalId: data.id }} />
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title="Ters kayıtla düzelt">
        <p style={{ margin: 0 }}>Bu kayıt silinmez. Aynı tutarlarla ters yönde yeni bir düzeltme kaydı oluşturulur ve iki kayıt birbirine bağlanır. Kilitli dönemde düzeltme yapılamaz.</p>
        <Field label="Düzeltme gerekçesi" hint="En az 5 karakter; denetim kaydına yazılır">{(fid) => <textarea id={fid} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        {rev.error ? <Alert tone="critical" title="Düzeltilemedi">{rev.error.message}</Alert> : null}
        <div className="row">
          <Button variant="danger" busy={rev.busy} disabled={reason.trim().length < 5} onClick={() => void rev.run()}>Ters kaydı oluştur</Button>
          <Button onClick={() => setOpen(false)}>Vazgeç</Button>
        </div>
      </Dialog>
    </>
  );
}
