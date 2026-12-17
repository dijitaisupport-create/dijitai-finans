'use client';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { DocPicker } from '@/components/doc-picker';
import { ValidationTable, type Validation } from '@/components/receipt-read';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, StatusBadge } from '@/components/ui';

const KINDS = [
  { value: '', label: 'Otomatik tanı' },
  { value: 'FIS', label: 'Fiş' },
  { value: 'FATURA', label: 'Fatura' },
  { value: 'Z_RAPORU', label: 'Z raporu' },
  { value: 'POS_SLIP', label: 'POS gün sonu' },
  { value: 'IRSALIYE', label: 'İrsaliye' },
] as const;
interface Status {
  enabled: boolean; stopped: boolean; liveOcr: boolean;
  control: { stopped: boolean; reason: string | null; stoppedAt: string | null; reading: boolean; mode: string };
  limits: { maxBytes: number; maxPixels: number; timeoutMs: number; maxRssMb: number; maxPdfPages: number };
  failures: { createdAt: string; status: string; error: string | null; attempts: number; durationMs: number | null; peakRssMb: number | null; prepMethod: string | null }[];
  recent: { n: number; maxRssMb: number | null; maxMs: number | null };
}
interface Result {
  sourceKind: 'image' | 'heic' | 'pdf'; kind: string; kindLabel: string; kindGuess: { type: string; confidence: number; reasons: string[] };
  text: string; engineConf: number | null; processedImage: string | null;
  prep: { method: string; steps: string[]; quality: { warnings: string[]; ok: boolean } } | null;
  validation: Validation; receiptLines: { name: string; quantity: string | null; total: string; vatRate: number | null }[];
  suggestions: { category: { name: string | null; confidence: number; reason: string } | null; counterparty: { name: string | null; confidence: number; reason: string } | null };
  durationMs: number; ocrMs: number | null; peakRssMb: number | null;
}
interface Report { note: string; total: { runs: number; checked: number; correct: number }; byKind: { kind: string; label: string; runs: number; checked: number; correct: number; pct: number | null; medianMs: number | null; maxRssMb: number | null }[]; byField: { key: string; label: string; checked: number; correct: number; misread: number; missed: number; pct: number | null }[] }
const sec = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn`);

/** Ayarlar › Sistem › Belge Okuma ve OCR Test Merkezi (yalnız merkez yöneticisi). Hiçbir finansal kayıt oluşturmaz. */
export default function OcrLabPage() {
  const st = useApi<Status>('/ocr-test-merkezi');
  const rep = useApi<Report>('/ocr-test-merkezi/rapor');
  const [kind, setKind] = useState<(typeof KINDS)[number]['value']>('');
  const [preview, setPreview] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [actual, setActual] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<{ checked: number; correct: number; pct: number } | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const read = useSubmit(async (f: File) => {
    setRes(null); setSaved(null); setActual({});
    setPreview(f.type.startsWith('image/') && f.type !== 'image/heic' ? URL.createObjectURL(f) : null);
    const fd = new FormData();
    fd.set('file', f);
    if (kind) fd.set('kind', kind);
    setRes(await api<Result>('/ocr-test-merkezi/oku', { method: 'POST', body: fd }));
    st.reload();
  });
  const compare = useSubmit(async () => {
    if (!res) return;
    const fields = res.validation.fields.filter((f) => actual[f.key] !== undefined).map((f) => ({ key: f.key, read: f.value, actual: actual[f.key] }));
    setSaved(await api('/ocr-test-merkezi/karsilastir', { method: 'POST', json: { kind: res.kind, sourceKind: res.sourceKind, method: res.prep?.method ?? null, durationMs: res.durationMs, peakRssMb: res.peakRssMb, fields } }));
    rep.reload();
  });
  const s = st.data;
  return (
    <>
      <PageHeader title="Belge Okuma ve OCR Test Merkezi" description="Gerçek bir fiş, fatura veya rapor yükleyip okuma sonucunu görün ve gerçek değerlerle karşılaştırın. Bu ekran kasa hareketi, masraf, cari, fatura, stok veya muhasebe kaydı oluşturmaz." />
      <ProcedureNote>
        <ul>
          <li>Dosya yalnız okuma sırasında bellekte tutulur; sunucuya, veritabanına veya günlüklere kaydedilmez.</li>
          <li>Karşılaştırmada yalnız alan bazında doğru/yanlış sayısı saklanır; okunan veya girdiğiniz değerler saklanmaz.</li>
          <li>Okuma ortak kuyruktan geçer: sunucu genelinde aynı anda tek belge okunur, bellek ve süre sınırları aynıdır.</li>
          <li>Belgede olmayan bir alanın gerçek değer kutusunu boş bırakıp yanındaki kutucuğu işaretleyin; okuma bir değer uydurduysa yanlış sayılır.</li>
        </ul>
      </ProcedureNote>
      {st.loading && !s ? <Loading /> : st.error ? <ErrorState error={st.error} onRetry={st.reload} /> : s ? (
        <div className="stack">
          {!s.enabled ? <Alert tone="warning" title="Test merkezi bu sunucuda kapalı">Sistem yöneticisinin OCR_LAB_ENABLED=on ayarı gerekir. Canlı belge okuma ({s.liveOcr ? 'açık' : 'kapalı'}) bu ayardan bağımsızdır.</Alert> : null}
          <EmergencyCard s={s} onChange={st.reload} />
          <Card title="Belge yükle" subtitle={`JPEG, PNG, WEBP, HEIC veya PDF · en çok ${Math.round(s.limits.maxBytes / 1024 / 1024)} MB · taranmış PDF'te ilk ${s.limits.maxPdfPages} sayfa · süre sınırı ${sec(s.limits.timeoutMs)}`}>
            <div className="dj-form">
              <Segmented label="Belge türü" value={kind} options={KINDS.map((k) => ({ value: k.value, label: k.label }))} onChange={setKind} />
              <DocPicker compact busy={read.busy} cameraLabel={read.busy ? 'Okunuyor…' : 'Fotoğraf çek'} galleryLabel="Dosya seç" onPick={(f) => { if (!read.busy && s.enabled && !s.control.stopped) void read.run(f); }} />
              {read.error ? <Alert tone="critical" title="Okunamadı">{read.error.message}</Alert> : null}
            </div>
          </Card>
          {res ? <ResultView res={res} preview={preview} actual={actual} setActual={setActual} onCompare={() => void compare.run()} busy={compare.busy} saved={saved} error={compare.error} /> : null}
          <ReportCard r={rep.data} onClear={async () => { await api('/ocr-test-merkezi/rapor', { method: 'DELETE' }); rep.reload(); }} />
          <Card title="Okuma geçmişi ve kaynak tüketimi" subtitle="Son 50 başarılı okumanın en yüksek değeri; başarısız ve ertelenen son 20 okuma (belge içeriği gösterilmez)">
            <p className="muted" style={{ margin: 0 }}>Okuma kipi: {s.control.mode === 'worker' ? 'ayrı okuma servisi' : 'uygulama sunucusu içinde ayrı süreç'} · en yüksek bellek {s.recent.maxRssMb ?? '—'} MB (sınır {s.limits.maxRssMb} MB) · en uzun süre {sec(s.recent.maxMs)}</p>
            {s.failures.length ? (
              <div className="dj-table-wrap"><table className="dj-table">
                <thead><tr><th>Zaman</th><th>Durum</th><th>Neden</th><th className="num">Deneme</th><th className="num">Bellek</th></tr></thead>
                <tbody>{s.failures.map((f, i) => <tr key={i}><td>{dateTime(f.createdAt)}</td><td><StatusBadge tone={f.status === 'FAILED' ? 'critical' : 'warning'}>{f.status === 'FAILED' ? 'Başarısız' : 'Ertelendi'}</StatusBadge></td><td>{f.error}</td><td className="num">{f.attempts}</td><td className="num">{f.peakRssMb ? `${f.peakRssMb} MB` : '—'}</td></tr>)}</tbody>
              </table></div>
            ) : <p className="dj-small muted" style={{ margin: 0 }}>Başarısız veya ertelenen okuma yok.</p>}
          </Card>
        </div>
      ) : null}
    </>
  );
}

