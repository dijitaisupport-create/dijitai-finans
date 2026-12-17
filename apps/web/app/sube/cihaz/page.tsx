'use client';
import { useEffect, useState } from 'react';
import { Brandmark } from '@/components/brand';
import { api, ApiError } from '@/lib/api';
import { Alert, Button, Loading } from '@/components/ui';
import { createDeviceKey, deviceKeySupported } from '@/lib/device-key';

function platform() {
  const ua = navigator.userAgent;
  if (/iPad|Macintosh.*Mobile/.test(ua)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android telefon' : 'Android tablet';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X/.test(ua)) return 'Mac';
  return 'Diğer';
}

/**
 * Yetkili şube cihazı eşleştirme (/sube/cihaz#e=…). Bağlantı merkezden üretilir, 15 dakika geçerlidir ve bir kez
 * kullanılır. Eşleşen tarayıcıya uzun ömürlü bir cihaz çerezi verilir; bu cihazda kişisel kartlarla giriş açılır.
 */
export default function PairPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ branchName: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const e = new URLSearchParams(window.location.hash.slice(1)).get('e');
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname);
    void Promise.resolve().then(() => setToken(e));
  }, []);
  async function pair() {
    if (!token || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!deviceKeySupported()) throw new Error('Bu tarayıcı güvenli cihaz anahtarı üretemiyor. Güncel Safari, Chrome veya Edge ile https adresinden açın.');
      // Dışa aktarılamayan cihaz anahtarı bu tarayıcıda üretilir; sunucuya yalnız açık anahtar gider
      const publicKey = await createDeviceKey();
      setDone(await api<{ branchName: string; label: string }>('/auth/cihaz/eslestir', { method: 'POST', json: { token, publicKey, platform: platform() } }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Sunucuya ulaşılamadı');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="dj-auth" data-variant="branch">
      <section className="dj-auth-hero" aria-label="Dijitai Finans">
        <Brandmark width={130} />
        <div className="dj-auth-hero-body">
          <p className="dj-eyebrow"><span aria-hidden="true" className="dot" />Şube cihazı</p>
          <p className="dj-auth-title">{done?.branchName ?? 'Cihazı yetkilendir'}</p>
        </div>
      </section>
      <section className="dj-auth-panel">
        {token === undefined ? <Loading /> : done ? (
          <div className="stack dj-auth-form" role="status">
            <h1>Cihaz yetkilendirildi</h1>
            <Alert tone="good" title={`${done.label} · ${done.branchName}`}>Bu cihazda personel artık kişisel kartını okutup PIN’ini girerek giriş yapabilir. Tarayıcı verilerini silerseniz veya gizli sekme kullanırsanız cihazın yeniden eşleştirilmesi gerekir.</Alert>
            <a className="dj-btn" data-variant="primary" href="/sube/giris">Kartla giriş ekranını aç</a>
            <p className="muted dj-small">İpucu: tarayıcının paylaş menüsünden “Ana ekrana ekle” ile giriş ekranını uygulama gibi açabilirsiniz.</p>
          </div>
        ) : !token ? (
          <div className="stack dj-auth-form">
            <h1>Eşleştirme bağlantısı yok</h1>
            <Alert tone="warning" title="Bağlantı bulunamadı">Merkez yöneticisinin ekranındaki eşleştirme QR kodunu bu cihazın kamerasıyla okutun.</Alert>
          </div>
        ) : (
          <div className="stack dj-auth-form">
            <div>
              <p className="dj-eyebrow" data-tone="brand">Dijitai | Finans</p>
              <h1>Bu cihazı şube cihazı yap</h1>
              <p className="muted" style={{ margin: 'var(--dj-space-2) 0 0' }}>Yalnız şubede ortak kullanılan tablet veya telefonda onaylayın. Kişisel telefonunuzu şube cihazı yapmayın.</p>
            </div>
            {error ? <Alert tone="critical" title="Eşleştirilemedi">{error}</Alert> : null}
            <Button variant="primary" onClick={pair} busy={busy}>Cihazı yetkilendir</Button>
          </div>
        )}
      </section>
    </main>
  );
}
