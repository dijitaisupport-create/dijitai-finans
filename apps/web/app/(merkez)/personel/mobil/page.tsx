'use client';
/**
 * Ara paket 09.24–09.28 — Personel › Mobil personel (merkez yöneticisi): kişisel telefon kayıtları, mesai talepleri ve
 * plandan farklı kayıtlar, şube ayarları (personel paneli, konumlu mesai, görevler; varsayılan kapalı) ve görev
 * tanımına bağlı sorumluluk şablonları. Telefonun seri numarası, IMEI veya parmak izi tutulmaz; konum saklanmaz.
 */
import { FormEvent, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, Segmented, StatusBadge, trMatch, useConfirm, type Tone } from '@/components/ui';

interface DeviceV { id: string; label: string; status: string; statusLabel: string; createdAt: string; requestedAt: string | null; decidedAt: string | null; lastUsedAt: string | null; endedAt: string | null; endReasonLabel: string | null }
interface BranchS { id: string; name: string; staffMobileEnabled: boolean; geoClockEnabled: boolean; geoLat: number | null; geoLng: number | null; geoRadiusM: number; geoMaxAccuracyM: number; geoMaxAgeSec: number; geoCheckOnEnd: boolean; tasksEnabled: boolean; maxConcurrentBreaks: number | null; lateGraceMinutes: number }
interface PersonV { employeeId: string; name: string; branchName: string; hasAccount: boolean; active: DeviceV | null; pending: DeviceV | null; history: DeviceV[] }
interface Overview { branches: BranchS[]; people: PersonV[]; pendingDevices: number; pendingCorrections: number; flaggedRecords: number }
type View = 'telefonlar' | 'talepler' | 'ayarlar' | 'sablonlar';
const msgOf = (e: unknown) => (e instanceof ApiError ? e.message : 'Sunucuya ulaşılamadı. Tekrar deneyin.');
const at = (x: string | null) => (x ? dateTime(x) : '—');

export default function MobileStaffPage() {
  const params = useSearchParams();
  const [view, setView] = useState<View>((params.get('g') as View) || 'telefonlar');
  const o = useApi<Overview>('/personel/mobil');
  return (
    <>
      <PageHeader title="Mobil personel" description="Personelin kendi telefonundan mesai, takvim ve günlük işler. Özellikler şube bazında açılır; varsayılan kapalıdır." />
      <ErrorState error={o.error} onRetry={o.reload} />
      {o.data ? (
        <div className="stack">
          <div className="dj-seg-scroll">
            <Segmented label="Bölüm" value={view} onChange={(v) => { setView(v); window.history.replaceState(null, '', `/personel/mobil?g=${v}`); }} options={[
              { value: 'telefonlar', label: `Telefonlar${o.data.pendingDevices ? ` (${o.data.pendingDevices})` : ''}` },
              { value: 'talepler', label: `Mesai talepleri${o.data.pendingCorrections + o.data.flaggedRecords ? ` (${o.data.pendingCorrections + o.data.flaggedRecords})` : ''}` },
              { value: 'ayarlar', label: 'Şube ayarları' },
              { value: 'sablonlar', label: 'Sorumluluk şablonları' },
            ]} />
          </div>
          {view === 'telefonlar' ? <Phones o={o.data} reload={o.reload} /> : null}
          {view === 'talepler' ? <Requests onChanged={o.reload} /> : null}
          {view === 'ayarlar' ? <Settings branches={o.data.branches} reload={o.reload} /> : null}
          {view === 'sablonlar' ? <Templates /> : null}
        </div>
      ) : o.loading ? <Loading /> : null}
    </>
  );
}

