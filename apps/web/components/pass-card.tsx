'use client';
/**
 * Dijitai Pass fiziksel kartı. İki tür:
 *  - QR kart (09.23/09.26): ön yüz işletme, arka yüz "Dijitai Pass", seri no ve atamada basılan QR.
 *  - NFC kart (09.30): ön yüz işletmenin logosu ve renkleri; arka yüz Dijitai Pass kurumsal tasarımı ve NFC simgesi.
 *    Kartta seri no, ad, görev, şube, fotoğraf ve QR YOKTUR. Kimlik çipteki imzalı içerikle doğrulanır; sistemdeki
 *    envanter numarası yalnız ekranda görünür.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { ActivationSlip, type PrintableCard } from '@/components/staff-card-print';
import { Logo } from '@/components/brand';

export type PassKind = 'QR' | 'NFC';

export function PassFront({ business, color, textColor, logo }: { business: string; color: string | null; textColor?: string | null; logo?: string | null }) {
  return (
    <article className="dj-pass-face" data-side="front" style={{ background: color ?? 'var(--dj-navy)', color: textColor ?? '#fff' }} aria-label={`${business} kartı ön yüz`}>
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- işletmenin yüklediği logo, oturumla korunan uç
        <img src={logo} alt={`${business} logosu`} className="dj-pass-logo" />
      ) : (
        <strong style={{ fontSize: 'var(--dj-text-lg)' }}>{business}</strong>
      )}
      <span className="dj-small" style={{ opacity: 0.85 }}>{logo ? business : 'Personel kartı'}</span>
    </article>
  );
}

/** NFC simgesi (dalga) — dekoratif değil, kartın okutma yöntemini anlatır */
export function NfcIcon({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" role="img" aria-label="NFC">
      <path d="M6 8.5a5 5 0 0 1 0 7" />
      <path d="M9.5 6a8.5 8.5 0 0 1 0 12" />
      <path d="M13 3.5a12 12 0 0 1 0 17" />
    </svg>
  );
}

export function PassBack({ serial, qr, kind = 'QR' }: { serial: string; qr?: string | null; kind?: PassKind }) {
  if (kind === 'NFC') {
    return (
      <article className="dj-pass-face" data-side="back" data-kind="nfc" aria-label="Dijitai Pass NFC kart arka yüz">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
          <Logo width={84} tone="auto" />
          <NfcIcon />
        </div>
        <span><strong>Dijitai Pass</strong><br /><span className="dj-small muted">Şubedeki yetkili okuyucuya dokundurun.</span></span>
      </article>
    );
  }
  return (
    <article className="dj-pass-face" data-side="back" aria-label={`Dijitai Pass ${serial} arka yüz`}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <span><strong>Dijitai Pass</strong><br /><span className="dj-pass-serial">{serial}</span></span>
        {/* eslint-disable-next-line @next/next/no-img-element -- tarayıcıda üretilen data: QR */}
        {qr ? <img src={qr} alt={`Dijitai Pass ${serial} QR kodu`} style={{ width: '42%', aspectRatio: '1', imageRendering: 'pixelated' }} /> : <span className="dj-small muted">QR atamada basılır</span>}
      </div>
      <span className="dj-small muted">Yalnız şubedeki yetkili cihazda okutun. Bulursanız işletmeye teslim edin.</span>
    </article>
  );
}

export interface PassPrint { serial: string; business: string; color: string | null; textColor?: string | null; logo?: string | null; kind?: PassKind; card: PrintableCard }

/** Atama sonrası baskı: ön + arka yüz ve ayrı etkinleştirme kâğıdı. İçerik yalnız bu pencerenin belleğinde. */
export function PassPrintSheet({ p, onDone }: { p: PassPrint; onDone: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let alive = true;
    if (p.card.qr && p.kind !== 'NFC') void QRCode.toDataURL(p.card.qr, { margin: 0, width: 360, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }).then((u) => { if (alive) setQr(u); });
    return () => { alive = false; };
  }, [p.card.qr, p.kind]);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.body.classList.add('dj-printing-cards');
    return () => document.body.classList.remove('dj-printing-cards');
  }, []);
  return createPortal(
    <dialog ref={ref} className="dj-cardprint" data-mode="cards" aria-label="Dijitai Pass baskı önizlemesi" onCancel={(e) => { e.preventDefault(); onDone(); }}>
      <div className="dj-cardprint-bar dj-noprint">
        <span>{p.serial} · {p.card.name}. {p.kind === 'NFC' ? 'NFC kartı basıldıktan sonra yetkili okuyucuda tanımlayın. Kişiye PIN bilgi kâğıdını verin.' : 'Ön ve arka yüzü kart yazıcısında basın; etkinleştirme kâğıdını ayrı verin.'} Ölçek “%100”.</span>
        <button className="dj-btn" data-size="sm" data-variant="primary" disabled={!qr && p.kind !== 'NFC'} onClick={() => window.print()}>Kartı yazdır</button>
        <button className="dj-btn" data-size="sm" onClick={onDone}>Önizlemeyi kapat</button>
      </div>
      <div className="dj-cardprint-grid">
        <div className="dj-cutcell"><PassFront business={p.business} color={p.color} textColor={p.textColor} logo={p.logo} /></div>
        <div className="dj-cutcell"><PassBack serial={p.serial} qr={qr} kind={p.kind} /></div>
        {p.kind === 'NFC' ? <NfcPinSlip name={p.card.name} serial={p.serial} /> : <ActivationSlip c={p.card} />}
      </div>
    </dialog>,
    document.body,
  );
}

/** NFC kartta etkinleştirme kodu yok: kişi ilk PIN’ini kendi hesabında (kişisel oturum) belirler. */
function NfcPinSlip({ name, serial }: { name: string; serial: string }) {
  return (
    <article className="dj-slip" aria-label={`${name} NFC kart bilgi kâğıdı`}>
      <div className="dj-slip-head">
        <Logo width={72} />
        <span>Dijitai Pass NFC · Kişiye özel</span>
      </div>
      <p className="dj-slip-name"><strong>{name}</strong> · envanter {serial}</p>
      <ol className="dj-slip-steps">
        <li>Kendi hesabınızla giriş yapın ve Hesabım › Kartım bölümünde 6 haneli PIN belirleyin.</li>
        <li>Teslim alma ve girişte kartı şubedeki yetkili okuyucuya dokundurun, sonra PIN’inizi girin.</li>
        <li>Kartı kaybederseniz hemen yöneticinize bildirin.</li>
      </ol>
    </article>
  );
}
