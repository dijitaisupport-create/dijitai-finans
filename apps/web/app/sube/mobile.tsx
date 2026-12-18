'use client';
/**
 * Ara paket 09.24–09.28: personelin kendi telefonundaki günlük ekran. Üstte tek ana eylem (mesai), altında bugünkü
 * işler ve bağlantılar. Paket 09.30: ekran açılınca kayıtlı cihaz ve konum uygunluğu BİR KEZ kontrol edilir (sürekli
 * veya arka planda konum takibi yok). Mesai işleminde ölçüm, sunucunun verdiği sınamadan SONRA yeniden alınır (eski
 * ölçüm kullanılmaz). Koordinat bu dosyada hiçbir yere yazılmaz (state, localStorage, günlük yok), yalnız o isteğin
 * gövdesinde sunucuya gider.
 */
import Link from 'next/link';
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Brandmark } from '@/components/brand';
import { api, ApiError, newKey } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, Field, StatusBadge, type Tone } from '@/components/ui';
import { createDeviceKey, deviceKeySupported, hasDeviceKey, signNonce } from '@/lib/device-key';

export interface TaskItem { id: string; title: string; status: 'OPEN' | 'DONE' | 'PROBLEM' | 'CANCELLED'; date: string; note: string | null; linked: { type: 'DELIVERY'; id: string } | null; recurring: boolean }
interface ShiftLite { kind: string; kindLabel?: string; workDate: string; start: string | null; end: string | null; branchName?: string; temporary?: boolean }
export interface MobilePanelData {
  enabled: boolean;
  linked: boolean;
  message?: string;
  firstName?: string;
  role?: string | null;
  branch?: string | null;
  now?: string;
  today?: string;
  shifts?: ShiftLite[];
  dayState?: string;
  onLeave?: boolean;
  device?: 'ACTIVE' | 'PENDING' | 'NONE';
  geo?: { enabled: boolean; checkOnEnd?: boolean; branchName?: string | null };
  chooseBranch?: { id: string; name: string }[] | null;
  open?: { id: string; start: string; branchName: string | null } | null;
  tasks?: { progress: { done: number; total: number; problem: number }; items: TaskItem[] } | null;
  deliveries?: number | null;
  hasResponsibilities?: boolean;
  /** 09.33 gerçek mola (açık mesai varsa) */
  breaks?: BreakState | null;
}
export interface BreakState { openSince: string | null; currentMinutes: number; totalMinutes: number; closedMinutes: number; count: number; plannedMinutes: number; remainingMinutes: number | null; overMinutes: number }
type Sample = { lat: number; lng: number; accuracy: number; sampledAt: number };
type Geo =
  | { kind: 'idle' }
  | { kind: 'locating' }
  | { kind: 'ok'; branchId: string | null }
  | { kind: 'outside' }
  | { kind: 'unsure' }
  | { kind: 'denied' }
  | { kind: 'offline' }
  | { kind: 'choose'; branches: { id: string; name: string }[] };

const hhmm = (iso: string | null | undefined) => (iso ? iso.slice(11, 16) : '');
const DENIED_HELP = 'Tarayıcı ayarlarından bu site için konum iznini açın, sonra “Tekrar dene”ye dokunun. Konum yalnız dokunduğunuz anda bir kez kullanılır.';
const PURPOSE = 'Konumunuz yalnız şubede olduğunuzu doğrulamak için bu dokunuşta bir kez kullanılır ve saklanmaz.';

/**
 * Tek seferlik, ön plan konumu (izleme yok, arka plan yok, önbellekteki eski konum kabul edilmez: maximumAge 0).
 * Hata: izin yok → "izin verilmedi"; zaman aşımı → "doğrulanamadı".
 */
function locate(): Promise<Sample> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return reject(new Error('NO_GEO'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, sampledAt: p.timestamp || Date.now() }),
      (e) => reject(new Error(e.code === 1 ? 'DENIED' : 'UNSURE')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}

