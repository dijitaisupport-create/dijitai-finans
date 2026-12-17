'use client';
import { Brandmark } from '@/components/brand';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type { Me } from '@/lib/hooks';
import { LINK_KEY } from '@/lib/branch';
import { Alert, Button, Field, Loading } from '@/components/ui';
import { CardPasskeyLogin, PasskeyLoginButton, usePasskeySupport, useStartedAt } from '@/components/quick-login';
import { CardLogin } from '../card-login';


/**
 * Şube QR girişi. Bağlantı yalnız şubeyi belirler; herkes kendi e-posta ve parolasıyla girer (ortak parola yok).
 * Bağlantı geçersizse ya da süresi dolduysa açık bir uyarı gösterilir.
 * Paket 09.23: bu tarayıcı yetkili şube cihazıysa önce kişisel kart + PIN ekranı açılır; bağlantı gerekmez.
 */
function BranchLogin() {
  const params = useSearchParams();
  const elapsed = useStartedAt();
  const [device, setDevice] = useState<{ trusted: boolean; branchName?: string } | null>(null);
  const [passwordMode, setPasswordMode] = useState(params.get('parola') === '1');
  const passkey = usePasskeySupport();
  const [cardPasskey, setCardPasskey] = useState(false);
  useEffect(() => {
    let alive = true;
    void api<{ trusted: boolean; branchName?: string }>('/auth/cihaz').then((d) => alive && setDevice(d), () => alive && setDevice({ trusted: false }));
    return () => { alive = false; };
  }, []);
  const [token, setToken] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      await Promise.resolve();
      let stored: string | null = null;
      try { stored = window.localStorage.getItem(LINK_KEY); } catch { /* depolama kapalı olabilir */ }
      const t = params.get('b') ?? stored;
      if (!alive) return;
      if (!t) { setLinkError('none'); return; }

      setToken(t);
      try {
        const r = await api<{ branchName: string }>(`/auth/sube-baglantisi/${encodeURIComponent(t)}`);
        if (alive) setBranch(r.branchName);
      } catch (e) {
        if (!alive) return;
        setLinkError(e instanceof ApiError ? e.message : 'Sunucuya ulaşılamadı');
        if (!params.get('b')) try { window.localStorage.removeItem(LINK_KEY); } catch { /* */ }
      }
    })();
    return () => { alive = false; };
  }, [params]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || (!token && !device?.trusted)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Me>('/auth/giris', { method: 'POST', json: { email, password, ...(token && branch ? { branchLink: token } : {}), durationMs: elapsed() } });
      if (token && branch) try { window.localStorage.setItem(LINK_KEY, token); } catch { /* */ }
      window.location.replace(r.home);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sunucuya ulaşılamadı');
      setBusy(false);
    }
  }

  const deviceMode = !!device?.trusted && !params.get('b');
  const title = deviceMode ? device?.branchName ?? 'Şube paneli' : branch ?? 'Şube paneli';
  const showForm = deviceMode ? passwordMode : !!branch;
  return (
    <main className="dj-auth" data-variant="branch">
      <section className="dj-auth-hero" aria-label="Dijitai Finans">
        <Brandmark width={130} />
        <div className="dj-auth-hero-body">
          <p className="dj-eyebrow"><span aria-hidden="true" className="dot" />Şube girişi</p>
          <p className="dj-auth-title">{title}</p>
        </div>
      </section>
      <section className="dj-auth-panel">
        {!device || (!deviceMode && !branch && !linkError) ? <Loading label="Şube bağlantısı denetleniyor…" /> : null}
        {device && deviceMode && !passwordMode ? <CardLogin branchName={device.branchName ?? ''} onPassword={() => setPasswordMode(true)} /> : null}
        {device && !deviceMode && linkError ? (
          <div className="stack dj-auth-form">
            <h1>Şube bağlantısı gerekli</h1>
            <Alert tone="warning" title={linkError === 'none' ? 'Bağlantı bulunamadı' : 'Bağlantı kullanılamıyor'}>
              {linkError === 'none' ? 'Şubedeki QR kodu telefon kamerasıyla okutun. QR kod yoksa merkez yöneticisinden şube bağlantısı isteyin.' : `${linkError} QR kodu yeniden okutun ya da merkez yöneticisine başvurun.`}
            </Alert>
            {passkey ? (
              <>
                <p className="muted dj-small">Bu telefonda hızlı giriş ayarladıysanız şube bağlantısı olmadan da girebilirsiniz.</p>
                {error ? <Alert tone="critical" title="Giriş yapılamadı">{error}</Alert> : null}
                <PasskeyLoginButton elapsed={elapsed} onError={setError} />
              </>
            ) : null}
            <a className="dj-btn" href="/giris">Genel giriş ekranına git</a>
          </div>
        ) : null}
        {device && showForm ? (
          <form onSubmit={submit} className="stack dj-auth-form" aria-labelledby="sube-giris-baslik" noValidate>
            <div>
              <p className="dj-eyebrow" data-tone="brand">Dijitai | Finans · Şube paneli</p>
              <h1 id="sube-giris-baslik">{title}</h1>
              <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>{deviceMode ? 'Kendi hesabınızla giriş yapın. Bu cihaz şubeyi belirler.' : 'Kendi hesabınızla giriş yapın. Bu bağlantı yalnız şubeyi belirler.'}</p>
            </div>
            {error ? <Alert tone="critical" title="Giriş yapılamadı">{error}</Alert> : null}
            <Field label="E-posta">{(id) => <input id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
            <Field label="Parola">{(id) => <input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
            <Button variant="primary" type="submit" busy={busy}>Giriş yap</Button>
            <PasskeyLoginButton elapsed={elapsed} onError={setError} />
            {!deviceMode && passkey ? (
              cardPasskey ? (
                <CardPasskeyLogin elapsed={elapsed} onError={setError} onClose={() => setCardPasskey(false)} />
              ) : (
                <Button type="button" onClick={() => { setError(null); setCardPasskey(true); }}>Kartımı okut ve geçiş anahtarıyla gir</Button>
              )
            ) : null}
            {deviceMode ? <Button type="button" variant="ghost" onClick={() => setPasswordMode(false)}>Kartla giriş ekranına dön</Button> : null}
          </form>
        ) : null}
      </section>
    </main>
  );
}

export default function BranchLoginPage() {
  return (
    <Suspense>
      <BranchLogin />
    </Suspense>
  );
}
