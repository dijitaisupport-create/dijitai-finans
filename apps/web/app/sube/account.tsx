'use client';
/**
 * Paket 09.23: şube personeli hesabı ve ortak cihaz oturumu.
 * - Ortak cihaz: hareketsizlikte ekran kilidi (şube ayarı, varsayılan 2 dk), sunucu daha uzun hareketsizlikte
 *   oturumu kapatır (varsayılan 15 dk). "Çıkış / Personel değiştir" sunucu oturumunu kapatır, ekranı ve
 *   tarayıcı önbelleğini temizleyip giriş ekranını yeniden yükler.
 * - Kart oturumunda şube yöneticisi yetkisi için ek doğrulama (parola veya geçiş anahtarı).
 * - Kişisel telefon: "Bu telefonda hızlı giriş ayarla" (geçiş anahtarı) ve ilk PIN.
 */
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { api, ApiError, LOCKED_EVENT } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { Alert, Button, Card, Field } from '@/components/ui';
import { PasskeyManager, PinPad, usePasskeySupport } from '@/components/quick-login';

export interface Terminal {
  lockMinutes: number;
  closeMinutes: number;
  canResume: boolean;
}

/** Çıkış / Personel değiştir: sunucu oturumu kapanır, istemci durumu ve önbellek silinir, sayfa yeniden yüklenir */
export async function switchUser(to = '/sube/giris') {
  await api('/auth/cikis', { method: 'POST' }).catch(() => undefined);
  try {
    window.sessionStorage.clear();
  } catch {
    /* depolama kapalı olabilir */
  }
  try {
    if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k);
  } catch {
    /* önbellek erişimi yok */
  }
  // replace: geri tuşuyla önceki kişinin ekranına dönülmez
  window.location.replace(to);
}

/**
 * Ortak cihaz koruması: hareketsizlikte kilit ekranı; sunucu 423 dönerse de kilit ekranı açılır. Geri tuşu veya
 * sayfa önbelleğinden dönüşte sayfa sunucudan yeniden yüklenir (önceki kişinin verisi gösterilmez).
 */
export function TerminalGuard({ terminal, locked: initiallyLocked }: { terminal: Terminal; locked?: boolean }) {
  const [locked, setLocked] = useState(!!initiallyLocked);
  const last = useRef(0);
  const lock = useCallback(() => {
    setLocked(true);
    void api('/auth/kilitle', { method: 'POST' }).catch(() => undefined);
  }, []);
  useEffect(() => {
    last.current = Date.now();
    const bump = () => {
      last.current = Date.now();
    };
    const evs = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const onLocked = () => setLocked(true);
    window.addEventListener(LOCKED_EVENT, onLocked);
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onShow);
    const t = window.setInterval(() => {
      if (!locked && Date.now() - last.current > terminal.lockMinutes * 60_000) lock();
    }, 5_000);
    return () => {
      evs.forEach((e) => window.removeEventListener(e, bump));
      window.removeEventListener(LOCKED_EVENT, onLocked);
      window.removeEventListener('pageshow', onShow);
      window.clearInterval(t);
    };
  }, [terminal.lockMinutes, locked, lock]);
  if (!locked) return null;
  return <LockScreen canResume={terminal.canResume} closeMinutes={terminal.closeMinutes} onResume={() => { last.current = Date.now(); setLocked(false); window.location.reload(); }} />;
}

function LockScreen({ canResume, closeMinutes, onResume }: { canResume: boolean; closeMinutes: number; onResume: () => void }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  async function resume(e?: FormEvent) {
    e?.preventDefault();
    if (busy || pin.length !== 6) return;
    setBusy(true);
    setErr(null);
    try {
      await api('/auth/kilit-ac', { method: 'POST', json: { pin } });
      onResume();
    } catch (x) {
      const a = x instanceof ApiError ? x : null;
      if (a?.status === 401 && a.code !== 'VERIFY_FAILED') return void switchUser();
      setErr(a?.message ?? 'Sunucuya ulaşılamadı');
      setPin('');
      setBusy(false);
    }
  }
  return (
    // Kilit ekranı arkadaki içeriği tamamen örter ve Esc ile kapanmaz; yalnız PIN veya personel değiştirme
    <dialog ref={ref} className="dj-lock" aria-labelledby="kilit-baslik" onCancel={(e) => e.preventDefault()}>
      <form onSubmit={resume} className="stack dj-auth-form" noValidate>
        <div>
          <p className="dj-eyebrow" data-tone="brand">Ortak şube cihazı</p>
          <h1 id="kilit-baslik">Ekran kilitlendi</h1>
          <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>
            {canResume ? `Devam etmek için PIN’inizi girin. Siz değilseniz “Çıkış / Personel değiştir”e dokunun. ${closeMinutes} dakika işlem yapılmazsa oturum kapanır.` : 'Devam etmek için yeniden giriş yapın.'}
          </p>
        </div>
        {err ? <Alert tone="critical" title="Kilit açılamadı">{err}</Alert> : null}
        {canResume ? (
          <>
            <PinPad id="kilit-pin" label="PIN (6 hane)" value={pin} onChange={setPin} length={6} autoFocus onSubmit={() => void resume()} />
            <Button variant="primary" type="submit" busy={busy} disabled={pin.length !== 6}>Devam et</Button>
          </>
        ) : null}
        <Button type="button" variant={canResume ? undefined : 'primary'} onClick={() => void switchUser()} data-testid="personel-degistir">Çıkış / Personel değiştir</Button>
      </form>
    </dialog>
  );
}