function EmergencyCard({ s, onChange }: { s: Status; onChange: () => void }) {
  const [reason, setReason] = useState('');
  const act = useSubmit(async (stopped: boolean) => {
    await api('/ocr-test-merkezi/acil-durdurma', { method: 'POST', json: stopped ? { stopped, reason } : { stopped } });
    setReason('');
    onChange();
  });
  return (
    <Card title="Acil durdurma" subtitle="Tüm belge okumalarını yeniden başlatma gerektirmeden durdurur. Kuyruktaki belgeler bekler, deneme hakkı harcanmaz.">
      {s.control.stopped ? (
        <div className="dj-form">
          <Alert tone="critical" title="Belge okuma durduruldu">{s.control.reason}{s.control.stoppedAt ? ` · ${dateTime(s.control.stoppedAt)}` : ''}</Alert>
          <div><Button variant="primary" busy={act.busy} onClick={() => void act.run(false)}>Okumayı yeniden başlat</Button></div>
        </div>
      ) : (
        <form className="dj-form" onSubmit={(e) => { e.preventDefault(); void act.run(true); }}>
          <p className="muted" style={{ margin: 0 }}>Durum: {s.control.reading ? 'şu anda bir belge okunuyor' : 'okuma yok'}.</p>
          <Field label="Durdurma nedeni" required>{(id) => <input id={id} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required placeholder="Örn. sunucu belleği yükseldi" />}</Field>
          <div><Button type="submit" busy={act.busy} disabled={reason.trim().length < 3}>Okumayı durdur</Button></div>
        </form>
      )}
      {act.error ? <Alert tone="critical" title="Değiştirilemedi">{act.error.message}</Alert> : null}
    </Card>
  );
}

