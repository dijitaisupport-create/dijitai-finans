'use client';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date, dateTime, DOC_TYPE_LABEL } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Doc { id: string; branch: string; fileName: string; docType: string | null; docTypeSource: string | null; docTypeConfidence: number | null; extracted: null | { date?: string | null; total?: string | null; documentNo?: string | null; suggestedType?: string; suggestedConfidence?: number; source?: string; reviewed?: boolean; rejected?: boolean }; duplicateOfId: string | null; createdAt: string; ocr: string | null; createdBy: string | null; target: string; journalId: string | null }
interface Missing { kind: 'EXPENSE' | 'Z_RAPORU' | 'POS_SLIP'; refId: string; branch: string; date: string | null; amount: string | null; title: string }
interface View { month: string; documents: Doc[]; duplicates: number; missing: Missing[]; ocr: { status: string; count: number; pages: number; cost: string; avgMs: number | null }[] }
const OCR_LABEL: Record<string, string> = { QUEUED: 'Sırada', RUNNING: 'Okunuyor', DONE: 'Okundu', FAILED: 'Okunamadı', SKIPPED: 'Okunmadı' };
const thisMonth = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }).slice(0, 7);

/** Şubelerden gelen belgeler: otomatik tür, okunan alanlar, benzer (olası mükerrer) belge ve eksik belge listesi; belge okuma kullanımı */
export default function BranchDocumentsPage() {
  const meta = useMeta();
  const [month, setMonth] = useState(thisMonth());
  const [branchId, setBranch] = useState('');
  const [type, setType] = useState('');
  const qs = new URLSearchParams({ month, ...(branchId ? { branchId } : {}) }).toString();
  const [busy, setBusy] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const { data, error, loading, reload } = useApi<View>(meta.permissions.includes('documents') ? `/sube-belgeleri?${qs}` : null);
  if (!meta.permissions.includes('documents')) return <><PageHeader title="Şube belgeleri" /><Alert tone="warning" title="Bu sayfa için yetkiniz yok">Belgeleri görmek “Belgeler” iznini gerektirir.</Alert></>;
  const done = data?.ocr.find((o) => o.status === 'DONE');
  const totalOcr = data?.ocr.reduce((s, o) => s + o.count, 0) ?? 0;
  const cost = data?.ocr.reduce((s, o) => s + Number(o.cost), 0) ?? 0;
  const review = async (id: string, action: 'accept' | 'reject') => {
    if (busy) return;
    setBusy(id);
    setReviewError(null);
    try { await api(`/sube-belgeleri/${id}/oneri`, { method: 'POST', json: { action } }); await reload(); }
    catch (e) { setReviewError(e instanceof ApiError ? e.message : 'Kaydedilemedi'); }
    finally { setBusy(null); }
  };
  const pendingReview = data ? data.documents.filter((d) => d.extracted?.source === 'OCR' && !d.extracted.reviewed).length : 0;
  const docs = data ? data.documents.filter((d) => !type || (type === 'DUP' ? d.duplicateOfId : type === 'REVIEW' ? d.extracted?.source === 'OCR' && !d.extracted.reviewed : d.docType === type)) : [];
  return (
    <>
      <PageHeader title="Şube belgeleri" description="Şubelerin yüklediği fiş, fatura, irsaliye, Z raporu, POS slipi ve dekontlar. Tür otomatik önerilir; benzer belgeler ve eksikler işaretlenir." />
      <ProcedureNote>
        <ul>
          <li>Aynı dosya ikinci kez yüklenemez. Farklı fotoğraf ama aynı tür, belge no, toplam ve vergi no ise <strong>benzer belge</strong> olarak işaretlenir ve inceleme kuyruğuna düşer.</li>
          <li>Belge okuma sunucuda yapılır; belge dışarı gönderilmez. PDF dosyaları okunmaz, yalnız saklanır.</li>
          <li><strong>Eksik</strong>: belge sınırının üstündeki belgesiz masraflar; Z toplamı girilip Z raporu, kart toplamı girilip POS slipi yüklenmemiş gün sonları.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()} aria-label="Filtreler">
        <Field label="Ay">{(id) => <input id={id} type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}</Field>
        <Field label="Şube">{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={meta.branches.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm şubeler" /></select>}</Field>
        <Field label="Tür">{(id) => <select id={id} value={type} onChange={(e) => setType(e.target.value)}><option value="">Tüm türler</option><option value="DUP">Yalnız benzer belgeler</option><option value="REVIEW">Kontrol bekleyen okumalar</option>{Object.entries(DOC_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          <div className="dj-dayend-summary" role="list" aria-label="Belge özeti">
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Yüklenen belge</span><span className="dj-kpi-value">{data.documents.length.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">{month}</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Eksik belge</span><span className="dj-kpi-value">{data.missing.length.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">Masraf, Z raporu, POS slipi</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Benzer belge</span><span className="dj-kpi-value">{data.duplicates.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">Olası mükerrer</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Belge okuma</span><span className="dj-kpi-value">{(done?.count ?? 0).toLocaleString('tr-TR')} / {totalOcr.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">{totalOcr ? `Maliyet ${cost.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' })}${done?.avgMs ? ` · ort. ${(done.avgMs / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn` : ''}` : 'Bu ay okuma yok'}</span></div>
          </div>
          {pendingReview ? <Alert tone="info" title={`${pendingReview} belge okumasının kontrolü bekliyor`}>Okunan tür ve tutar yalnız öneridir. Belgeyi açıp öneriyi uygulayın ya da yok sayın; onaylanmadan hiçbir kayıt değişmez.</Alert> : null}
          {reviewError ? <Alert tone="critical" title="Kaydedilemedi">{reviewError}</Alert> : null}
          <Card title="Eksik belgeler" subtitle="Şubeye hatırlatın; belge şube panelinden sonradan eklenebilir.">
            {!data.missing.length ? <EmptyState title="Eksik belge yok" reason="Bu ay belge sınırının üstünde belgesiz masraf veya eksik gün sonu belgesi bulunmadı." /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Tarih</th><th>Şube</th><th>Eksik</th><th className="num">Tutar</th></tr></thead>
                  <tbody>{data.missing.map((m) => <tr key={`${m.kind}-${m.refId}`}><td>{date(m.date)}</td><td>{m.branch}</td><td><StatusBadge tone="warning">{m.kind === 'EXPENSE' ? 'Masraf belgesi' : m.kind === 'Z_RAPORU' ? 'Z raporu' : 'POS slipi'}</StatusBadge> {m.title}</td><td className="num">{m.amount ? <Money value={m.amount} /> : '—'}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </Card>
          <Card title="Yüklenen belgeler" subtitle="Dosya adına tıklayarak belgeyi indirebilirsiniz. Önerilen tür, okunan metindeki anahtar kelimelere dayanır.">
            {!docs.length ? <EmptyState title="Bu filtrede belge yok" reason="Şube personeli masraf girerken veya vardiyada “Belge ekle” ile yüklediğinde burada görünür." /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Yüklenme</th><th>Şube</th><th>Tür</th><th>Belge</th><th>Okuma önerisi</th><th>Durum</th></tr></thead>
                  <tbody>
                    {docs.map((d) => (
                      <tr key={d.id}>
                        <td>{dateTime(d.createdAt)}<br /><span className="dj-small muted">{d.createdBy} · {d.target}</span></td>
                        <td>{d.branch}</td>
                        <td>{DOC_TYPE_LABEL[d.docType ?? 'DIGER']}{d.docTypeSource === 'AUTO' ? <><br /><span className="dj-small muted">önerilen{d.docTypeConfidence !== null ? ` %${d.docTypeConfidence}` : ''}</span></> : null}</td>
                        <td style={{ maxWidth: 220, overflowWrap: 'anywhere' }}><a href={`/api/belgeler/${d.id}/indir`} download>{d.fileName}</a></td>
                        <td className="dj-small">
                          {d.extracted?.source === 'OCR' ? (
                            <div className="stack" style={{ gap: 4 }}>
                              <span>{d.extracted.reviewed ? (d.extracted.rejected ? <StatusBadge tone="neutral">Öneri yok sayıldı</StatusBadge> : <StatusBadge tone="good">Kontrol edildi</StatusBadge>) : <StatusBadge tone="warning">Kontrol edilmedi</StatusBadge>}</span>
                              {!d.extracted.rejected ? <span>Öneri: {DOC_TYPE_LABEL[d.extracted.suggestedType ?? 'DIGER']}{d.extracted.suggestedConfidence !== undefined ? ` %${d.extracted.suggestedConfidence}` : ''}{d.extracted.total ? <> · Toplam <Money value={d.extracted.total} /></> : null}{d.extracted.documentNo ? ` · No ${d.extracted.documentNo}` : ''}{d.extracted.date ? ` · ${date(d.extracted.date)}` : ''}</span> : null}
                              {!d.extracted.reviewed ? (
                                <span className="row" style={{ gap: 6 }}>
                                  <Button size="sm" onClick={() => void review(d.id, 'accept')} disabled={!!busy}>Öneriyi uygula</Button>
                                  <Button size="sm" variant="ghost" onClick={() => void review(d.id, 'reject')} disabled={!!busy}>Yok say</Button>
                                </span>
                              ) : null}
                            </div>
                          ) : <span className="muted">—</span>}
                        </td>
                        <td>{d.duplicateOfId ? <StatusBadge tone="critical">Benzer belge</StatusBadge> : null} <span className="dj-small muted">{d.ocr ? OCR_LABEL[d.ocr] ?? d.ocr : 'Okuma kapalı'}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