/** Kart oturumunda şube yöneticisi işlemleri için ek doğrulama */
export function StepUpCard({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const passkey = usePasskeySupport();
  async function withPassword(e: FormEvent) {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setErr(null);
    try {
      await api('/auth/yonetici-dogrula', { method: 'POST', json: { password } });
      setPassword('');
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : 'Sunucuya ulaşılamadı');
    } finally {
      setBusy(false);
    }
  }
  async function withPasskey() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const o = await api<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/auth/yonetici-dogrula/secenekler', { method: 'POST' });
      const response = await startAuthentication({ optionsJSON: o.options });
      await api('/auth/yonetici-dogrula', { method: 'POST', json: { challengeId: o.challengeId, response } });
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : 'Geçiş anahtarı onaylanmadı. Parolanızı kullanın.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Yönetici işlemleri için doğrulayın" subtitle="Kartla girişte şube yöneticisi yetkileri kapalı gelir. Ekip, vardiya ve onay ekranları için kimliğinizi bir kez daha doğrulayın.">
      <form onSubmit={withPassword} className="stack" noValidate>
        {err ? <Alert tone="critical" title="Doğrulanamadı">{err}</Alert> : null}
        <Field label="Parolanız">{(id) => <input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <Button variant="primary" type="submit" busy={busy} disabled={!password}>Parolayla doğrula</Button>
        {passkey ? <Button type="button" onClick={() => void withPasskey()} disabled={busy}>Geçiş anahtarıyla doğrula</Button> : null}
        <p className="muted dj-small">Ekran kilitlenince veya çıkış yapınca yönetici yetkisi yeniden kapanır.</p>
      </form>
    </Card>
  );
}

/** Kişisel telefonda (ortak cihaz değil) geçiş anahtarı yoksa tek seferlik kurulum önerisi */
export function QuickSetupHint({ onOpen }: { onOpen: () => void }) {
  const supported = usePasskeySupport();
  const list = useApi<{ id: string }[]>(supported ? '/auth/gecis-anahtarlari' : null);
  if (!supported || list.loading || !list.data || list.data.length) return null;
  return (
    <Alert tone="info" title="Bu telefonda hızlı giriş ayarla">
      Bir kez ayarlayın; sonraki girişlerde kullanıcı adı ve parola yerine parmak izi, yüz veya ekran kilidinizi kullanın.{' '}
      <button className="dj-linklike" onClick={onOpen}>Hızlı girişi ayarla</button>
    </Alert>
  );
}

function PinForm({ initial }: { initial: boolean }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (next !== next2) return setMsg({ tone: 'critical', text: 'Yeni PIN’i iki kez aynı girin.' });
    setBusy(true);
    setMsg(null);
    try {
      if (initial) await api('/auth/kart/ilk-pin', { method: 'POST', json: { newPin: next } });
      else await api('/auth/kart/pin', { method: 'POST', json: { currentPin: cur, newPin: next } });
      setMsg({ tone: 'good', text: initial ? 'PIN belirlendi. Artık kartınızı şubedeki yetkili cihazda okutup bu PIN’le giriş yapabilirsiniz.' : 'PIN değiştirildi. Bir sonraki girişte yeni PIN’inizi kullanın.' });
      setCur('');
      setNext('');
      setNext2('');
    } catch (err) {
      setMsg({ tone: 'critical', text: err instanceof ApiError ? err.message : 'PIN kaydedilemedi' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="stack" noValidate>
      {msg ? <Alert tone={msg.tone} title={msg.tone === 'good' ? 'Tamam' : 'Yapılamadı'}>{msg.text}</Alert> : null}
      {initial ? null : <PinPad id="pin-mevcut" label="Mevcut PIN" value={cur} onChange={setCur} />}
      <PinPad id="pin-yeni" label="Yeni PIN (6 hane)" value={next} onChange={setNext} />
      <PinPad id="pin-yeni2" label="Yeni PIN tekrar" value={next2} onChange={setNext2} />
      <p className="muted dj-small">Kolay tahmin edilen PIN’ler (111111, 123456, doğum tarihi) kabul edilmez.</p>
      <Button variant="primary" type="submit" busy={busy} disabled={(!initial && cur.length !== 6) || next.length !== 6}>{initial ? 'PIN’i belirle' : 'PIN’i değiştir'}</Button>
    </form>
  );
}

interface MyCard {
  card: { card: string; state: string; stateLabel: string; canSetPin: boolean } | null;
}

function CardSection() {
  const mine = useApi<MyCard>('/auth/kartim');
  const c = mine.data?.card;
  if (!c) return null;
  return (
    <Card title="Giriş kartım" subtitle={`Kart ${c.card} · ${c.stateLabel}. PIN’inizi kimseyle paylaşmayın; unutursanız merkez yöneticisi sıfırlar.`}>
      {c.state === 'ACTIVE' ? <PinForm initial={false} /> : c.canSetPin ? <PinForm initial /> : c.state === 'AWAITING_ACTIVATION' ? (
        <p className="muted">Kartınızı şubedeki yetkili cihazda okutun ve kâğıttaki etkinleştirme koduyla PIN’inizi belirleyin.</p>
      ) : (
        <p className="muted">Bu kart şu an kullanılamıyor. Merkez yöneticisine başvurun.</p>
      )}
    </Card>
  );
}

export function BranchAccount({ sharedDevice }: { via?: string; sharedDevice?: boolean }) {
  return (
    <div className="stack">
      <CardSection />
      <PasskeyManager sharedDevice={sharedDevice} />
    </div>
  );
}