const offline = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
const geoFrom = (code: string): Geo['kind'] => (code === 'OK' ? 'ok' : code === 'OUTSIDE' ? 'outside' : 'unsure');

/** Alt sayfa kabuğu: marka, geri bağlantısı ve başlık. Personel sayfaları aynı düzeni kullanır. */
export function StaffPage({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header className="apptop">
        <span className="row" style={{ alignItems: 'center', gap: 10 }}>
          <Brandmark width={88} />
          <span className="apptop-sub">Şube paneli</span>
        </span>
        <Link className="dj-btn" data-size="sm" href="/sube">‹ Ana ekran</Link>
      </header>
      <main className="main dj-branch">
        <div className="stack">
          <section className="dj-branch-head"><div><h1>{title}</h1>{description ? <p className="muted">{description}</p> : null}</div></section>
          {children}
        </div>
      </main>
    </>
  );
}

/**
 * Personelin günlük ekranı. Şubede özellik kapalıysa (varsayılan) hiçbir şey göstermez ve şube paneli eskisi gibi
 * çalışır; çağıran yer bu durumda mevcut "Vardiyam" kartını gösterir (aynı bilgi iki kez gösterilmez).
 */
export function useMobilePanel(on: boolean) {
  return useApi<MobilePanelData>(on ? '/benim/panel' : null);
}

export function MobileHome({ p, shared }: { p: ReturnType<typeof useMobilePanel>; shared: boolean }) {
  const d = p.data;
  if (!d?.enabled) return null;
  return (
    <>
      <Card className="dj-mhome" id="mesai">
        <div className="dj-mhome-who">
          <p className="dj-mhome-hi">Merhaba {d.firstName}</p>
          <p className="dj-small muted" style={{ margin: 0 }}>{[d.role, d.branch].filter(Boolean).join(' · ')}</p>
        </div>
        <TodayLine d={d} />
        {shared ? (
          <p className="dj-small muted" role="note" style={{ margin: 0 }}>Mesai yalnız kendi telefonunuzdan başlatılır. Ortak şube cihazında mesai düğmesi yoktur.</p>
        ) : (
          <ClockAction d={d} reload={p.reload} />
        )}
      </Card>
      {d.tasks ? <TodayTasks tasks={d.tasks} onChanged={p.reload} /> : null}
      <nav className="dj-mlinks" aria-label="Kişisel bölümler">
        <Link href="/sube/takvim">Takvimim</Link>
        <Link href="/sube/izin">İzinlerim</Link>
        <Link href="/sube/sorumluluklar">Sorumluluklarım</Link>
        {d.deliveries != null ? <Link href="/sube/teslimat">Teslimatlar{d.deliveries ? ` (${d.deliveries})` : ''}</Link> : null}
        <Link href="/sube/mesai">Mesai kayıtlarım</Link>
        <a href="#gonderilerim">Gönderilerim</a>
      </nav>
    </>
  );
}

function TodayLine({ d }: { d: MobilePanelData }) {
  const today = (d.shifts ?? []).filter((s) => s.workDate === d.today);
  const work = today.filter((s) => s.kind === 'WORK');
  const onBreak = !!d.open && !!d.breaks?.openSince;
  const tone: Tone = onBreak ? 'info' : d.open ? 'good' : d.onLeave ? 'info' : work.length ? 'neutral' : 'warning';
  return (
    <div className="dj-mhome-today">
      <span><strong>Bugün:</strong> {work.length ? work.map((s) => `${hhmm(s.start)}–${hhmm(s.end)}${s.temporary ? ` · ${s.branchName} (geçici)` : ''}`).join(' ve ') : d.onLeave ? 'İzinlisiniz' : 'Planlı vardiyanız yok'}</span>
      <StatusBadge tone={tone}>{onBreak ? 'Molada' : d.dayState}</StatusBadge>
    </div>
  );
}

