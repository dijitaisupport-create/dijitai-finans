'use client';
import { FormEvent, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Doc {
  id: string; kind: string; kindLabel: string; fileName: string; mimeType: string; size: number; note: string | null; createdAt: string; createdBy: string | null;
  removed: { at: string; by: string | null; reason: string | null } | null;
}

const KINDS = [
  { value: 'INVOICE', label: 'Fatura' },
  { value: 'RECEIPT', label: 'Dekont / makbuz' },
  { value: 'CONTRACT', label: 'Sözleşme' },
  { value: 'OTHER', label: 'Diğer' },
];

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} MB` : `${Math.max(1, Math.round(n / 1024)).toLocaleString('tr-TR')} KB`);

/**
 * Bir kayda (hareket, e-Fatura veya kira sözleşmesi) bağlı belgeler.
 * Belge izni olmayan kullanıcıya liste hiç istenmez; yalnız izin gerektiği söylenir.
 */
export function DocumentsCard({ target, defaultKind = 'RECEIPT' }: { target: { journalId?: string; eInvoiceId?: string; leaseId?: string }; defaultKind?: string }) {
  const meta = useMeta();
  const allowed = meta.role === 'CENTER_ADMIN' || meta.permissions.includes('documents');
  if (!allowed) {
    return (
      <Card title="Belgeler">
        <p className="muted" style={{ margin: 0 }}>Belge ve dekontları görmek için “Belgeler” izni gerekir. İzni merkez yöneticisi Kullanıcılar ekranından verir.</p>
      </Card>
    );
  }
  return <DocumentsInner target={target} defaultKind={defaultKind} />;
}

function DocumentsInner({ target, defaultKind }: { target: { journalId?: string; eInvoiceId?: string; leaseId?: string }; defaultKind: string }) {
  const qs = new URLSearchParams(Object.entries(target).filter(([, v]) => v) as [string, string][]).toString();
  const { data, error, loading, reload } = useApi<Doc[]>(`/belgeler?${qs}`);
  const [kind, setKind] = useState(defaultKind);
  const [note, setNote] = useState('');
  const [fileName, setFileName] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [removing, setRemoving] = useState<Doc | null>(null);
  const [reason, setReason] = useState('');

  const up = useSubmit(async () => {
    const f = fileRef.current?.files?.[0];
    if (!f) throw new ApiError(400, 'FILE', 'Dosya seçin');
    if (f.size > 10 * 1024 * 1024) throw new ApiError(400, 'FILE_TOO_LARGE', 'Dosya en fazla 10 MB olabilir');
    const fd = new FormData();
    for (const [k, v] of Object.entries(target)) if (v) fd.append(k, v);
    fd.append('kind', kind);
    if (note.trim()) fd.append('note', note.trim());
    fd.append('file', f);
    const res = await fetch('/api/belgeler', { method: 'POST', body: fd, credentials: 'same-origin' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, body.code, Array.isArray(body.message) ? body.message.join(', ') : body.message, body.details);
    if (fileRef.current) fileRef.current.value = '';
    setFileName('');
    setNote('');
    await reload();
  });
  const rm = useSubmit(async () => {
    if (!removing) return;
    await api(`/belgeler/${removing.id}/kaldir`, { method: 'POST', json: { reason } });
    setRemoving(null);
    setReason('');
    await reload();
  });

  const active = data?.filter((d) => !d.removed) ?? [];
  const removed = data?.filter((d) => d.removed) ?? [];
  return (
    <Card title="Belgeler" subtitle="Fatura, dekont veya sözleşme. PDF, JPEG, PNG ya da WEBP; en fazla 10 MB.">
      <div className="stack">
        {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : active.length === 0 ? (
          <EmptyState title="Bu kayda bağlı belge yok" reason="Kaynak belge eklenene kadar kayıt eksik belge listesinde görünür." />
        ) : (
          <ul className="dj-doc-list">
            {active.map((d) => (
              <li key={d.id}>
                <div>
                  <a href={`/api/belgeler/${d.id}/indir`} download>{d.fileName}</a>
                  <div className="muted" style={{ fontSize: 13 }}>{d.kindLabel} · {size(d.size)} · {d.createdBy ?? '—'} · {dateTime(d.createdAt)}{d.note ? ` · ${d.note}` : ''}</div>
                </div>
                <Button size="sm" onClick={() => { setRemoving(d); setReason(''); }} aria-label={`${d.fileName} belgesini kaldır`}>Kaldır</Button>
              </li>
            ))}
          </ul>
        )}
        {removed.length ? (
          <details>
            <summary className="muted">Kaldırılan belgeler ({removed.length})</summary>
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {removed.map((d) => <li key={d.id}><StatusBadge tone="neutral">Kaldırıldı</StatusBadge> {d.fileName} · {d.removed!.by ?? '—'} · {dateTime(d.removed!.at)} · {d.removed!.reason}</li>)}
            </ul>
          </details>
        ) : null}
        <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void up.run(); }}>
          <div className="grid-2">
            <Field label="Belge türü">{(id) => (
              <select id={id} value={kind} onChange={(e) => setKind(e.target.value)}>
                {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            )}</Field>
            <Field label="Dosya">{(id) => <input id={id} ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFileName(e.target.files?.[0]?.name ?? '')} />}</Field>
          </div>
          <Field label="Not" optional>{(id) => <input id={id} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />}</Field>
          {up.error ? <Alert tone="critical" title="Belge eklenemedi">{up.error.code === 'DUPLICATE_DOCUMENT' ? 'Aynı dosya bu kayda zaten eklenmiş.' : up.error.message}</Alert> : null}
          <div className="row"><Button type="submit" variant="primary" busy={up.busy} disabled={!fileName}>Belgeyi ekle</Button></div>
        </form>
      </div>
      <Dialog open={!!removing} onClose={() => setRemoving(null)} title="Belgeyi kaldır">
        <p style={{ margin: 0 }}>Belge silinmez; kaldırıldı olarak işaretlenir, indirilemez ve gerekçesiyle denetim kaydında kalır. Kayıt yeniden eksik belge listesine düşebilir.</p>
        <Field label="Kaldırma gerekçesi" hint="En az 5 karakter">{(fid) => <textarea id={fid} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
        {rm.error ? <Alert tone="critical" title="Kaldırılamadı">{rm.error.message}</Alert> : null}
        <div className="row">
          <Button variant="danger" busy={rm.busy} disabled={reason.trim().length < 5} onClick={() => void rm.run()}>Belgeyi kaldır</Button>
          <Button onClick={() => setRemoving(null)}>Vazgeç</Button>
        </div>
      </Dialog>
    </Card>
  );
}