function ResultView({ res, preview, actual, setActual, onCompare, busy, saved, error }: { res: Result; preview: string | null; actual: Record<string, string>; setActual: (f: (a: Record<string, string>) => Record<string, string>) => void; onCompare: () => void; busy: boolean; saved: { checked: number; correct: number; pct: number } | null; error: ApiError | null }) {
  const warn = res.validation.fields.filter((f) => f.status === 'WARN');
  const entered = Object.keys(actual).length;
  return (
    <>
      <Card title="Okuma sonucu" subtitle={`${res.kindLabel} · ${res.prep?.method ?? '—'} · ${sec(res.durationMs)} · ${res.peakRssMb ?? '—'} MB bellek${res.engineConf !== null ? ` · motor güveni %${res.engineConf}` : ''}`}>
        <div className="dj-ocr-compare">
          <figure><figcaption className="dj-small muted">Orijinal belge (değiştirilmez)</figcaption>{/* eslint-disable-next-line @next/next/no-img-element -- yerel nesne adresi; sunucuya gönderilmez */}
          {preview ? <img src={preview} alt="Yüklenen orijinal belge" /> : <p className="dj-small muted">Önizleme yok (PDF veya HEIC). Orijinal dosya değiştirilmeden okundu.</p>}</figure>
          <figure><figcaption className="dj-small muted">İyileştirilmiş işlem kopyası</figcaption>{/* eslint-disable-next-line @next/next/no-img-element -- yanıttaki data: görüntüsü */}
          {res.processedImage ? <img src={res.processedImage} alt="Okuma için iyileştirilmiş kopya" /> : <p className="dj-small muted">PDF metin katmanından okundu; görüntü işlenmedi.</p>}</figure>
        </div>
        <ul className="dj-small" style={{ margin: 0 }}>{res.prep?.steps.map((x, i) => <li key={i}>{x}</li>)}</ul>
        {res.prep?.quality.warnings.length ? <Alert tone="warning" title="Görüntü kalitesi">{res.prep.quality.warnings.join('. ')}.</Alert> : null}
        <p className="dj-small muted" style={{ margin: 0 }}>Tanınan tür: {res.kindGuess.type} (%{res.kindGuess.confidence}) · {res.kindGuess.reasons.join(', ')}</p>
        <p className="dj-small" style={{ margin: 0 }}>Önerilen cari: {res.suggestions.counterparty ? `${res.suggestions.counterparty.name} (%${res.suggestions.counterparty.confidence}, ${res.suggestions.counterparty.reason})` : 'eşleşme yok'} · Önerilen gider başlığı: {res.suggestions.category ? `${res.suggestions.category.name} (%${res.suggestions.category.confidence})` : 'öneri yok'}</p>
      </Card>
      <Card title="Alanlar, güven ve doğrulama" subtitle={`${warn.length} şüpheli alan · ${res.validation.crossChecks.filter((c) => c.ok === false).length} tutarsız kontrol. Gerçek değerleri belgeden yazıp karşılaştırın.`}>
        {res.validation.notes.length ? <Alert tone="info" title="Not">{res.validation.notes.join('. ')}</Alert> : null}
        <ValidationTable v={res.validation} actual={actual} onActual={(k, v) => setActual((a) => ({ ...a, [k]: v }))} />
        <div className="dj-table-wrap"><table className="dj-table">
          <caption className="dj-small muted" style={{ textAlign: 'left' }}>Çapraz kontroller</caption>
          <tbody>{res.validation.crossChecks.length ? res.validation.crossChecks.map((c, i) => <tr key={i}><th scope="row">{c.name}</th><td><StatusBadge tone={c.ok ? 'good' : c.ok === false ? 'warning' : 'neutral'}>{c.ok ? 'Tutarlı' : c.ok === false ? 'Tutarsız' : 'Bilinmiyor'}</StatusBadge></td><td>{c.message}</td></tr>) : <tr><td className="muted">Kontrol edilecek tutar çifti okunamadı.</td></tr>}</tbody>
        </table></div>
        <fieldset className="dj-fieldset">
          <legend className="dj-small">Belgede olmayan alanlar</legend>
          <div className="dj-chips">{res.validation.fields.map((f) => <label key={f.key} className="dj-check"><input type="checkbox" checked={actual[f.key] === ''} onChange={(e) => setActual((a) => { const n = { ...a }; if (e.target.checked) n[f.key] = ''; else delete n[f.key]; return n; })} /> <span>{f.label}</span></label>)}</div>
        </fieldset>
        <div className="dj-form-actions">
          <Button variant="primary" busy={busy} disabled={!entered} onClick={onCompare}>Karşılaştırmayı kaydet ({entered} alan)</Button>
        </div>
        {saved ? <Alert tone={saved.pct >= 90 ? 'good' : 'warning'} title={`${saved.checked} alandan ${saved.correct} doğru (%${saved.pct})`}>Sonuç doğruluk raporuna eklendi.</Alert> : null}
        {error ? <Alert tone="critical" title="Kaydedilemedi">{error.message}</Alert> : null}
      </Card>
      {res.receiptLines.length ? (
        <Card title={`Ürün satırları (${res.receiptLines.length})`}>
          <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Ürün</th><th className="num">Miktar</th><th className="num">KDV</th><th className="num">Tutar</th></tr></thead>
            <tbody>{res.receiptLines.map((l, i) => <tr key={i}><td>{l.name}</td><td className="num">{l.quantity ?? '—'}</td><td className="num">{l.vatRate !== null ? `%${l.vatRate}` : '—'}</td><td className="num"><Money value={l.total} /></td></tr>)}</tbody></table></div>
        </Card>
      ) : null}
      <Card title="Okunan metin">
        <details><summary>Metni göster</summary><pre className="dj-ocr-text">{res.text}</pre></details>
      </Card>
    </>
  );
}