/** 09.25 durum tablosundaki metinler; tek ana eylem */
function ClockAction({ d, reload }: { d: MobilePanelData; reload: () => Promise<void> | void }) {
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [geo, setGeo] = useState<Geo>({ kind: 'idle' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const [register, setRegister] = useState<null | 'new' | 'reset'>(null);
  const [branchId, setBranchId] = useState<string | null>(null);
  const keyRef = useRef<string | null>(null);
  const action: 'START' | 'END' = d.open ? 'END' : 'START';
  const needsGeo = action === 'START' ? !!d.geo?.enabled : !!d.geo?.checkOnEnd;

  useEffect(() => { void hasDeviceKey('telefon').then(setHasKey); }, [d.device]);

  const check = useCallback(async (chosen?: string | null, auto = false) => {
    setGeo({ kind: 'locating' });
    if (!auto) setMsg(null);
    let sample: Sample | null = null;
    try {
      sample = await locate();
    } catch (e) {
      return setGeo({ kind: (e as Error).message === 'DENIED' ? 'denied' : 'unsure' });
    }
    try {
      const r = await api<{ result: string; message: string; branchId?: string; branches?: { id: string; name: string }[] }>('/benim/mesai/kontrol', { method: 'POST', json: { action, sample, branchId: chosen ?? branchId } });
      sample = null;
      if (r.result === 'CHOOSE_BRANCH') return setGeo({ kind: 'choose', branches: r.branches ?? [] });
      if (r.result === 'NO_DEVICE') { setHasKey(false); return setGeo({ kind: 'idle' }); }
      if (r.result === 'OFF' || r.result === 'NO_BRANCH') { setMsg({ tone: 'warning', text: r.message }); return setGeo({ kind: 'idle' }); }
      setGeo(r.result === 'OK' ? { kind: 'ok', branchId: r.branchId ?? null } : { kind: geoFrom(r.result) } as Geo);
    } catch (e) {
      setGeo({ kind: offline(e) ? 'offline' : 'unsure' });
    }
  }, [action, branchId]);

  // Ekran açılınca bir kez kontrol (izin sorulmamışsa tarayıcı burada sorar). Reddedilmişse yardım metni gösterilir.
  const autoRef = useRef(false);
  useEffect(() => {
    if (autoRef.current || action !== 'START' || !needsGeo || !hasKey || d.device !== 'ACTIVE' || d.chooseBranch) return;
    autoRef.current = true;
    let stop = false;
    const perms = (navigator as Navigator & { permissions?: Permissions }).permissions;
    const query = perms?.query
      ? perms.query({ name: 'geolocation' as PermissionName })
      : Promise.resolve({ state: 'prompt' } as Pick<PermissionStatus, 'state'>);
    void query
      .then((st) => {
        if (stop) return;
        if (st.state === 'denied') setGeo({ kind: 'denied' });
        else void check(null, true);
      })
      .catch(() => { if (!stop) void check(null, true); });
    return () => { stop = true; };
  }, [action, needsGeo, hasKey, d.device, d.chooseBranch, check]);

  const [confirmBreak, setConfirmBreak] = useState(false);

  async function act(closeBreak = false) {
    if (busy) return;
    setConfirmBreak(false);
    setBusy(true);
    setMsg(null);
    keyRef.current ??= newKey();
    try {
      // Önce sunucu sınaması, SONRA taze konum: sunucu sınamadan önce alınmış ölçümü reddeder
      const { nonce } = await api<{ nonce: string }>('/benim/mesai/sinama', { method: 'POST', json: { action } });
      let sample: Sample | null = null;
      if (needsGeo) {
        setGeo({ kind: 'locating' });
        try { sample = await locate(); } catch (e) { setGeo({ kind: (e as Error).message === 'DENIED' ? 'denied' : 'unsure' }); return; }
      }
      const signature = await signNonce(nonce, 'telefon');
      if (!signature) { setHasKey(false); setGeo({ kind: 'idle' }); return; }
      const path = action === 'START' ? '/benim/mesai/basla' : '/benim/mesai/bitir';
      const body: Record<string, unknown> = { key: keyRef.current, sample, proof: { nonce, signature } };
      if (action === 'START') body.branchId = branchId;
      if (closeBreak) body.closeBreak = true;
      const r = await api<{ start?: string; end?: string; repeat?: boolean }>(path, { method: 'POST', json: body });
      sample = null;
      keyRef.current = null;
      setGeo({ kind: 'idle' });
      setMsg(action === 'START' ? { tone: 'good', text: `Mesainiz ${hhmm(r.start)} itibarıyla başladı.` } : { tone: 'good', text: `Mesainiz ${hhmm(r.end)} itibarıyla bitti.` });
      await reload();
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.code === 'DEVICE_PROOF' || e.code === 'NO_DEVICE') { setHasKey(false); setGeo({ kind: 'idle' }); return; }
        if (e.code === 'ACTIVE_BREAK') { setGeo({ kind: 'idle' }); setConfirmBreak(true); return; }
        if (e.code === 'CHOOSE_BRANCH') { setGeo({ kind: 'choose', branches: ((e.details as { branches?: { id: string; name: string }[] })?.branches) ?? d.chooseBranch ?? [] }); return; }
        if (['OUTSIDE', 'LOW_ACCURACY', 'STALE', 'INVALID'].includes(e.code)) { setGeo({ kind: geoFrom(e.code) } as Geo); return; }
        if (!offline(e)) { setGeo({ kind: 'idle' }); setMsg({ tone: 'critical', text: e.message }); return; }
      }
      setGeo({ kind: 'offline' });
    } finally {
      setBusy(false);
    }
  }

  if (d.device === 'PENDING' && !d.open) {
    return (
      <div className="dj-clock" data-state="pending">
        <p className="dj-clock-msg" role="status">Telefon kaydınız merkez onayı bekliyor</p>
        <p className="dj-small muted" style={{ margin: 0 }}>Onaylanınca bu ekrandan mesaiye başlayabilirsiniz. Merkezden kod aldıysanız girin.</p>
        <div className="dj-clock-actions">
          <Button variant="primary" disabled>Mesaiye başla</Button>
          <Button onClick={() => setRegister('new')}>Kodu gir</Button>
        </div>
        <RegisterDialog mode={register} onClose={() => setRegister(null)} onDone={async () => { setRegister(null); setHasKey(true); await reload(); }} />
      </div>
    );
  }
  if (d.device === 'NONE' || hasKey === false) {
    const reset = d.device === 'ACTIVE';
    return (
      <div className="dj-clock" data-state="no-device">
        <p className="dj-clock-msg" role="status">Bu telefon kayıtlı değil</p>
        <p className="dj-small muted" style={{ margin: 0 }}>{reset ? 'Bu tarayıcıda telefon anahtarı bulunamadı (tarayıcı verisi silinmiş olabilir). Yeni talep merkez onayıyla etkinleşir.' : 'Mesaiye telefondan başlamak için bu telefonu bir kez kaydedin. Kayıt merkez onayıyla veya merkezin verdiği kodla etkinleşir.'}</p>
        <div className="dj-clock-actions">
          {d.open ? null : <Button variant="primary" disabled data-testid="mesai-basla-pasif">Mesaiye başla</Button>}
          <Button variant={d.open ? 'primary' : undefined} onClick={() => setRegister(reset ? 'reset' : 'new')}>Cihaz talebi oluştur</Button>
        </div>
        <RegisterDialog mode={register} onClose={() => setRegister(null)} onDone={async () => { setRegister(null); setHasKey(true); await reload(); }} />
      </div>
    );
  }
  if (hasKey === null) return null;
  if (!d.open && !d.geo?.enabled) {
    return <p className="dj-small muted" role="status" style={{ margin: 0 }}>Bu şubede telefonla mesai kapalı. Çalışmanız şube yöneticisi tarafından girilir.</p>;
  }

  const result = msg ? <Alert tone={msg.tone} title={msg.text} /> : null;
  if (d.open) {
    const locating = geo.kind === 'locating';
    const onBreak = !!d.breaks?.openSince;
    return (
      <div className="dj-clock" data-state={onBreak ? 'break' : 'open'}>
        {result}
        <p className="dj-clock-msg" role="status">Başlangıç saati <strong>{hhmm(d.open.start)}</strong>{d.open.branchName ? ` · ${d.open.branchName}` : ''}</p>
        {d.breaks ? <BreakAction b={d.breaks} now={d.now} reload={reload} onMessage={setMsg} /> : null}
        {geo.kind === 'outside' ? <p className="dj-small" role="alert" style={{ margin: 0 }}>Mesaiyi bitirmek için şubede olmalısınız. Şubeden ayrıldıysanız “Yardım iste” ile saat düzeltmesi isteyin.</p> : null}
        {geo.kind === 'unsure' ? <p className="dj-small" role="alert" style={{ margin: 0 }}>Konum doğrulanamadı.</p> : null}
        {geo.kind === 'denied' ? <p className="dj-small" role="alert" style={{ margin: 0 }}>{DENIED_HELP}</p> : null}
        {geo.kind === 'offline' ? <p className="dj-small" role="alert" style={{ margin: 0 }}>Bağlantı kurulamadı.</p> : null}
        <Button variant={onBreak ? undefined : 'primary'} busy={busy} disabled={locating} onClick={() => void act()} data-testid="mesai-bitir">{locating ? 'Konum kontrol ediliyor' : geo.kind === 'offline' || geo.kind === 'unsure' || geo.kind === 'denied' ? 'Tekrar dene' : 'Mesaiyi bitir'}</Button>
        {needsGeo ? <p className="dj-small muted" style={{ margin: 0 }}>{PURPOSE}</p> : null}
        {geo.kind === 'outside' || geo.kind === 'unsure' || geo.kind === 'denied' ? <Link className="dj-linklike" href="/sube/mesai?yardim=1">Yardım iste</Link> : null}
        <Dialog open={confirmBreak} onClose={() => setConfirmBreak(false)} title="Açık molanız var">
          <p style={{ marginTop: 0 }}>Mesaiyi bitirirseniz molanız da şimdi biter. Molayı daha önce bitirmeyi unuttuysanız, mesaiyi kapattıktan sonra “Yardım iste” ile gerçek saati bildirin.</p>
          <div className="dj-clock-actions">
            <Button variant="primary" busy={busy} onClick={() => void act(true)} data-testid="mola-ile-bitir">Molayı ve mesaiyi bitir</Button>
            <Button onClick={() => setConfirmBreak(false)}>Vazgeç</Button>
          </div>
        </Dialog>
      </div>
    );
  }

  // Başlamadı: konum durumuna göre metin + tek ana eylem
  let text: string;
  let button: ReactNode;
  switch (geo.kind) {
    case 'locating':
      text = 'Konum kontrol ediliyor';
      button = <Button variant="primary" disabled busy>Mesaiye başla</Button>;
      break;
    case 'ok':
      text = 'Şubedesiniz';
      button = <Button variant="primary" busy={busy} onClick={() => void act()} data-testid="mesai-basla">Mesaiye başla</Button>;
      break;
    case 'outside':
      text = 'Şubeye ulaştığınızda mesainizi başlatabilirsiniz';
      button = <><Button variant="primary" disabled>Mesaiye başla</Button><Button onClick={() => void check()}>Tekrar kontrol et</Button></>;
      break;
    case 'unsure':
      text = 'Konum doğrulanamadı';
      button = <><Button variant="primary" disabled>Mesaiye başla</Button><Button onClick={() => void check()}>Tekrar dene</Button><Link className="dj-btn" href="/sube/mesai?yardim=1">Yardım iste</Link></>;
      break;
    case 'denied':
      text = 'Konum izni verilmedi';
      button = <><Button variant="primary" disabled>Mesaiye başla</Button><Button onClick={() => void check()}>Tekrar dene</Button><Link className="dj-btn" href="/sube/mesai?yardim=1">Yardım iste</Link></>;
      break;
    case 'offline':
      text = 'Bağlantı kurulamadı';
      button = <Button onClick={() => void check()}>Tekrar dene</Button>;
      break;
    case 'choose':
      text = 'Bugün iki şubede vardiyanız var. Hangi şubedesiniz?';
      button = <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{geo.branches.map((b) => <Button key={b.id} onClick={() => { setBranchId(b.id); void check(b.id); }}>{b.name}</Button>)}</div>;
      break;
    default:
      text = d.chooseBranch ? 'Bugün iki şubede vardiyanız var' : `Şubede olduğunuzu doğrulayınca mesaiye başlayabilirsiniz${d.geo?.branchName ? ` (${d.geo.branchName})` : ''}`;
      button = d.chooseBranch
        ? <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{d.chooseBranch.map((b) => <Button key={b.id} onClick={() => { setBranchId(b.id); void check(b.id); }}>{b.name}</Button>)}</div>
        : <Button variant="primary" onClick={() => void check()} data-testid="konum-kontrol">Konumu kontrol et</Button>;
  }
  return (
    <div className="dj-clock" data-state={geo.kind}>
      {result}
      <p className="dj-clock-msg" role="status" aria-live="polite">{text}</p>
      {geo.kind === 'denied' ? <p className="dj-small" style={{ margin: 0 }}>{DENIED_HELP}</p> : null}
      <div className="dj-clock-actions">{button}</div>
      <p className="dj-small muted" style={{ margin: 0 }}>{PURPOSE}</p>
    </div>
  );
}

