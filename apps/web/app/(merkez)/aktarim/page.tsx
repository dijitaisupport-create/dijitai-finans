'use client';
import Link from 'next/link';
import { FormEvent, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi, useSubmit } from '@/lib/hooks';
import { ApiError } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, PageHeader, SelectOptions, StatusBadge, ProcedureNote } from '@/components/ui';
import { accName, useMeta } from '@/components/shell/meta';

interface Batch { id: string; fileName: string; sourceLabel: string; status: string; rowCount: number; validCount: number; errorCount: number; duplicateCount: number; postedCount: number; createdAt: string; moneyAccountId: string }

export default function ImportsPage() {
  const meta = useMeta();
  const router = useRouter();
  const list = useApi<Batch[]>('/aktarim');
  const [accountId, setAccount] = useState('');
  const [source, setSource] = useState('Banka ekstresi');
  const fileRef = useRef<HTMLInputElement>(null);
  const canImport = meta.permissions.includes('import');
  const up = useSubmit(async () => {
    const f = fileRef.current?.files?.[0];
    if (!f) throw new ApiError(400, 'FILE', 'Dosya seçin');
    const fd = new FormData();
    fd.append('accountId', accountId);
    fd.append('sourceLabel', source);
    fd.append('file', f);
    const res = await fetch('/api/aktarim/onizleme', { method: 'POST', body: fd, credentials: 'same-origin' });
    const body = await res.json();
    if (!res.ok) throw new ApiError(res.status, body.code, body.message, body.details);
    router.push(`/aktarim/${body.id}${body.previouslyImported ? '?onceki=1' : ''}`);
  });
  return (
    <>
      <PageHeader title="Veri aktarımı (CSV / Excel)" description="Banka ekstresi, kasa defteri, Luca veya Genresman dışa aktarımları salt okunur olarak alınır. Yükle → sütunları eşle → ön izle → onayla. Aynı dosya veya örtüşen dönem tekrar gelirse mükerrer hareket oluşmaz." />
      <ProcedureNote>
        <ol>
          <li>Kaynak programdan (banka, Luca, Genresman, kasa defteri) dönemi kapsayan CSV veya Excel dosyasını alın.</li>
          <li>Dosyayı ve işleneceği banka/kasa hesabını seçip ön izlemeyi açın. Sistem sütunları önerir; tarih ve tutar sütunları zorunludur.</li>
          <li>Hatalı satırlar nedeniyle listelenir ve aktarılmaz. Daha önce işlenmiş satırlar “mükerrer” olarak atlanır.</li>
          <li>Onayladığınızda geçerli satırlar kesin hareket olur. Yanlış satır silinmez, ters kayıtla düzeltilir.</li>
        </ol>
      </ProcedureNote>
      <div className="stack">
        <Card title="Dosya yükle" subtitle="Desteklenen: .csv (; veya , ayraçlı, UTF-8) ve .xlsx (ilk sayfa, ilk satır başlık). En fazla 10 MB / 20.000 satır.">
          {!canImport ? <Alert tone="warning" title="Aktarım izniniz yok">Aktarım için merkez yöneticisinden “içe aktarma” izni isteyin.</Alert> : (
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void up.run(); }}>
              <Field label="Hesap" hint="Satırlar bu banka/kasa hesabının hareketi olarak işlenir">
                {(id) => <select id={id} value={accountId} onChange={(e) => setAccount(e.target.value)} required><SelectOptions items={meta.accounts.filter((a) => a.kind === 'BANK' || a.kind === 'CASH')} placeholder="Hesap seçin" /></select>}
              </Field>
              <Field label="Kaynak türü">
                {(id) => <select id={id} value={source} onChange={(e) => setSource(e.target.value)}>{['Banka ekstresi', 'Kasa defteri', 'Luca dışa aktarımı', 'Genresman dışa aktarımı', 'e-Fatura listesi', 'Diğer'].map((s) => <option key={s}>{s}</option>)}</select>}
              </Field>
              <Field label="Dosya">{(id) => <input id={id} ref={fileRef} type="file" accept=".csv,.xlsx,text/csv" required style={{ paddingTop: 10 }} />}</Field>
              {up.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Dosya okunamadı">{up.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={up.busy} disabled={!accountId}>Yükle ve ön izle</Button></div>
            </form>
          )}
        </Card>
        <Card title="Aktarım geçmişi">
          <ErrorState error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && !list.data.length ? <EmptyState title="Henüz aktarım yok" reason="İlk dosyanızı yukarıdan yükleyin. Gerçek ekstre yoksa sentetik örnek dosyayla deneyebilirsiniz (docs/ornek-dosyalar)." /> : null}
          {list.data?.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Dosya</th><th>Hesap</th><th>Durum</th><th className="num">Satır</th><th className="num">İşlenen</th><th className="num">Mükerrer</th><th className="num">Hatalı</th><th>Yükleme</th></tr></thead>
                <tbody>
                  {list.data.map((b) => (
                    <tr key={b.id}>
                      <td><Link href={`/aktarim/${b.id}`}>{b.fileName}</Link> <span className="muted">· {b.sourceLabel}</span></td>
                      <td>{accName(meta, b.moneyAccountId)}</td>
                      <td><StatusBadge tone={b.status === 'COMMITTED' ? 'good' : b.status === 'CANCELLED' ? 'neutral' : 'info'}>{b.status === 'COMMITTED' ? 'Aktarıldı' : b.status === 'CANCELLED' ? 'İptal edildi' : 'Ön izlemede'}</StatusBadge></td>
                      <td className="num">{b.rowCount}</td>
                      <td className="num">{b.postedCount}</td>
                      <td className="num">{b.duplicateCount}</td>
                      <td className="num">{b.errorCount}</td>
                      <td>{dateTime(b.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
      </div>
    </>
  );
}
