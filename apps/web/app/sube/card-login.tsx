'use client';
/**
 * Paket 09.23: yetkili şube cihazında kişisel QR kart + 6 haneli PIN ile giriş.
 * Akış: kartı okut → (kimlik gösterilmeden) PIN; ilk kullanımda etkinleştirme kodu + yeni PIN → şube paneli.
 * Kart içeriği yalnız bellekte ve POST gövdesinde; adrese, yerel depolamaya veya günlüğe yazılmaz.
 * Okutma isteği 3 dakika geçerli ve tek kullanımlıktır; cihaz her okutmada kendi anahtarıyla imza atar.
 */
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Alert, Button, Loading } from '@/components/ui';
import { PinPad, QrScanner, useStartedAt } from '@/components/quick-login';
import { requestKey, signNonce } from '@/lib/device-key';

interface Pending {
  requestId: string;
  mode: 'PIN' | 'ACTIVATE';
  card: string;
  expiresAt: string;
}
type Err = { title: string; text: string };

const TITLES: Record<string, string> = {
  CARD_LOCKED: 'Bir süre bekleyin',
  DEVICE_LOCKED: 'Cihaz bekletiliyor',
  SHIFT_REQUIRED: 'Vardiya dışında',
  PIN_WEAK: 'Daha güçlü bir PIN seçin',
  CARD_REJECTED: 'Kart kullanılamıyor',
  SCAN_EXPIRED: 'Süre doldu',
  SCAN_USED: 'Kartı yeniden okutun',
  DEVICE_PROOF: 'Cihaz doğrulanamadı',
  DEVICE_REQUIRED: 'Cihaz yetkili değil',
  QUICK_LOGIN_BRANCH_OFF: 'Kartla giriş kapalı',
};

