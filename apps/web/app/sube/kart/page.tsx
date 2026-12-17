'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Brandmark } from '@/components/brand';
import { api } from '@/lib/api';
import { Alert, Loading } from '@/components/ui';
import { CardLogin } from '../card-login';

/**
 * Kişisel kartın QR kodu bu adresi açar (/sube/kart#k=…). Belirteç adresin # kısmındadır: sunucuya, günlüklere ve
 * yönlendirme başlıklarına gitmez; sayfa açılır açılmaz adres çubuğundan silinir. Yetkili şube cihazı değilse belirteç
 * hiç gönderilmez.
 */
export default function CardPage() {
  const router = useRouter();
  const [state, setState] = useState<{ token: string | null; device: { trusted: boolean; branchName?: string } | null }>({ token: null, device: null });
  useEffect(() => {
    let alive = true;
    const k = new URLSearchParams(window.location.hash.slice(1)).get('k');
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
    void api<{ trusted: boolean; branchName?: string }>('/auth/cihaz').then(
      (d) => alive && setState({ token: k, device: d }),
      () => alive && setState({ token: k, device: { trusted: false } }),
    );
    return () => {
      alive = false;
    };
  }, []);
  const d = state.device;
  return (
    <main className="dj-auth" data-variant="branch">
      <section className="dj-auth-hero" aria-label="Dijitai Finans">
        <Brandmark width={130} />
        <div className="dj-auth-hero-body">
          <p className="dj-eyebrow"><span aria-hidden="true" className="dot" />Kartla giriş</p>
          <p className="dj-auth-title">{d?.branchName ?? 'Şube paneli'}</p>
        </div>
      </section>
      <section className="dj-auth-panel">
        {!d ? <Loading label="Cihaz denetleniyor…" /> : d.trusted ? (
          <CardLogin initialToken={state.token} branchName={d.branchName ?? ''} onPassword={() => router.push('/sube/giris?parola=1')} />
        ) : (
          <div className="stack dj-auth-form">
            <h1>Bu cihaz şube cihazı değil</h1>
            <Alert tone="warning" title="Kartla giriş yalnız şubedeki yetkili cihazda yapılır">
              Kişisel kartınızı şubedeki kasa tabletinde veya telefonunda okutun. Kendi telefonunuzdan giriş için kullanıcı adı ve parolanızı ya da geçiş anahtarınızı kullanın.
            </Alert>
            <a className="dj-btn" href="/giris">Giriş ekranına git</a>
          </div>
        )}
      </section>
    </main>
  );
}
