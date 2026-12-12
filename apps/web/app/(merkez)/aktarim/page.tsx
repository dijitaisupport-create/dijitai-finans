'use client';
import Link from 'next/link';
import { FormEvent, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi, useSubmit } from '@/lib/hooks';
import { api, ApiError } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, PageHeader, SelectOptions, StatusBadge, ProcedureNote, useConfirm } from '@/components/ui';
import { accName, useMeta } from '@/components/shell/meta';

interface Template { id: string; name: string; sourceLabel: string; headers: string[]; headerRow: number; createdAt: string; createdBy: string | null }
interface Batch { id: string; fileName: string; sourceLabel: string; status: string; rowCount: number; validCount: number; errorCount: number; duplicateCount: number; postedCount: number; createdAt: string; moneyAccountId: string }

export default function ImportsPage() {
  const meta = useMeta();
  const router = useRouter();
  const list = useApi<Batch[]>('/aktarim');
  const templates = useApi<Template[]>('/aktarim/sablonlar');
  const [templateId, setTemplate] = useState('');
  const [sheet, setSheet] = useState('');
  const [headerRow, setHeaderRow] = useState('');
  const [confirmEl, confirm] = useConfirm();
  const del = useSubmit(async (t: Template) => {
    await api(`/aktarim/sablonlar/${t.id}`, { method: 'DELETE' });
    if (templateId === t.id) setTemplate('');
    await templates.reload();
  });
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
    if (templateId) fd.append('templateId', templateId);
    if (sheet.trim()) fd.append('sheet', sheet.trim());
    if (headerRow.trim()) fd.append('headerRow', headerRow.trim());
    fd.append('file', f);
    const res = await fetch('/api/aktarim/onizleme', { method: 'POST', body: fd, credentials: 'same-origin' });
    const body = await res.json();
    if (!res.ok) throw new ApiError(res.status, body.code, body.message, body.details);
    const qs = new URLSearchParams();
    if (body.previouslyImported) qs.set('onceki', '1');
    if (body.template?.automatic) qs.set('sablon', 'otomatik');
    router.push(`/aktarim/${body.id}${qs.size ? `?${qs}` : ''}`);
  });
  return (
    <>
      <PageHeader title="Veri aktarımı (CSV / Excel)" description="Banka ekstresi, kasa defteri, Luca veya Genresman dışa aktarımları salt okunur olarak alınır. Yükle → sütunları eşle → ön izle → onayla. Aynı dosya veya örtüşen dönem tekrar gelirse mükerrer hareket oluşmaz." />
      <ProcedureNote>
        <ol>
          <li>Kaynak programdan (banka, Luca, Genresman, kasa defteri) dönemi kapsayan CSV veya Excel dosyasını alın.</li>
          <li>Dosyayı ve işleneceği banka/kasa hesabını seçip ön izlemeyi açın. Sistem başlık satırını bulur ve sütunları önerir; tarih ve tutar sütunları zorunludur.</li>
          <li>Aynı kaynaktan düzenli dosya geliyorsa eşlemeyi ön izleme ekranında <strong>şablon olarak kaydedin</strong>. Başlıkları aynı olan sonraki dosyalarda şablon kendiliğinden uygulanır.</li>
          <li>Dosyada cari (müşteri/tedarikçi) adı sütunu varsa, adı Cariler listesindekiyle birebir aynı olan satırlar o cariye bağlanır. Benzer adlar kendiliğinden birleştirilmez.</li>
          <li>Hatalı satırlar nedeniyle listelenir ve aktarılmaz. Daha önce işlenmiş satırlar “mükerrer” olarak atlanır.</li>
          <li>Onayladığınızda geçerli satırlar kesin hareket olur. Yanlış satır silinmez, ters kayıtla düzeltilir.</li>
        </ol>
      </ProcedureNote>
      <div className="stack">
        <Card title="Dosya yükle" subtitle="Desteklenen: .csv (; , veya sekme ayraçlı, UTF-8) ve .xlsx. Başlıktan önceki unvan/hesap satırları atlanır. En fazla 10 MB / 20.000 satır.">
          {!canImport ? <Alert tone="warning" title="Aktarım izniniz yok">Aktarım için merkez yöneticisinden “içe aktarma” izni isteyin.</Alert> : (
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void up.run(); }}>
              <Field label="Hesap" hint="Satırlar bu banka/kasa hesabının hareketi olarak işlenir">
                {(id) => <select id={id} value={accountId} onChange={(e) => setAccount(e.target.value)} required><SelectOptions items={meta.accounts.filter((a) => a.kind === 'BANK' || a.kind === 'CASH')} placeholder="Hesap seçin" /></select>}
              </Field>
              <Field label="Kaynak türü">
                {(id) => <select id={id} value={source} onChange={(e) => setSource(e.target.value)}>{['Banka ekstresi', 'Kasa defteri', 'Luca dışa aktarımı', 'Genresman dışa aktarımı', 'e-Fatura listesi', 'Diğer'].map((s) => <option key={s}>{s}</option>)}</select>}
              </Field>
              <Field label="Aktarım şablonu" optional hint="Boş bırakırsanız başlıkları aynı olan kayıtlı şablon kendiliğinden uygulanır">
                {(id) => <select id={id} value={templateId} onChange={(e) => setTemplate(e.target.value)}><option value="">Otomatik (başlıklara göre)</option>{(templates.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
              </Field>
              <Field label="Dosya">{(id) => <input id={id} ref={fileRef} type="file" accept=".csv,.xlsx,text/csv" required style={{ paddingTop: 10 }} />}</Field>
              <details className="dj-advanced" style={{ gridColumn: '1 / -1' }}>
                <summary>Gelişmiş: Excel sayfası ve başlık satırı</summary>
                <div className="dj-form" style={{ marginTop: 12 }}>
                  <Field label="Excel sayfa adı" optional hint="Boşsa veri içeren ilk sayfa okunur">{(id) => <input id={id} value={sheet} onChange={(e) => setSheet(e.target.value)} maxLength={100} placeholder="ör. Hesap Hareketleri" />}</Field>
                  <Field label="Başlık satırı" optional hint="Boşsa otomatik bulunur (dosyadaki satır numarası)">{(id) => <input id={id} value={headerRow} onChange={(e) => setHeaderRow(e.target.value.replace(/\D/g, ''))} inputMode="numeric" maxLength={2} placeholder="ör. 5" />}</Field>
                </div>
              </details>
              {up.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Dosya okunamadı">{up.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={up.busy} disabled={!accountId}>Yükle ve ön izle</Button></div>
            </form>
          )}
        </Card>
        <Card title="Kayıtlı aktarım şablonları" subtitle="Ön izleme ekranında “Şablon olarak kaydet” ile oluşturulur. Şablonu silmek geçmiş aktarımları etkilemez.">
          <ErrorState error={templates.error ?? del.error} onRetry={templates.reload} />
          {templates.data && !templates.data.length ? <EmptyState title="Henüz şablon yok" reason="Bir dosyayı yükleyip sütunları eşledikten sonra ön izleme ekranından şablon olarak kaydedin." /> : null}
          {templates.data?.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Şablon</th><th>Kaynak</th><th>Sütunlar</th><th>Kaydeden</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                <tbody>
                  {templates.data.map((t) => (
                    <tr key={t.id}>
                      <td>{t.name}</td>
                      <td>{t.sourceLabel}</td>
                      <td className="muted">{t.headers.slice(0, 5).join(', ')}{t.headers.length > 5 ? ` +${t.headers.length - 5}` : ''}{t.headerRow > 1 ? ` · başlık ${t.headerRow}. satır` : ''}</td>
                      <td>{t.createdBy ?? '—'} <span className="muted">· {dateTime(t.createdAt)}</span></td>
                      <td>{canImport ? <Button size="sm" variant="ghost" onClick={async () => {
                        if (await confirm({ title: 'Şablonu sil', confirmLabel: 'Şablonu sil', danger: true, message: <p style={{ margin: 0 }}><strong>{t.name}</strong> şablonu silinecek.</p>, undo: 'Geçmiş aktarımlar ve hareketler değişmez. Gerekirse bir dosyayı yükleyip şablonu yeniden kaydedebilirsiniz.' })) void del.run(t);
                      }}>Şablonu sil</Button> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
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
      {confirmEl}
    </>
  );
}
