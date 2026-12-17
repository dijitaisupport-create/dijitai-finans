'use client';
/**
 * Paket 09.23: yetkili şube cihazında kişisel QR kart + kısa PIN ile giriş.
 * Akış: kart okut → adın baş harfiyle onay → PIN (ilk kullanımda etkinleştirme kodu + yeni PIN) → şube paneli.
 * Kart belirteci yalnız bellekte tutulur; adres çubuğundan hemen silinir.
 */
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Alert, Button, Loading } from '@/components/ui';
import { PasskeyLoginButton, PinPad, QrScanner, useStartedAt } from '@/components/quick-login';

interface Preview {
  name: string;
  branchName: string;
  needsActivation: boolean;
  lockedUntil: string | null;
  cardNo: string;
}

export function CardLogin({ initialToken, branchName, onPassword }: { initialToken?: string | null; branchName: string; onPassword?: () => void }) {
  const elapsed = useStartedAt();
  const [token, setToken] = useState<string | null>(initialToken ?? null);
  const [scan, setScan] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pin, setPin] = useState('');
  const [code, setCode] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPin2, setNewPin2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const [welcome, setWelcome] = useState<string | null>(null);

  const reset = useCallback(() => {
    setToken(null);
    setPreview(null);
    setPin('');
    setCode('');
    setNewPin('');
    setNewPin2('');
    setError(null);
  }, []);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    void (async () => {
      try {
        const p = await api<Preview>('/auth/kart/kontrol', { method: 'POST', json: { token } });
        if (alive) setPreview(p);
      } catch (e) {
        if (!alive) return;
        setError({ title: 'Kart kullanılamıyor', text: e instanceof ApiError ? e.message : 'Sunucuya ulaşılamadı' });
        setToken(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [token]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy || !token || !preview) return;
    setError(null);
    if (preview.needsActivation) {
      if (!/^\d{6}$/.test(code)) return setError({ title: 'Etkinleştirme kodu eksik', text: 'Kartla birlikte verilen kâğıttaki 6 haneli kodu girin.' });
      if (!/^\d{4,6}$/.test(newPin)) return setError({ title: 'PIN eksik', text: 'Yeni PIN 4–6 haneli olmalı.' });
      if (newPin !== newPin2) return setError({ title: 'PIN’ler aynı değil', text: 'Yeni PIN’i iki kez aynı girin.' });
    } else if (!/^\d{4,6}$/.test(pin)) return setError({ title: 'PIN eksik', text: 'PIN’inizi girin (4–6 hane).' });
    setBusy(true);
    try {
      const r = await api<{ home: string; greeting: string; shift: { start: string; end: string } | null }>('/auth/kart', {
        method: 'POST',
        json: preview.needsActivation ? { token, activationCode: code, newPin, durationMs: elapsed() } : { token, pin, durationMs: elapsed() },
      });
      setWelcome(`Hoş geldiniz, ${r.greeting}.${r.shift ? ` Vardiyanız ${r.shift.start}–${r.shift.end}.` : ''}`);
      window.location.replace(r.home);
    } catch (err) {
      const a = err instanceof ApiError ? err : null;
      const title = a?.code === 'CARD_LOCKED' ? 'Kart kilitlendi' : a?.code === 'SHIFT_REQUIRED' ? 'Vardiya dışında' : a?.code === 'PIN_WEAK' ? 'Daha güçlü bir PIN seçin' : 'Giriş yapılamadı';
      setError({ title, text: a?.message ?? 'Sunucuya ulaşılamadı' });
      setPin('');
      if (a?.code === 'PIN_WEAK') {
        setNewPin('');
        setNewPin2('');
      }
      if (a?.code === 'CARD_LOCKED' || a?.code === 'CARD_REVOKED' || a?.code === 'DEVICE_REQUIRED') setPreview((p) => (p ? { ...p, lockedUntil: a.code === 'CARD_LOCKED' ? 'kilitli' : p.lockedUntil } : p));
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

  if (token && !preview && !error) return <Loading label="Kart denetleniyor…" />;

  if (preview)
    return (
      <form onSubmit={submit} className="stack dj-auth-form" aria-labelledby="kart-baslik" noValidate>
        <div>
          <p className="dj-eyebrow" data-tone="brand">{preview.branchName} · Kartla giriş</p>
          <h1 id="kart-baslik">Merhaba, {preview.name}</h1>
          <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>
            {preview.needsActivation ? 'Kartınızı ilk kez kullanıyorsunuz. Kâğıttaki etkinleştirme kodunu girin ve kendi PIN’inizi belirleyin.' : 'PIN’inizi girin. Siz değilseniz “Başka kart okut”a dokunun.'}
          </p>
        </div>
        {error ? <Alert tone="critical" title={error.title}>{error.text}</Alert> : null}
        {preview.lockedUntil ? (
          <Alert tone="warning" title="Kart kilitli">Çok fazla hatalı deneme yapıldı. Bir süre sonra tekrar deneyin ya da merkez yöneticisinden kilidi açmasını isteyin.</Alert>
        ) : preview.needsActivation ? (
          <>
            <PinPad id="kart-kod" label="Etkinleştirme kodu (6 hane)" value={code} onChange={setCode} length={6} autoFocus />
            <PinPad id="kart-yeni" label="Yeni PIN (4–6 hane)" value={newPin} onChange={setNewPin} length={6} />
            <PinPad id="kart-yeni2" label="Yeni PIN tekrar" value={newPin2} onChange={setNewPin2} length={6} onSubmit={() => void submit()} />
            <p className="muted dj-small">1111, 1234 veya doğum yılı gibi kolay tahmin edilen PIN’ler kabul edilmez.</p>
          </>
        ) : (
          <PinPad id="kart-pin" label="PIN" value={pin} onChange={setPin} length={6} autoFocus onSubmit={() => void submit()} />
        )}
        {!preview.lockedUntil ? <Button variant="primary" type="submit" busy={busy}>{preview.needsActivation ? 'PIN’i kaydet ve giriş yap' : 'Giriş yap'}</Button> : null}
        <Button type="button" onClick={reset}>Başka kart okut</Button>
        <p className="muted dj-small">Kart no {preview.cardNo} · Kartınızı kaybettiyseniz hemen şube yöneticinize veya merkeze bildirin.</p>
      </form>
    );

  return (
    <div className="stack dj-auth-form">
      <div>
        <p className="dj-eyebrow" data-tone="brand">Dijitai | Finans · Yetkili şube cihazı</p>
        <h1>{branchName}</h1>
        <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>Kişisel kartınızı okutun ve PIN’inizi girin. Kullanıcı adı ve parola gerekmez.</p>
      </div>
      {error ? <Alert tone="critical" title={error.title}>{error.text}</Alert> : null}
      {scan ? (
        <QrScanner onToken={(t) => { setScan(false); setError(null); setToken(t); }} onCancel={() => setScan(false)} />
      ) : (
        <Button variant="primary" type="button" onClick={() => { setError(null); setScan(true); }} data-testid="kart-okut">Kartımı okut</Button>
      )}
      <PasskeyLoginButton elapsed={elapsed} onError={(m) => setError(m ? { title: 'Geçiş anahtarı', text: m } : null)} />
      {onPassword ? <Button type="button" variant="ghost" onClick={onPassword}>E-posta ve parolayla giriş yap</Button> : null}
    </div>
  );
}