function ReportCard({ r, onClear }: { r: Report | null; onClear: () => Promise<void> }) {
  if (!r) return null;
  return (
    <Card title="Belge türüne göre doğruluk" subtitle={r.note} actions={r.total.runs ? <Button size="sm" onClick={() => void onClear()}>Sonuçları temizle</Button> : null}>
      {!r.total.runs ? <EmptyState title="Henüz karşılaştırma yok" reason="Bir belge okuyup gerçek değerleri girince sonuçlar burada belge türüne ve alana göre listelenir. Sentetik ölçümler bu tabloya katılmaz." /> : (
        <>
          <div className="dj-table-wrap"><table className="dj-table">
            <thead><tr><th>Belge türü</th><th className="num">Belge</th><th className="num">Alan</th><th className="num">Doğru</th><th className="num">Oran</th><th className="num">Ortanca süre</th><th className="num">En yüksek bellek</th></tr></thead>
            <tbody>{r.byKind.map((k) => <tr key={k.kind}><th scope="row">{k.label}</th><td className="num">{k.runs}</td><td className="num">{k.checked}</td><td className="num">{k.correct}</td><td className="num">{k.pct === null ? '—' : `%${k.pct}`}</td><td className="num">{sec(k.medianMs)}</td><td className="num">{k.maxRssMb ? `${k.maxRssMb} MB` : '—'}</td></tr>)}</tbody>
          </table></div>
          <div className="dj-table-wrap"><table className="dj-table">
            <thead><tr><th>Alan</th><th className="num">Karşılaştırılan</th><th className="num">Doğru</th><th className="num">Yanlış okunan</th><th className="num">Okunamayan</th><th className="num">Oran</th></tr></thead>
            <tbody>{r.byField.map((f) => <tr key={f.key}><th scope="row">{f.label}</th><td className="num">{f.checked}</td><td className="num">{f.correct}</td><td className="num">{f.misread}</td><td className="num">{f.missed}</td><td className="num">{f.pct === null ? '—' : `%${f.pct}`}</td></tr>)}</tbody>
          </table></div>
        </>
      )}
    </Card>
  );
}