/**
 * 09.33 mola: açık mesaide ikincil eylem "Molaya çık"; moladayken ana eylem "Molayı bitir". Konum istenmez, kayıtlı
 * telefon imzası istenir. Süreler sunucudan gelir; açık mola dakikası ekranda yerel saatle ilerletilir (kayıt sunucuda).
 * Planlanan mola yalnız bilgi: aşım kesinti veya disiplin işlemi değildir.
 */
function BreakAction({ b, now, reload, onMessage }: { b: BreakState; now?: string; reload: () => Promise<void> | void; onMessage: (m: { tone: Tone; text: string } | null) => void }) {
  const [busy, setBusy] = useState(false);
  const keyRef = useRef<string | null>(null);
  // Açık mola dakikası yerel saatle ilerletilir; sunucu verisi yenilenince (anahtar değişince) sıfırdan sayılır
  const dataKey = `${b.openSince ?? ''}|${b.totalMinutes}|${now ?? ''}`;
  const [elapsed, setElapsed] = useState<{ key: string; minutes: number }>({ key: dataKey, minutes: 0 });
  useEffect(() => {
    if (!b.openSince) return;
    const start = Date.now();
    const t = setInterval(() => setElapsed({ key: dataKey, minutes: Math.floor((Date.now() - start) / 60_000) }), 30_000);
    return () => clearInterval(t);
  }, [b.openSince, dataKey]);
  const extra = b.openSince && elapsed.key === dataKey ? elapsed.minutes : 0;
  const current = b.currentMinutes + extra;
  const total = b.totalMinutes + extra;
  const remaining = b.plannedMinutes > 0 ? Math.max(0, b.plannedMinutes - total) : null;
  async function toggle() {
    if (busy) return;
    setBusy(true);
    onMessage(null);
    keyRef.current ??= newKey();
    try {
      const { nonce } = await api<{ nonce: string }>('/benim/mesai/sinama', { method: 'POST', json: { action: 'BREAK' } });
      const signature = await signNonce(nonce, 'telefon');
      if (!signature) { onMessage({ tone: 'critical', text: 'Bu telefon doğrulanamadı. Sayfayı yenileyin.' }); return; }
      const r = await api<{ startedAt?: string; endedAt?: string }>(b.openSince ? '/benim/mola/bitir' : '/benim/mola/basla', { method: 'POST', json: { key: keyRef.current, proof: { nonce, signature } } });
      keyRef.current = null;
      onMessage(b.openSince ? { tone: 'good', text: `Molanız ${hhmm(r.endedAt)} itibarıyla bitti.` } : { tone: 'good', text: `Molanız ${hhmm(r.startedAt)} itibarıyla başladı.` });
      await reload();
    } catch (e) {
      onMessage({ tone: 'critical', text: e instanceof ApiError && !offline(e) ? e.message : 'Bağlantı kurulamadı. Tekrar deneyin.' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="dj-break" data-state={b.openSince ? 'on' : 'off'}>
      {b.openSince ? (
        <p className="dj-clock-msg" role="status" aria-live="polite" style={{ margin: 0 }}>Moladasınız · başlangıç {hhmm(b.openSince)} · <strong>{current} dk</strong></p>
      ) : null}
      <dl className="dj-break-sum">
        <div><dt>Bugünkü mola</dt><dd>{total} dk{b.count > 1 ? ` (${b.count} mola)` : ''}</dd></div>
        <div><dt>Planlanan</dt><dd>{b.plannedMinutes ? `${b.plannedMinutes} dk` : 'Yok'}</dd></div>
        {remaining != null ? <div><dt>Kalan</dt><dd>{remaining} dk</dd></div> : null}
      </dl>
      {b.plannedMinutes > 0 && total > b.plannedMinutes ? <p className="dj-small" role="note" style={{ margin: 0 }}>Planlanan mola süresini {total - b.plannedMinutes} dk aştınız. Bu yalnız bilgidir.</p> : null}
      <Button variant={b.openSince ? 'primary' : undefined} busy={busy} onClick={() => void toggle()} data-testid={b.openSince ? 'mola-bitir' : 'mola-basla'}>{b.openSince ? 'Molayı bitir' : 'Molaya çık'}</Button>
    </div>
  );
}

function platformLabel() {
  if (typeof navigator === 'undefined') return 'Telefon';
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android telefon';
  return 'Telefon';
}

/** Telefon kaydı: dışa aktarılamayan anahtar bu tarayıcıda üretilir; sunucuya yalnız açık anahtar gider */
function RegisterDialog({ mode, onClose, onDone }: { mode: null | 'new' | 'reset'; onClose: () => void; onDone: () => Promise<void> }) {
  const [label, setLabel] = useState(platformLabel);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      if (!deviceKeySupported()) throw new Error('Bu tarayıcı güvenli telefon anahtarı üretemiyor. Güncel Safari veya Chrome ile açın.');
      const publicKey = await createDeviceKey('telefon');
      const r = await api<{ status: string }>('/benim/cihaz/talep', { method: 'POST', json: { publicKey, label: label.trim(), code: code.trim() || undefined, reason: mode === 'reset' ? 'BROWSER_RESET' : null } });
      if (r.status === 'ACTIVE') await onDone();
      else setSent('Talebiniz merkeze iletildi. Onaylanınca bu ekrandan mesaiye başlayabilirsiniz.');
    } catch (x) {
      setErr(x instanceof ApiError || x instanceof Error ? x.message : 'Talep gönderilemedi');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={!!mode} onClose={onClose} title="Bu telefonu kaydet">
      {sent ? (
        <div className="stack"><Alert tone="good" title="Talep gönderildi">{sent}</Alert><Button onClick={() => void onDone()}>Tamam</Button></div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <p className="dj-small muted" style={{ margin: 0 }}>Her kişinin bir kayıtlı telefonu olur. Yeni telefon onaylanınca eskisi kapanır. Telefonun seri numarası veya parmak izi alınmaz.</p>
          <Field label="Telefon adı" required hint="Örnek: Ayşe'nin iPhone'u">{(id) => <input id={id} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} required />}</Field>
          <Field label="Merkezin verdiği kod" optional hint="Kodunuz varsa telefon hemen etkinleşir. Yoksa boş bırakın, talep merkez onayına gider.">{(id) => <input id={id} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={9} autoComplete="one-time-code" inputMode="text" placeholder="XXXX-XXXX" />}</Field>
          {err ? <Alert tone="critical" title="Kaydedilemedi">{err}</Alert> : null}
          <Button variant="primary" type="submit" busy={busy}>{code.trim() ? 'Kodla kaydet' : 'Talebi gönder'}</Button>
        </form>
      )}
    </Dialog>
  );
}

/** 09.28 Bugünkü işlerim: Tamamla / Sorun bildir (not isteğe bağlı). Bağlı görev gerçek kayıtla tamamlanır. */
export function TodayTasks({ tasks, onChanged }: { tasks: NonNullable<MobilePanelData['tasks']>; onChanged: () => Promise<void> | void }) {
  const [problem, setProblem] = useState<TaskItem | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const items = tasks.items.filter((t) => t.status !== 'CANCELLED');
  async function mark(t: TaskItem, kind: 'tamamla' | 'sorun', n?: string) {
    setErr(null);
    try {
      await api(`/benim/gorevler/${t.id}/${kind}`, { method: 'POST', json: { note: n?.trim() || null } });
      setProblem(null);
      setNote('');
      await onChanged();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Kaydedilemedi, tekrar deneyin');
    }
  }
  return (
    <Card title={`Bugünkü işlerim ${tasks.progress.done}/${tasks.progress.total}`} id="islerim">
      {err ? <Alert tone="critical" title={err} /> : null}
      {items.length ? (
        <ul className="dj-task-list">
          {items.map((t) => (
            <li key={t.id} data-status={t.status}>
              <span className="dj-task-title">{t.status === 'DONE' ? <span aria-hidden="true">✓ </span> : null}{t.title}{t.note ? <><br /><span className="dj-small muted">{t.note}</span></> : null}</span>
              {t.status === 'DONE' ? <StatusBadge tone="good">Tamamlandı</StatusBadge> : t.linked ? (
                <Link className="dj-btn" data-size="sm" href={`/sube/teslimat?id=${t.linked.id}`}>Mal kabulünü aç</Link>
              ) : (
                <span className="dj-task-act">
                  {t.status === 'PROBLEM' ? <StatusBadge tone="warning">Sorun bildirildi</StatusBadge> : null}
                  <Button size="sm" variant="primary" onClick={() => void mark(t, 'tamamla')}>Tamamla</Button>
                  {t.status !== 'PROBLEM' ? <Button size="sm" onClick={() => { setProblem(t); setNote(''); }}>Sorun bildir</Button> : null}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : <EmptyState title="Bugün için atanmış iş yok" reason="Yöneticiniz iş eklediğinde burada görünür." />}
      <Dialog open={!!problem} onClose={() => setProblem(null)} title="Sorun bildir">
        {problem ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void mark(problem, 'sorun', note); }}>
            <p style={{ margin: 0 }}><strong>{problem.title}</strong></p>
            <Field label="Not" optional hint="Yöneticinize kısa bilgi (en çok 300 karakter)">{(id) => <textarea id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={3} />}</Field>
            <Button variant="primary" type="submit">Sorunu bildir</Button>
          </form>
        ) : null}
      </Dialog>
    </Card>
  );
}

export const fmtDay = (d: string) => date(d);
