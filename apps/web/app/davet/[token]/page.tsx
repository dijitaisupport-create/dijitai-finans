'use client';
import { Brandmark } from '@/components/brand';
import { FormEvent, use, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Alert, Button, Field, Loading } from '@/components/ui';

/**
 * Paket 09.19: tek kullanımlık davet bağlantısıyla güvenli ilk giriş. Kullanıcı kendi parolasını belirler; bağlantı
 * bir kez kullanılır ve 72 saat geçerlidir. Sunucu yalnız davetin özetini (hash) saklar, bağlantıyı bilmez.
 */
export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'invalid' | 'done'; name?: string }>({ status: 'loading' });
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ name: string }>(`/auth/davet/${encodeURIComponent(token)}`)
      .then((r) => alive && setState({ status: 'ok', name: r.name }))
      .catch(() => alive && setState({ status: 'invalid' }));
    return () => { alive = false; };
  }, [token]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (password.length < 10) return setError('Parola en az 10 karakter olmalı.');
    if (password !== again) return setError('İki parola aynı değil.');
    setBusy(true);
    setError(null);
    try {
      await api(`/auth/davet/${encodeURIComponent(token)}`, { method: 'POST', json: { password } });
      setState({ status: 'done', name: state.name });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) setState({ status: 'invalid' });
      else setError(err instanceof ApiError ? err.message : 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip yeniden deneyin.');
      setBusy(false);
    }
  }
  return (
    <main className="dj-auth">
      <section className="dj-auth-hero" aria-label="Dijitai Finans">
        <Brandmark width={150} />
        <div className="dj-auth-hero-body">
          <p className="dj-eyebrow"><span aria-hidden="true" className="dot" />Dijitai Teknoloji</p>
          <p className="dj-auth-title">Hesabınız hazır.<br /><span>Parolanızı belirleyin.</span></p>
        </div>
      </section>
      <section className="dj-auth-panel">
        <div className="stack dj-auth-form">
          <div>
            <p className="dj-eyebrow" data-tone="brand">Dijitai | Finans Kontrol Merkezi</p>
            <h1 id="davet-baslik">Hesabınızı etkinleştirin</h1>
          </div>
          {state.status === 'loading' ? <Loading label="Davet kontrol ediliyor…" /> : null}
          {state.status === 'invalid' ? <Alert tone="warning" title="Bu davet bağlantısı geçersiz">Bağlantı kullanılmış, süresi dolmuş veya yenilenmiş olabilir. Yeni davet için merkez yöneticisine başvurun.</Alert> : null}
          {state.status === 'done' ? (
            <>
              <Alert tone="good" title="Parolanız kaydedildi">Artık e-posta adresiniz ve yeni parolanızla giriş yapabilirsiniz.</Alert>
              <a className="dj-btn" data-variant="primary" href="/giris">Giriş sayfasına git</a>
            </>
          ) : null}
          {state.status === 'ok' ? (
            <form onSubmit={submit} className="stack" aria-labelledby="davet-baslik" noValidate>
              <p className="muted" style={{ margin: 0 }}>Merhaba {state.name}. Kendinize ait bir parola belirleyin; bu bağlantı yalnız bir kez kullanılabilir.</p>
              {error ? <Alert tone="critical" title="Parola kaydedilemedi">{error}</Alert> : null}
              <Field label="Yeni parola" hint="En az 10 karakter">{(id) => <input id={id} type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
              <Field label="Yeni parola (tekrar)">{(id) => <input id={id} type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />}</Field>
              <Button variant="primary" type="submit" busy={busy}>Parolayı kaydet</Button>
            </form>
          ) : null}
        </div>
      </section>
    </main>
  );
}