function Phones({ o, reload }: { o: Overview; reload: () => Promise<void> | void }) {
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const [code, setCode] = useState<{ name: string; code: string; expiresAt: string } | null>(null);
  const [hist, setHist] = useState<PersonV | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const [scope, setScope] = useState<'kayitli' | 'tumu'>('kayitli');
  const listed = o.people.filter((p) => p.pending || p.active).length;
  const people = o.people.filter((p) => (q ? trMatch(`${p.name} ${p.branchName}`, q) : scope === 'tumu' || p.pending || p.active));
  const act = async (fn: () => Promise<string>) => { try { setMsg({ tone: 'good', text: await fn() }); await reload(); } catch (e) { setMsg({ tone: 'critical', text: msgOf(e) }); } };
  return (
    <Card title="Kişisel telefonlar" subtitle="Her kişinin bir kayıtlı telefonu olur. Yeni telefon onaylanınca eskisi ve oturumları kapanır. Kişi kendi telefonunu onaylayamaz.">
      {confirmEl}
      <ProcedureNote>Personel telefonundan “Cihaz talebi oluştur” der; talep burada onaylanır. Alternatif olarak “Kod ver” ile 24 saat geçerli, tek kullanımlık kod üretip kişiye iletin; kodu giren telefon hemen etkinleşir. Kayıp telefonu “İptal et” ile hemen kapatın.</ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Field label="Personel ara">{(id) => <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ad veya şube" />}</Field>
      {!q ? <div style={{ margin: "var(--dj-space-3) 0" }}><Segmented label="Gösterilen personel" value={scope} onChange={setScope} options={[{ value: 'kayitli', label: `Talep ve telefonu olanlar (${listed})` }, { value: 'tumu', label: `Tüm personel (${o.people.length})` }]} /></div> : null}
      {people.length ? (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead><tr><th>Personel</th><th>Telefon</th><th>Kayıt tarihi</th><th>Son kullanım</th><th>Durum</th><th><span className="sr-only">İşlemler</span></th></tr></thead>
            <tbody>
              {people.map((p) => {
                const d = p.pending ?? p.active;
                return (
                  <tr key={p.employeeId}>
                    <td><strong>{p.name}</strong><br /><span className="dj-small muted">{p.branchName}</span></td>
                    <td>{d ? d.label : <span className="muted">Kayıtlı telefon yok</span>}{p.pending && p.active ? <><br /><span className="dj-small muted">Şu an: {p.active.label}</span></> : null}</td>
                    <td>{d ? at(d.decidedAt ?? d.requestedAt ?? d.createdAt) : '—'}</td>
                    <td>{p.active ? at(p.active.lastUsedAt) : '—'}</td>
                    <td>{!p.hasAccount ? <StatusBadge tone="neutral">Giriş hesabı yok</StatusBadge> : p.pending ? <StatusBadge tone="warning">{p.active ? 'Yeni telefon talebi' : 'Onay bekliyor'}</StatusBadge> : p.active ? <StatusBadge tone="good">Etkin</StatusBadge> : <StatusBadge tone="neutral">Yok</StatusBadge>}</td>
                    <td>
                      <span className="dj-row-actions">
                        {p.pending ? <>
                          <Button size="sm" variant="primary" onClick={() => void act(async () => { await api(`/personel/mobil/cihazlar/${p.pending!.id}/onayla`, { method: 'POST', json: {} }); return `${p.name} telefonu onaylandı${p.active ? '; eski telefon kapatıldı' : ''}`; })}>Onayla</Button>
                          <Button size="sm" onClick={() => void act(async () => { await api(`/personel/mobil/cihazlar/${p.pending!.id}/reddet`, { method: 'POST', json: {} }); return `${p.name} talebi reddedildi`; })}>Reddet</Button>
                        </> : null}
                        {p.active ? <Button size="sm" variant="ghost" onClick={async () => { if (!(await confirm({ title: `${p.name} telefonu iptal edilsin mi?`, message: 'Telefon ve bu telefondaki oturumlar hemen kapanır. Kişi yeniden talep oluşturabilir.', undo: 'Geri alınmaz; yeni talep onayıyla telefon yeniden açılır.', confirmLabel: 'Telefonu iptal et', danger: true }))) return; void act(async () => { await api(`/personel/mobil/cihazlar/${p.active!.id}/iptal`, { method: 'POST', json: { reason: 'LOST' } }); return `${p.name} telefonu iptal edildi`; }); }}>İptal et</Button> : null}
                        {p.hasAccount && !p.pending ? <Button size="sm" onClick={() => void act(async () => { const r = await api<{ code: string; expiresAt: string }>('/personel/mobil/cihazlar/kod', { method: 'POST', json: { employeeId: p.employeeId } }); setCode({ name: p.name, ...r }); return `${p.name} için kod üretildi`; })}>Kod ver</Button> : null}
                        {p.history.length ? <Button size="sm" variant="ghost" onClick={() => setHist(p)}>Geçmiş</Button> : null}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="Personel bulunamadı" reason={q ? 'Aramayı değiştirin.' : scope === 'kayitli' && o.people.length ? 'Henüz telefon talebi veya kayıtlı telefon yok. Kişiye kod vermek için “Tüm personel” seçin.' : 'Kapsamınızdaki şubelerde etkin personel yok.'} />}
      <Dialog open={!!code} onClose={() => setCode(null)} title="Telefon kayıt kodu">
        {code ? <div className="stack"><p style={{ margin: 0 }}>{code.name} için tek kullanımlık kod:</p><p className="dj-pass-serial" style={{ fontSize: 'var(--dj-text-2xl)', margin: 0 }}>{code.code}</p><p className="dj-small muted" style={{ margin: 0 }}>{dateTime(code.expiresAt)} tarihine kadar geçerli. Kodu yalnız kişiye iletin; bu ekran kapanınca yeniden gösterilmez.</p><Button onClick={() => setCode(null)}>Kodu ilettim</Button></div> : null}
      </Dialog>
      <Dialog open={!!hist} onClose={() => setHist(null)} title={hist ? `${hist.name}: telefon geçmişi` : ''}>
        {hist ? <ul className="dj-task-list">{hist.history.map((d) => <li key={d.id}><span>{d.label}<br /><span className="dj-small muted">{at(d.createdAt)}{d.endedAt ? ` – ${at(d.endedAt)}` : ''}{d.endReasonLabel ? ` · ${d.endReasonLabel}` : ''}</span></span><StatusBadge tone="neutral">{d.statusLabel}</StatusBadge></li>)}</ul> : null}
      </Dialog>
    </Card>
  );
}

interface CorrC { id: string; employeeName: string; branchName: string; kindLabel: string; claimedStart: string | null; claimedEnd: string | null; prevStart: string | null; prevEnd: string | null; reason: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; statusLabel: string; requestedAt: string; byManager: boolean; canDecide: boolean }
interface Flagged { id: string; employeeName: string; branchName: string; date: string; start: string | null; end: string | null; flagLabel: string; source: string }
const hmd = (x: string | null) => (x ? `${date(x.slice(0, 10))} ${x.slice(11, 16)}` : '—');

function Requests({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const [all, setAll] = useState(false);
  const r = useApi<{ items: CorrC[]; flagged: Flagged[] }>(`/personel/mobil/talepler${all ? '?durum=ALL' : ''}`);
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const decide = async (c: CorrC, approve: boolean) => {
    try { await api(`/personel/mobil/talepler/${c.id}/karar`, { method: 'POST', json: { approve } }); setMsg({ tone: 'good', text: approve ? 'Talep onaylandı ve kayda işlendi' : 'Talep reddedildi' }); await r.reload(); await onChanged(); }
    catch (e) { setMsg({ tone: 'critical', text: msgOf(e) }); }
  };
  return (
    <div className="stack">
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title="Mesai talepleri" subtitle="Yöneticinin kendi talebi ve yöneticinin personel adına açtığı talepler burada karara bağlanır. Kendi talebinize karar veremezsiniz." actions={<Button size="sm" onClick={() => setAll((x) => !x)}>{all ? 'Yalnız bekleyenler' : 'Tümünü göster'}</Button>}>
        {r.data.items.length ? (
          <ul className="dj-task-list">
            {r.data.items.map((c) => (
              <li key={c.id}>
                <span><strong>{c.employeeName}</strong> · {c.branchName} · {c.kindLabel}{c.byManager ? <span className="dj-small muted"> · yönetici açtı</span> : null}<br />
                  <span className="dj-small">İstenen: {[c.claimedStart ? `başlangıç ${hmd(c.claimedStart)}` : null, c.claimedEnd ? `bitiş ${hmd(c.claimedEnd)}` : null].filter(Boolean).join(', ')}</span><br />
                  <span className="dj-small muted">Gerekçe: {c.reason} · {at(c.requestedAt)}</span>
                </span>
                {c.status === 'PENDING' && c.canDecide ? <span className="dj-task-act"><Button size="sm" variant="primary" onClick={() => void decide(c, true)}>Onayla</Button><Button size="sm" onClick={() => void decide(c, false)}>Reddet</Button></span> : <StatusBadge tone={c.status === 'PENDING' ? 'warning' : c.status === 'APPROVED' ? 'good' : 'critical'}>{c.status === 'PENDING' ? 'Başka yönetici karar verir' : c.statusLabel}</StatusBadge>}
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Bekleyen mesai talebi yok" reason="Personel veya şube yöneticisi saat düzeltmesi istediğinde burada görünür." />}
      </Card>
      <Card title="Plandan farklı kayıtlar" subtitle="Telefonla başlatılan ama vardiyayla eşleşmeyen, izin gününde açılan veya düzeltmeyle girilen kayıtlar. Puantaj ekranında kontrol edildi olarak işaretleyin.">
        {r.data.flagged.length ? (
          <ul className="dj-task-list">{r.data.flagged.map((f) => <li key={f.id}><span><strong>{f.employeeName}</strong> · {f.branchName}<br /><span className="dj-small muted">{date(f.date)} · {f.start?.slice(11, 16) ?? '—'}–{f.end?.slice(11, 16) ?? 'devam ediyor'}</span></span><span className="dj-task-act"><StatusBadge tone="warning">{f.flagLabel}</StatusBadge><a className="dj-btn" data-size="sm" href={`/personel/puantaj`}>Puantajda aç</a></span></li>)}</ul>
        ) : <p className="dj-small muted" style={{ margin: 0 }}>Kontrol bekleyen kayıt yok.</p>}
      </Card>
    </div>
  );
}

function Settings({ branches, reload }: { branches: BranchS[]; reload: () => Promise<void> | void }) {
  const [edit, setEdit] = useState<BranchS | null>(null);
  return (
    <Card title="Şube ayarları" subtitle="Her özellik şube bazında açılır; varsayılan kapalıdır. Konumlu mesai için şube koordinatı gerekir. Değişiklikler önceki ve yeni değerle denetim kaydına yazılır.">
      <div className="dj-table-wrap">
        <table className="dj-table">
          <thead><tr><th>Şube</th><th>Personel paneli</th><th>Konumlu mesai</th><th>Görevler</th><th><span className="sr-only">İşlem</span></th></tr></thead>
          <tbody>
            {branches.map((b) => (
              <tr key={b.id}>
                <td><strong>{b.name}</strong></td>
                <td><StatusBadge tone={b.staffMobileEnabled ? 'good' : 'neutral'}>{b.staffMobileEnabled ? 'Açık' : 'Kapalı'}</StatusBadge></td>
                <td><StatusBadge tone={b.geoClockEnabled ? 'good' : 'neutral'}>{b.geoClockEnabled ? `Açık · ${b.geoRadiusM} m` : b.geoLat == null ? 'Kapalı · koordinat yok' : 'Kapalı'}</StatusBadge></td>
                <td><StatusBadge tone={b.tasksEnabled ? 'good' : 'neutral'}>{b.tasksEnabled ? 'Açık' : 'Kapalı'}</StatusBadge></td>
                <td><Button size="sm" onClick={() => setEdit(b)}>Ayarları düzenle</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit ? `${edit.name}: mobil personel ayarları` : ''}>
        {edit ? <SettingsForm b={edit} onDone={async () => { setEdit(null); await reload(); }} /> : null}
      </Dialog>
    </Card>
  );
}

function SettingsForm({ b, onDone }: { b: BranchS; onDone: () => Promise<void> }) {
  const [v, setV] = useState({ ...b, coord: b.geoLat != null ? `${b.geoLat}, ${b.geoLng}` : '', breaks: b.maxConcurrentBreaks != null ? String(b.maxConcurrentBreaks) : '' });
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const parsed = (() => {
    const m = v.coord.trim().replace(/\s+/g, ' ').match(/^(-?\d{1,2}(?:[.]\d+)?)\s*[, ]\s*(-?\d{1,3}(?:[.]\d+)?)$/);
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
  })();
  const coordBad = v.coord.trim() !== '' && !parsed;
  const breaksBad = v.breaks.trim() !== '' && !/^([1-9]|[1-4]\d|50)$/.test(v.breaks.trim());
  const graceBad = !Number.isInteger(v.lateGraceMinutes) || v.lateGraceMinutes < 0 || v.lateGraceMinutes > 120;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || coordBad || breaksBad || graceBad) return;
    setBusy(true);
    setErr(null);
    try {
      await api(`/personel/mobil/ayarlar/${b.id}`, { method: 'PUT', json: { staffMobileEnabled: v.staffMobileEnabled, geoClockEnabled: v.geoClockEnabled, geoLat: parsed?.lat ?? null, geoLng: parsed?.lng ?? null, geoRadiusM: Number(v.geoRadiusM), geoMaxAccuracyM: Number(v.geoMaxAccuracyM), geoMaxAgeSec: Number(v.geoMaxAgeSec), geoCheckOnEnd: v.geoCheckOnEnd, tasksEnabled: v.tasksEnabled, maxConcurrentBreaks: v.breaks.trim() ? Number(v.breaks) : null, lateGraceMinutes: v.lateGraceMinutes } });
      await onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x : new ApiError(0, 'NETWORK', 'Sunucuya ulaşılamadı'));
    } finally {
      setBusy(false);
    }
  }
  const cb = (k: 'staffMobileEnabled' | 'geoClockEnabled' | 'geoCheckOnEnd' | 'tasksEnabled', label: string, hint?: string) => (
    <label className="dj-check-row"><input type="checkbox" checked={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.checked, ...(k === 'staffMobileEnabled' && !e.target.checked ? { geoClockEnabled: false } : {}) })} /> <span><strong>{label}</strong>{hint ? <><br /><span className="dj-small muted">{hint}</span></> : null}</span></label>
  );
  return (
    <form className="stack" onSubmit={submit}>
      {cb('staffMobileEnabled', 'Personel paneli', 'Personel kendi telefonunda günlük ekranı, takvimini ve işlerini görür.')}
      {cb('tasksEnabled', 'Günlük görevler', 'Şube yöneticisi görev atar; personel tamamlar veya sorun bildirir.')}
      <fieldset className="stack" style={{ border: '1px solid var(--dj-border)', borderRadius: 'var(--dj-radius-md)', padding: 'var(--dj-space-3)' }} disabled={!v.staffMobileEnabled}>
        <legend className="dj-small">Konumlu mesai</legend>
        {cb('geoClockEnabled', 'Telefondan konumla mesai başlatma', 'Kayıtlı telefon ve şube konumu doğrulanınca “Mesaiye başla” açılır.')}
        <Field label="Şube koordinatı (enlem, boylam)" required={v.geoClockEnabled} hint="Haritada şubenin girişine dokunup kopyalayın. Örnek: 41.0082, 28.9784" error={coordBad ? 'Enlem ve boylamı virgülle ayırarak yazın' : undefined}>{(id) => <input id={id} value={v.coord} onChange={(e) => setV({ ...v, coord: e.target.value })} inputMode="decimal" />}</Field>
        <div className="dj-form-row">
          <Field label="Yarıçap (m)" hint="Önerilen 75">{(id) => <input id={id} type="number" min={20} max={1000} value={v.geoRadiusM} onChange={(e) => setV({ ...v, geoRadiusM: Number(e.target.value) })} />}</Field>
          <Field label="En kötü doğruluk (m)" hint="Önerilen 30">{(id) => <input id={id} type="number" min={5} max={200} value={v.geoMaxAccuracyM} onChange={(e) => setV({ ...v, geoMaxAccuracyM: Number(e.target.value) })} />}</Field>
          <Field label="Konum en eski (sn)" hint="Önerilen 60">{(id) => <input id={id} type="number" min={10} max={300} value={v.geoMaxAgeSec} onChange={(e) => setV({ ...v, geoMaxAgeSec: Number(e.target.value) })} />}</Field>
        </div>
        {cb('geoCheckOnEnd', 'Mesai bitirirken de konum kontrolü')}
        <p className="dj-small muted" style={{ margin: 0 }}>Şubeye uzaklık yarıçaptan küçük veya eşit olmalıdır; doğruluk payı yarıçapa eklenmez. Personel koordinatı saklanmaz.</p>
      </fieldset>
      <fieldset className="stack" style={{ border: '1px solid var(--dj-border)', borderRadius: 'var(--dj-radius-md)', padding: 'var(--dj-space-3)' }}>
        <legend className="dj-small">Ekip merkezi uyarıları</legend>
        <div className="dj-form-row">
          <Field label="Geç kalma toleransı (dk)" hint="Vardiya başlangıcından bu kadar dakika sonrasına kadar giriş geç sayılmaz. Önerilen 10" error={graceBad ? '0 ile 120 arasında tam sayı yazın' : undefined}>{(id) => <input id={id} type="number" min={0} max={120} value={Number.isNaN(v.lateGraceMinutes) ? '' : v.lateGraceMinutes} onChange={(e) => setV({ ...v, lateGraceMinutes: e.target.value === '' ? Number.NaN : Number(e.target.value) })} />}</Field>
          <Field label="Aynı anda en çok moladaki kişi" optional hint="Aşılırsa şube yöneticisine uyarı çıkar. Boş bırakılırsa bu uyarı çıkmaz" error={breaksBad ? '1 ile 50 arasında tam sayı yazın veya boş bırakın' : undefined}>{(id) => <input id={id} type="number" min={1} max={50} value={v.breaks} onChange={(e) => setV({ ...v, breaks: e.target.value })} />}</Field>
        </div>
        <p className="dj-small muted" style={{ margin: 0 }}>Bu ayarlar yalnız uyarı üretir; maaş, puantaj veya disiplin kaydı oluşturmaz.</p>
      </fieldset>
      {err ? <Alert tone="critical" title="Kaydedilemedi">{err.message}</Alert> : null}
      <Button variant="primary" type="submit" busy={busy} disabled={coordBad || breaksBad || graceBad}>Ayarları kaydet</Button>
    </form>
  );
}

interface Tpl { id: string; jobRoleId: string | null; name: string; kind: string; kindLabel: string; active: boolean; critical?: boolean }
interface TplResp { roles: { id: string; name: string; templates: Tpl[]; suggestions: { name: string; kind: string; kindLabel: string }[] }[]; general: Tpl[]; kinds: { value: string; label: string }[] }

function Templates() {
  const r = useApi<TplResp>('/personel/mobil/sablonlar');
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ roleId: string | null; name: string; kind: string } | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const save = async (body: Record<string, unknown>) => { setErr(null); try { await api('/personel/mobil/sablonlar', { method: 'POST', json: body }); await r.reload(); return true; } catch (e) { setErr(msgOf(e)); return false; } };
  return (
    <Card title="Sorumluluk şablonları" subtitle="Görev tanımına bağlı sorumluluklar personel kartında öneri olarak çıkar. Sorumluluk yetki vermez; örneğin mal kabulü için kişinin şube personeli hesabı olmalıdır.">
      {err ? <Alert tone="critical" title={err} /> : null}
      {r.data.roles.length ? (
        <ul className="dj-mgr-list">
          {r.data.roles.map((role) => (
            <li key={role.id} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <strong>{role.name}</strong>
              <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
                {role.templates.filter((t) => t.active).map((t) => <span key={t.id} className="row" style={{ gap: 4, alignItems: 'center' }}><StatusBadge tone="info">{t.name} · {t.kindLabel}</StatusBadge><button className="dj-linklike" aria-label={`${t.name} şablonunu kaldır`} onClick={() => void save({ id: t.id, jobRoleId: role.id, name: t.name, kind: t.kind, active: false })}>Kaldır</button></span>)}
                {role.templates.filter((t) => !t.active).map((t) => <Button key={t.id} size="sm" onClick={() => void save({ id: t.id, jobRoleId: role.id, name: t.name, kind: t.kind, active: true })}>+ {t.name}</Button>)}
                {role.suggestions.map((s) => <Button key={s.name} size="sm" onClick={() => void save({ jobRoleId: role.id, name: s.name, kind: s.kind })}>+ {s.name}</Button>)}
                <Button size="sm" variant="ghost" onClick={() => setAdding({ roleId: role.id, name: '', kind: 'GENERAL' })}>Başka ekle</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : <EmptyState title="Görev tanımı yok" reason="Önce Personel › Görev tanımları ekranında görev tanımlarını oluşturun." />}
      <h3 className="dj-h3">Şube sorumlulukları</h3>
      <p className="dj-small muted" style={{ margin: 0 }}>Şube yöneticisinin günlük ve haftalık dağıttığı sorumluluklar. Kritik olanın sorumlusu yoksa, izinliyse veya mesaiye başlamadıysa yöneticiye uyarı çıkar.</p>
      <ul className="dj-task-list" aria-label="Şube sorumlulukları">
        {r.data.general.filter((t) => t.active).map((t) => (
          <li key={t.id}>
            <span><strong>{t.name}</strong> <span className="dj-small muted">· {t.kindLabel}</span> {t.critical ? <StatusBadge tone="warning">Kritik</StatusBadge> : null}</span>
            <span className="dj-task-act">
              <Button size="sm" onClick={() => void save({ id: t.id, jobRoleId: null, name: t.name, kind: t.kind, critical: !t.critical })}>{t.critical ? 'Kritik değil yap' : 'Kritik yap'}</Button>
              <Button size="sm" variant="ghost" onClick={() => void save({ id: t.id, jobRoleId: null, name: t.name, kind: t.kind, active: false })}>Kaldır</Button>
            </span>
          </li>
        ))}
      </ul>
      <div className="row"><Button size="sm" onClick={() => setAdding({ roleId: null, name: '', kind: 'GENERAL' })}>Şube sorumluluğu ekle</Button></div>
      <Dialog open={!!adding} onClose={() => setAdding(null)} title="Sorumluluk şablonu ekle">
        {adding ? (
          <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (await save({ jobRoleId: adding.roleId, name: adding.name, kind: adding.kind })) setAdding(null); }}>
            <Field label="Sorumluluk adı" required>{(id) => <input id={id} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} maxLength={80} required />}</Field>
            <Field label="Türü" required>{(id) => <select id={id} value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value })}>{r.data!.kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>}</Field>
            <Button variant="primary" type="submit">Şablonu ekle</Button>
          </form>
        ) : null}
      </Dialog>
    </Card>
  );
}
