'use client';
/**
 * Paket 09.23: yazdırılabilir Dijitai personel giriş kartı (ISO/IEC 7810 ID-1, 85,6 × 54 mm) ve ayrı etkinleştirme
 * kâğıdı. Kartta yalnız kısa görünen ad, kart numarasının son 4 karakteri ve yüksek kontrastlı QR bulunur; şube,
 * PIN, adres veya giriş bağlantısı yoktur. QR içeriği sürümlü opak kimliktir (DJF1.…); telefon kamerası onu bir
 * bağlantı olarak açamaz. QR görüntüleri tarayıcıda üretilir, hiçbir dış servise gönderilmez. İçerik yalnız bu ekranın
 * belleğindedir; sayfa kapanınca yeniden gösterilemez (yeniden basım için kart yenilenir).
 * A4: 2 × 5 kart, kesim çizgileriyle; etkinleştirme kâğıtları ayrı sayfada basılır ve ayrı verilir.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { Logo } from '@/components/brand';
import { date } from '@/lib/format';

export interface PrintableCard {
  cardId: string;
  /** Kartta görünen kısa ad (ör. "Ayşe Y.") */
  displayName: string;
  /** Yalnız ekranda ve etkinleştirme kâğıdında (kartta yok) */
  name: string;
  jobRole: string | null;
  /** Tam kart numarası (DK-XXXX-XXXX) veya maskeli (•••• XXXX) */
  cardNo: string;
  /** Kart içeriği; PIN sıfırlamada yok (yalnız kâğıt basılır) */
  qr: string | null;
  activationCode?: string | null;
  activationExpiresAt?: string | null;
}

const last4 = (cardNo: string) => cardNo.replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase();

function useQrs(cards: PrintableCard[]) {
  const [qrs, setQrs] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: Record<string, string> = {};
      for (const c of cards) if (c.qr) out[c.cardId] = await QRCode.toDataURL(c.qr, { margin: 0, width: 360, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
      if (alive) setQrs(out);
    })();
    return () => {
      alive = false;
    };
  }, [cards]);
  return qrs;
}

export function StaffIdCard({ c, qr }: { c: PrintableCard; qr?: string }) {
  return (
    <article className="dj-idcard" aria-label={`${c.displayName} giriş kartı`}>
      <header className="dj-idcard-top">
        <Logo width={64} tone="light" />
        <span className="dj-idcard-kind">Finans · Personel giriş kartı</span>
      </header>
      <div className="dj-idcard-body">
        <div className="dj-idcard-info">
          <strong className="dj-idcard-name">{c.displayName}</strong>
          {c.jobRole ? <span>{c.jobRole}</span> : null}
          <span className="dj-idcard-no">Kart •••• <b>{last4(c.cardNo)}</b></span>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element -- tarayıcıda üretilen data: QR */}
        {qr ? <img className="dj-idcard-qr" src={qr} alt={`${c.displayName} giriş QR kodu`} /> : <span className="dj-idcard-qr" />}
      </div>
      <footer className="dj-idcard-foot">
        <span>Yalnız şubedeki yetkili cihazda okutun</span>
        <span>Kişiseldir · PIN’inizi kimseyle paylaşmayın</span>
      </footer>
    </article>
  );
}

export function ActivationSlip({ c }: { c: PrintableCard }) {
  if (!c.activationCode) return null;
  return (
    <article className="dj-slip" aria-label={`${c.displayName} etkinleştirme kodu`}>
      <div className="dj-slip-head">
        <Logo width={72} />
        <span>Kart etkinleştirme kodu · Gizli</span>
      </div>
      <p className="dj-slip-name"><strong>{c.name}</strong> · kart •••• {last4(c.cardNo)}</p>
      <p className="dj-slip-code" aria-label={`Kod ${c.activationCode.split('').join(' ')}`}>{c.activationCode.slice(0, 3)} {c.activationCode.slice(3)}</p>
      <p className="dj-slip-meta">{c.activationExpiresAt ? `Son kullanma ${date(c.activationExpiresAt)}` : ''}</p>
      <ol className="dj-slip-steps">
        <li>Kartınızı şubedeki yetkili cihazda okutun.</li>
        <li>Bu kodu girin ve kendinize 6 haneli bir PIN belirleyin.</li>
        <li>İlk girişten sonra bu kâğıdı imha edin. Kod tek kullanımlıktır.</li>
      </ol>
    </article>
  );
}

/**
 * Yazdırma sayfası: "cards" A4'e 2 × 5 kart (kesim çizgili), "slips" A4'e 2 × 4 etkinleştirme kâğıdı.
 * Ekranda önizleme olarak da gösterilir; yazdırırken uygulamanın geri kalanı gizlenir.
 */
export function CardPrintSheet({ cards, mode, onDone }: { cards: PrintableCard[]; mode: 'cards' | 'slips'; onDone: () => void }) {
  const qrs = useQrs(mode === 'cards' ? cards : []);
  const ref = useRef<HTMLDialogElement>(null);
  // Açık bir pencerenin üstünde de çalışsın: önizleme kendi kipli penceresidir (üst katman, odak içeride, Esc kapatır)
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const ready = mode === 'slips' || cards.every((c) => !c.qr || qrs[c.cardId]);
  useEffect(() => {
    document.body.classList.add('dj-printing-cards');
    return () => document.body.classList.remove('dj-printing-cards');
  }, []);
  useEffect(() => {
    if (!ready) return;
    const after = () => onDone();
    window.addEventListener('afterprint', after);
    const t = window.setTimeout(() => window.print(), 250);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('afterprint', after);
    };
  }, [ready, onDone]);
  const list = mode === 'cards' ? cards.filter((c) => c.qr) : cards.filter((c) => c.activationCode);
  return createPortal(
    <dialog ref={ref} className="dj-cardprint" data-mode={mode} aria-label={mode === 'cards' ? 'Kart yazdırma önizlemesi' : 'Etkinleştirme kâğıdı önizlemesi'} onCancel={(e) => { e.preventDefault(); onDone(); }}>
      <div className="dj-cardprint-bar dj-noprint">
        <span>{mode === 'cards' ? `${list.length} kart yazdırılıyor (A4, kesim çizgili)` : `${list.length} etkinleştirme kâğıdı yazdırılıyor`}. Yazıcı ayarında ölçek “%100 / gerçek boyut” seçin.</span>
        <button className="dj-btn" data-size="sm" onClick={() => window.print()}>Yeniden yazdır</button>
        <button className="dj-btn" data-size="sm" onClick={onDone}>Önizlemeyi kapat</button>
      </div>
      <div className="dj-cardprint-grid">
        {mode === 'cards'
          ? list.map((c) => (
              <div key={c.cardId} className="dj-cutcell">
                <StaffIdCard c={c} qr={qrs[c.cardId]} />
              </div>
            ))
          : list.map((c) => <ActivationSlip key={c.cardId} c={c} />)}
      </div>
    </dialog>,
    document.body,
  );
}
