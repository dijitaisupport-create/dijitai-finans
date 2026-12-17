'use client';
import { Brandmark } from '@/components/brand';
import { FormEvent, Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type { Me } from '@/lib/hooks';
import { Alert, Button, Field } from '@/components/ui';
import { PasskeyLoginButton, useStartedAt } from '@/components/quick-login';

const REASONS: Record<string, string> = {
  SCOPE_CHANGED: 'Yetkileriniz değiştiği için oturumunuz kapatıldı. Lütfen tekrar giriş yapın.',
  SESSION_EXPIRED: 'Oturum süreniz doldu. Lütfen tekrar giriş yapın.',
  CARD_REVOKED: 'Giriş kartınız iptal edildi. Merkez yöneticisine başvurun.',
  DEVICE_REVOKED: 'Şube cihazının yetkisi kaldırıldı. Tekrar giriş yapın.',
  ACCOUNT_DISABLED: 'Hesabınız kapalı. Merkez yöneticisine başvurun.',
};

function LoginForm() {
  const params = useSearchParams();
  const reason = params.get('neden');
  const elapsed = useStartedAt();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Me>('/auth/giris', { method: 'POST', json: { email, password, durationMs: elapsed() } });
      window.location.replace(r.home);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sunucuya ulaşılamadı');
      setBusy(false);
    }
  }
  return (
    <main className="dj-auth">
      <section className="dj-auth-hero" aria-label="Dijitai Finans">
        <Brandmark width={150} />
        <div className="dj-auth-hero-body">
          <p className="dj-eyebrow"><span aria-hidden="true" className="dot" />Dijitai Teknoloji</p>
          <p className="dj-auth-title">Grup finansınız.<br /><span>Tek merkezde.</span></p>
          <p className="dj-auth-lead">Banka, kasa, gelir ve gider kayıtlarınız için yönetim paneli.</p>
        </div>
      </section>
      <section className="dj-auth-panel">
        <form onSubmit={submit} className="stack dj-auth-form" aria-labelledby="giris-baslik" noValidate>
          <div>
            <p className="dj-eyebrow" data-tone="brand">Dijitai | Finans Kontrol Merkezi</p>
            <h1 id="giris-baslik">Giriş yapın</h1>
            <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>Kendi hesabınızla giriş yapın. Ortak parola kullanılmaz.</p>
          </div>
          {reason && REASONS[reason] ? <Alert tone="warning" title="Tekrar giriş gerekli">{REASONS[reason]}</Alert> : null}
          {error ? <Alert tone="critical" title="Giriş yapılamadı">{error}</Alert> : null}
          <Field label="E-posta">{(id) => <input id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label="Parola">{(id) => <input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Button variant="primary" type="submit" busy={busy}>Giriş yap</Button>
          <PasskeyLoginButton elapsed={elapsed} onError={setError} />
        </form>
      </section>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
