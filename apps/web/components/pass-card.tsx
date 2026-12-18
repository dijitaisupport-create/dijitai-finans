'use client';
/**
 * Ara paket 09.26 — Dijitai Pass: işletmenin envanterindeki fiziksel kart. Ön yüz işletme adı ve rengi; arka yüz
 * "Dijitai Pass", sabit seri numarası ve QR. Kartta ad, fotoğraf veya PIN yoktur. QR, kişiye atama anında üretilen
 * gizli içeriktir; kart başka kişiye devredilince yeni içerik basılır ve eski QR reddedilir. QR tarayıcıda üretilir.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { ActivationSlip, type PrintableCard } from '@/components/staff-card-print';

export function PassFront({ business, color }: { business: string; color: string | null }) {
  return (
    <article className="dj-pass-face" data-side="front" style={{ background: color ?? 'var(--dj-navy)' }} aria-label={`${business} kartı ön yüz`}>
      <strong style={{ fontSize: 'var(--dj-text-lg)' }}>{business}</strong>
      <span className="dj-small" style={{ opacity: 0.85 }}>Personel kartı</span>
    </article>
  );
}

export function PassBack({ serial, qr }: { serial: string; qr?: string | null }) {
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

export interface PassPrint { serial: string; business: string; color: string | null; card: PrintableCard }

/** Atama sonrası baskı: ön + arka yüz ve ayrı etkinleştirme kâğıdı. İçerik yalnız bu pencerenin belleğinde. */
export function PassPrintSheet({ p, onDone }: { p: PassPrint; onDone: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let alive = true;
    if (p.card.qr) void QRCode.toDataURL(p.card.qr, { margin: 0, width: 360, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }).then((u) => { if (alive) setQr(u); });
    return () => { alive = false; };
  }, [p.card.qr]);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.body.classList.add('dj-printing-cards');
    return () => document.body.classList.remove('dj-printing-cards');
  }, []);
  return createPortal(
    <dialog ref={ref} className="dj-cardprint" data-mode="cards" aria-label="Dijitai Pass baskı önizlemesi" onCancel={(e) => { e.preventDefault(); onDone(); }}>
      <div className="dj-cardprint-bar dj-noprint">
        <span>{p.serial} · {p.card.name}. Ön ve arka yüzü kart yazıcısında basın; etkinleştirme kâğıdını ayrı verin. Ölçek “%100”.</span>
        <button className="dj-btn" data-size="sm" data-variant="primary" disabled={!qr} onClick={() => window.print()}>Kartı yazdır</button>
        <button className="dj-btn" data-size="sm" onClick={onDone}>Önizlemeyi kapat</button>
      </div>
      <div className="dj-cardprint-grid">
        <div className="dj-cutcell"><PassFront business={p.business} color={p.color} /></div>
        <div className="dj-cutcell"><PassBack serial={p.serial} qr={qr} /></div>
        <ActivationSlip c={p.card} />
      </div>
    </dialog>,
    document.body,
  );
}
