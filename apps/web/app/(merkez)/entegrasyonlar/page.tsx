'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, StatusBadge, type Tone } from '@/components/ui';

type Mode = 'NONE' | 'FILE' | 'API';
interface Conn {
  kind: string; name: string; what: string; mode: Mode;
  status: { tone: Tone; label: string; detail: string };
  api: { available: boolean; note: string; state: string; attempts: number; lastAttemptAt: string | null; lastError: string | null; environment: 'TEST' | 'LIVE' | null };
  note: string | null; fileRoute: string | null;
  stats: null | { lastSuccessAt: string | null; lastError: null | { at: string; message: string }; imported: number | null; duplicates: number | null; pending: number | null; pendingAmount: string | null; unit: string; retry: null | { href: string; label: string } };
}
interface View { canEdit: boolean; businesses: { id: string; name: string; connections: Conn[] }[] }
const MODE_LABEL: Record<Mode, string> = { NONE: 'Kullanılmıyor', FILE: 'Dosya ile aktarım', API: 'Doğrudan bağlantı (API)' };
const n = (v: number | null) => (v === null ? '—' : v.toLocaleString('tr-TR'));

/** Ayarlar › Entegrasyonlar: işletme bazında dış sistemler, aktarım yolu ve gerçek aktarım istatistikleri */
export default function IntegrationsPage() {
  const { data, error, loading, reload } = useApi<View>('/entegrasyonlar');
  const [biz, setBiz] = useState('');
  const [editing, setEditing] = useState<{ businessId: string; c: Conn } | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const current = data?.businesses.find((b) => b.id === biz) ?? data?.businesses[0];
  const retry = async (businessId: string, c: Conn) => {
    try {
      const r = await api<{ ok: boolean; message: string }>(`/entegrasyonlar/${businessId}/${c.kind.toLowerCase()}/dene`, { method: 'POST' });
      setMsg({ tone: r.ok ? 'good' : 'warning', title: r.ok ? `${c.name} bağlantısı doğrulandı` : `${c.name} bağlantısı doğrulanamadı`, text: r.message });
    } catch (e) {
      setMsg({ tone: 'critical', title: 'Denenemedi', text: e instanceof Error ? e.message : undefined });
    }
    await reload();
  };
  return (
    <>
      <PageHeader title="Entegrasyonlar" description="Her işletme için e-Fatura, muhasebe, banka, POS, yemek kartı ve depo verisinin nereden ve nasıl geldiği. Rakamlar gerçek aktarım kayıtlarından hesaplanır." />
      <ProcedureNote>
        <ul>
          <li><strong>Bağlı</strong> yalnız gerçek bir bağlantı başarılı veri çektiğinde yazılır. Bu sürümde doğrudan bağlantı (API) istemcisi yoktur; tüm sistemler dosya ile aktarılır.</li>
          <li>Doğrudan bağlantı seçilirse durum <strong>Doğrulanmadı</strong> kalır. “Bağlantıyı dene” dışarıya veri göndermez, denemeyi ve nedenini kaydeder.</li>
          <li>Aynı dosya veya aynı hareket ikinci kez gelirse yeni kayıt oluşmaz; “Mükerrer” sütununda sayılır.</li>
          <li>Dosya yükleme ve hatalı satırlar <Link href="/aktarim">Veri aktarımı</Link>, faturalar <Link href="/e-fatura">e-Fatura</Link> ekranındadır.</li>
        </ul>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data && current ? (
        <div className="stack">
          {data.businesses.length > 1 ? (
            <form className="dj-filters" onSubmit={(e) => e.preventDefault()} aria-label="İşletme">
              <Field label="İşletme">{(id) => <select id={id} value={current.id} onChange={(e) => setBiz(e.target.value)}>{data.businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
            </form>
          ) : null}
          <Card title={current.name} subtitle="Sistem başına aktarım yolu, son başarılı aktarım ve bekleyen kayıtlar">
            <ul className="dj-int-list">
              {current.connections.map((c) => (
                <li key={c.kind} className="dj-int-item">
                  <div className="dj-int-head">
                    <div>
                      <h3 className="dj-int-name">{c.name}</h3>
                      <p className="dj-small muted" style={{ margin: 0 }}>{c.what} · {MODE_LABEL[c.mode]}{c.mode === 'API' && c.api.environment ? ` (${c.api.environment === 'TEST' ? 'test ortamı' : 'canlı ortam'})` : ''}</p>
                    </div>
                    <StatusBadge tone={c.status.tone}>{c.status.label}</StatusBadge>
                  </div>
                  <p className="dj-small" style={{ margin: 0 }}>{c.status.detail}</p>
                  {c.stats && c.mode !== 'NONE' && (c.stats.lastSuccessAt || c.stats.imported || c.stats.pending || c.stats.lastError || Number(c.stats.pendingAmount ?? 0)) ? (
                    <dl className="dj-int-stats">
                      <div><dt>Son başarılı aktarım</dt><dd>{c.stats.lastSuccessAt ? dateTime(c.stats.lastSuccessAt) : '—'}</dd></div>
                      <div><dt>Aktarılan {c.stats.unit}</dt><dd className="num">{n(c.stats.imported)}</dd></div>
                      <div><dt>Mükerrer (eklenmedi)</dt><dd className="num">{n(c.stats.duplicates)}</dd></div>
                      {c.stats.pendingAmount !== null ? <div><dt>Bekleyen POS bakiyesi</dt><dd className="num"><Money value={c.stats.pendingAmount} /></dd></div> : <div><dt>Bekleyen</dt><dd className="num">{n(c.stats.pending)}</dd></div>}
                      {c.stats.lastError ? <div className="dj-int-wide"><dt>Son hata</dt><dd>{dateTime(c.stats.lastError.at)} · {c.stats.lastError.message}</dd></div> : null}
                    </dl>
                  ) : null}
                  {c.mode === 'API' ? <p className="dj-small muted" style={{ margin: 0 }}>Bağlantı denemesi: {c.api.attempts} kez{c.api.lastAttemptAt ? `, son ${dateTime(c.api.lastAttemptAt)}` : ''}.</p> : null}
                  {c.note ? <p className="dj-small muted" style={{ margin: 0 }}>Not: {c.note}</p> : null}
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {c.stats?.retry ? <Link className="dj-btn" data-size="sm" href={c.stats.retry.href}>{c.stats.retry.label}</Link> : null}
                    {c.mode !== 'NONE' && c.fileRoute ? <Link className="dj-btn" data-size="sm" href={c.fileRoute}>Dosya yükle</Link> : null}
                    {c.mode === 'API' ? <Button size="sm" onClick={() => void retry(current.id, c)}>Bağlantıyı dene</Button> : null}
                    {data.canEdit ? <Button size="sm" onClick={() => setEditing({ businessId: current.id, c })}>Aktarım yolunu değiştir</Button> : null}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : data ? <EmptyState title="Yetkili olduğunuz işletme yok" reason="Entegrasyonlar işletme bazında yönetilir. Yöneticiden işletme yetkisi isteyin." /> : null}
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing ? `${editing.c.name} aktarım yolu` : ''}>
        {editing ? <EditForm businessId={editing.businessId} c={editing.c} onDone={async (m) => { setEditing(null); setMsg(m); await reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function EditForm({ businessId, c, onDone }: { businessId: string; c: Conn; onDone: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const [mode, setMode] = useState<Mode>(c.mode);
  const [env, setEnv] = useState<'TEST' | 'LIVE'>(c.api.environment ?? 'TEST');
  const [note, setNote] = useState(c.note ?? '');
  const save = useSubmit(async () => {
    await api(`/entegrasyonlar/${businessId}/${c.kind.toLowerCase()}`, { method: 'PUT', json: { mode, ...(mode === 'API' ? { environment: env } : {}), ...(note.trim() ? { note: note.trim() } : {}) } });
    await onDone({ tone: 'good', title: `${c.name} aktarım yolu kaydedildi`, text: mode === 'API' ? 'Durum “Doğrulanmadı” olarak kalır; gerçek bağlantı istemcisi eklenene kadar dosya ile aktarıma devam edin.' : undefined });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <fieldset className="dj-fieldset">
        <legend className="dj-field-label">Aktarım yolu</legend>
        {(['FILE', 'API', 'NONE'] as Mode[]).map((m) => (
          <label key={m} className="dj-check">
            <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
            <span><strong>{MODE_LABEL[m]}</strong><br /><span className="dj-small muted">{m === 'FILE' ? 'Dışa aktarım veya ekstre dosyası yüklenir (önerilen).' : m === 'API' ? c.api.note : 'Bu işletmede bu sistemden veri alınmıyor.'}</span></span>
          </label>
        ))}
      </fieldset>
      {mode === 'API' ? (
        <Field label="Ortam">{(id) => <select id={id} value={env} onChange={(e) => setEnv(e.target.value as 'TEST' | 'LIVE')}><option value="TEST">Test ortamı</option><option value="LIVE">Canlı ortam</option></select>}</Field>
      ) : null}
      <Field label="Not" optional hint="Ör. hangi banka hesapları, kim yüklüyor. Parola veya anahtar yazmayın.">{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />}</Field>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Aktarım yolunu kaydet</Button></div>
    </form>
  );
}