export function CardLogin({ branchName, onPassword }: { branchName: string; onPassword?: () => void }) {
  const elapsed = useStartedAt();
  const [scan, setScan] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [checking, setChecking] = useState(false);
  const [pin, setPin] = useState('');
  const [code, setCode] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPin2, setNewPin2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Err | null>(null);
  const [welcome, setWelcome] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const attempt = useRef<string | null>(null);

  const clear = useCallback(() => {
    setPending(null);
    setPin('');
    setCode('');
    setNewPin('');
    setNewPin2('');
    setLeft(null);
    attempt.current = null;
  }, []);

  // Doğrulama isteğinin kalan süresi; dolunca ekran sıfırlanır (kimlik ekranda kalmaz)
  useEffect(() => {
    if (!pending) return;
    const tick = () => {
      const s = Math.max(0, Math.round((new Date(pending.expiresAt).getTime() - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) {
        clear();
        setError({ title: 'Süre doldu', text: 'Okutma 3 dakika içinde tamamlanmadı. Kartınızı yeniden okutun.' });
      }
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [pending, clear]);

  const onCard = useCallback(async (payload: string) => {
    setScan(false);
    setError(null);
    setChecking(true);
    try {
      const { nonce } = await api<{ nonce: string }>('/auth/cihaz/sinama', { method: 'POST' });
      const signature = await signNonce(nonce);
      if (!signature) throw new ApiError(401, 'DEVICE_PROOF', 'Bu tarayıcıda cihaz anahtarı bulunamadı. Merkezden cihazı yeniden eşleştirmesini isteyin.');
      const r = await api<Pending>('/auth/kart/okut', { method: 'POST', json: { card: payload, scanKey: requestKey(), proof: { nonce, signature } } });
      setPending(r);
    } catch (e) {
      const a = e instanceof ApiError ? e : null;
      setError({ title: (a && TITLES[a.code]) ?? 'Kart okunamadı', text: a?.message ?? 'Sunucuya ulaşılamadı. Bağlantıyı kontrol edip kartı yeniden okutun.' });
    } finally {
      setChecking(false);
    }
  }, []);

  async function cancel() {
    const p = pending;
    clear();
    setError(null);
    if (p) await api('/auth/kart/vazgec', { method: 'POST', json: { requestId: p.requestId } }).catch(() => undefined);
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy || !pending) return;
    setError(null);
    const activate = pending.mode === 'ACTIVATE';
    if (activate) {
      if (!/^\d{6}$/.test(code)) return setError({ title: 'Etkinleştirme kodu eksik', text: 'Kartla birlikte verilen kâğıttaki 6 haneli kodu girin.' });
      if (!/^\d{6}$/.test(newPin)) return setError({ title: 'PIN eksik', text: 'Yeni PIN tam 6 haneli olmalı.' });
      if (newPin !== newPin2) return setError({ title: 'PIN’ler aynı değil', text: 'Yeni PIN’i iki kez aynı girin.' });
    } else if (!/^\d{6}$/.test(pin)) return setError({ title: 'PIN eksik', text: '6 haneli PIN’inizi girin.' });
    setBusy(true);
    // Aynı deneme bağlantı kesilip yeniden gönderilirse aynı anahtarla gider (ikinci oturum veya ek hata sayılmaz)
    attempt.current ??= requestKey();
    try {
      const r = await api<{ home: string; greeting: string; shift: { start: string; end: string } | null }>('/auth/kart/dogrula', {
        method: 'POST',
        json: { requestId: pending.requestId, attemptKey: attempt.current, durationMs: elapsed(), ...(activate ? { activationCode: code, newPin } : { pin }) },
      });
      setWelcome(`Hoş geldiniz, ${r.greeting}.${r.shift ? ` Vardiyanız ${r.shift.start}–${r.shift.end}.` : ''}`);
      window.location.replace(r.home);
    } catch (err) {
      const a = err instanceof ApiError ? err : null;
      if (a && a.status !== 0) attempt.current = null; // sunucu yanıt verdi: sonraki deneme yeni anahtarla
      setError({ title: (a && TITLES[a.code]) ?? 'Giriş yapılamadı', text: a?.message ?? 'Sunucuya ulaşılamadı. Tekrar deneyin; aynı deneme yeniden gönderilir.' });
      setPin('');
      if (a?.code === 'PIN_WEAK') {
        setNewPin('');
        setNewPin2('');
      }
      if (a && ['CARD_LOCKED', 'CARD_REJECTED', 'SCAN_EXPIRED', 'SCAN_USED', 'SHIFT_REQUIRED', 'DEVICE_LOCKED', 'DEVICE_REQUIRED'].includes(a.code)) clear();
      setBusy(false);
    }
  }

  if (welcome)
    return (
      <div className="stack dj-auth-form" role="status">
        <h1>{welcome}</h1>
        <Loading label="Şube paneli açılıyor…" />
      </div>
    );

  if (checking) return <Loading label="Kart denetleniyor…" />;

  if (pending) {
    const activate = pending.mode === 'ACTIVATE';
    return (
      <form onSubmit={submit} className="stack dj-auth-form" aria-labelledby="kart-baslik" noValidate>
        <div>
          <p className="dj-eyebrow" data-tone="brand">{branchName} · Kartla giriş</p>
          <h1 id="kart-baslik">{activate ? 'Kartınızı etkinleştirin' : 'PIN’inizi girin'}</h1>
          <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>
            {activate ? 'Kartınızı ilk kez kullanıyorsunuz. Kâğıttaki etkinleştirme kodunu girin ve kendi 6 haneli PIN’inizi belirleyin.' : 'Kart okundu. 6 haneli PIN’inizi girin. Kart sizin değilse “Vazgeç”e dokunun.'}
          </p>
        </div>
        {error ? <Alert tone="critical" title={error.title}>{error.text}</Alert> : null}
        {activate ? (
          <>
            <PinPad id="kart-kod" label="Etkinleştirme kodu (6 hane)" value={code} onChange={setCode} length={6} autoFocus />
            <PinPad id="kart-yeni" label="Yeni PIN (6 hane)" value={newPin} onChange={setNewPin} length={6} />
            <PinPad id="kart-yeni2" label="Yeni PIN tekrar" value={newPin2} onChange={setNewPin2} length={6} onSubmit={() => void submit()} />
            <p className="muted dj-small">111111, 123456, doğum tarihi veya yıl gibi kolay tahmin edilen PIN’ler kabul edilmez.</p>
          </>
        ) : (
          <PinPad id="kart-pin" label="PIN (6 hane)" value={pin} onChange={setPin} length={6} autoFocus onSubmit={() => void submit()} />
        )}
        <Button variant="primary" type="submit" busy={busy}>{activate ? 'PIN’i kaydet ve giriş yap' : 'Giriş yap'}</Button>
        <Button type="button" onClick={() => void cancel()}>Vazgeç</Button>
        <p className="muted dj-small" aria-live="off">
          Kart {pending.card}
          {left !== null ? ` · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} içinde tamamlayın` : ''} · Kartınızı kaybettiyseniz hemen şube yöneticinize bildirin.
        </p>
      </form>
    );
  }

  return (
    <div className="stack dj-auth-form">
      <div>
        <p className="dj-eyebrow" data-tone="brand">Dijitai | Finans · Yetkili şube cihazı</p>
        <h1>{branchName}</h1>
        <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>Kişisel kartınızı okutun ve 6 haneli PIN’inizi girin. Kullanıcı adı ve parola gerekmez.</p>
      </div>
      {error ? <Alert tone="critical" title={error.title}>{error.text}</Alert> : null}
      {scan ? (
        <QrScanner onCard={(p) => void onCard(p)} onCancel={() => setScan(false)} />
      ) : (
        <Button variant="primary" type="button" onClick={() => { setError(null); setScan(true); }} data-testid="kart-okut">Kartımı okut</Button>
      )}
      {onPassword ? <Button type="button" variant="ghost" onClick={onPassword}>Kullanıcı adı ve parolayla giriş yap</Button> : null}
    </div>
  );
}
