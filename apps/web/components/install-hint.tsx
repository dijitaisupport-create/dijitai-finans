'use client';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
const KEY = 'dj-install-hint-kapali';

/**
 * Ana ekrana ekleme önerisi (PWA). Uygulama zaten ana ekrandan açıldıysa veya kullanıcı kapattıysa görünmez.
 * Yalnız "kapattım" işareti cihazda saklanır; finans verisi saklanmaz.
 */
export function InstallHint({ who }: { who: string }) {
  const [evt, setEvt] = useState<InstallEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    let dismissed = false;
    try { dismissed = localStorage.getItem(KEY) === '1'; } catch { /* gizli mod */ }
    if (standalone || dismissed) return;
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
    // Kurulum sonrası durumu bir sonraki adımda yaz (sunucu çıktısıyla aynı ilk görünüm)
    const t = setTimeout(() => { setIos(isIos); setHidden(!isIos); }, 0);
    const on = (e: Event) => { e.preventDefault(); setEvt(e as InstallEvent); setHidden(false); };
    window.addEventListener('beforeinstallprompt', on);
    return () => { clearTimeout(t); window.removeEventListener('beforeinstallprompt', on); };
  }, []);
  if (hidden) return null;
  const close = () => { try { localStorage.setItem(KEY, '1'); } catch { /* gizli mod */ } setHidden(true); };
  return (
    <section className="dj-install" aria-label="Ana ekrana ekle">
      <div>
        <strong>Uygulama gibi kullanın</strong>
        <p>{ios ? `${who} ekranını ana ekrana ekleyin: Safari'de Paylaş düğmesine, sonra "Ana Ekrana Ekle"ye dokunun.` : `${who} ekranını ana ekrana ekleyin; tek dokunuşla açılır.`} Veriler telefonda saklanmaz.</p>
      </div>
      <div className="dj-install-actions">
        {evt ? <Button size="sm" variant="primary" onClick={async () => { await evt.prompt(); await evt.userChoice; setEvt(null); setHidden(true); }}>Ana ekrana ekle</Button> : null}
        <button className="dj-linklike" onClick={close}>Gösterme</button>
      </div>
    </section>
  );
}
