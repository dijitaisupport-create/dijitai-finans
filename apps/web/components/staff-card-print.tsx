'use client';
/**
 * Paket 09.23: yazdırılabilir Dijitai personel giriş kartı (ISO/IEC 7810 ID-1, 85,6 × 54 mm) ve ayrı etkinleştirme
 * kâğıdı. Kart ve kod ayrı sayfalarda basılır; ikisi birlikte saklanmamalı. QR görüntüleri tarayıcıda üretilir,
 * hiçbir dış servise gönderilmez. Belirteçler yalnız bu ekranın belleğindedir; sayfa kapanınca yeniden gösterilemez.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { Logo } from '@/components/brand';
import { date } from '@/lib/format';

export interface PrintableCard {
  cardId: string;
  name: string;
  jobRole: string | null;
  branchName: string | null;
  cardNo: string;
  url: string;
  path: string;
  activationCode?: string | null;
  activationExpiresAt?: string | null;
}

function useQrs(cards: PrintableCard[]) {
  const [qrs, setQrs] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: Record<string, string> = {};
      for (const c of cards) {
        const target = c.url.startsWith('http') ? c.url : `${window.location.origin}${c.path}`;
        out[c.cardId] = await QRCode.toDataURL(target, { margin: 0, width: 360, errorCorrectionLevel: 'M', color: { dark: '#15182f', light: '#ffffff' } });
      }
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
    <article className="dj-idcard" aria-label={`${c.name} giriş kartı`}>
      <header className="dj-idcard-top">
        <Logo width={64} tone="light" />
        <span className="dj-idcard-kind">Finans · Personel giriş kartı</span>
      </header>
      <div className="dj-idcard-body">
        <div className="dj-idcard-info">
          <strong className="dj-idcard-name">{c.name}</strong>
          {c.jobRole ? <span>{c.jobRole}</span> : null}
          {c.branchName ? <span className="dj-idcard-branch">{c.branchName}</span> : null}
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element -- tarayıcıda üretilen data: QR */}
        {qr ? <img className="dj-idcard-qr" src={qr} alt={`${c.name} giriş QR kodu`} /> : <span className="dj-idcard-qr" />}
      </div>
      <footer className="dj-idcard-foot">
        <span>Kart no <b>{c.cardNo}</b></span>
        <span>Kişiseldir · PIN’inizi paylaşmayın</span>
      </footer>
    </article>
  );
}

export function ActivationSlip({ c }: { c: PrintableCard }) {
  if (!c.activationCode) return null;
  return (
    <article className="dj-slip" aria-label={`${c.name} etkinleştirme kodu`}>
      <div className="dj-slip-head">
        <Logo width={72} />
        <span>Kart etkinleştirme kodu · Gizli</span>
      </div>
      <p className="dj-slip-name"><strong>{c.name}</strong>{c.branchName ? ` · ${c.branchName}` : ''}</p>
      <p className="dj-slip-code" aria-label={`Kod ${c.activationCode.split('').join(' ')}`}>{c.activationCode.slice(0, 3)} {c.activationCode.slice(3)}</p>
      <p className="dj-slip-meta">Kart no {c.cardNo}{c.activationExpiresAt ? ` · Son kullanma ${date(c.activationExpiresAt)}` : ''}</p>
      <ol className="dj-slip-steps">
        <li>Kartınızı şubedeki yetkili cihazda okutun.</li>
        <li>Bu kodu girin ve kendinize 4–6 haneli bir PIN belirleyin.</li>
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
  const qrs = useQrs(cards);
  const ref = useRef<HTMLDialogElement>(null);
  // Açık bir pencerenin üstünde de çalışsın: önizleme kendi kipli penceresidir (üst katman, odak içeride, Esc kapatır)
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const ready = mode === 'slips' || cards.every((c) => qrs[c.cardId]);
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
  return createPortal(
    <dialog ref={ref} className="dj-cardprint" data-mode={mode} aria-label={mode === 'cards' ? 'Kart yazdırma önizlemesi' : 'Etkinleştirme kâğıdı önizlemesi'} onCancel={(e) => { e.preventDefault(); onDone(); }}>
      <div className="dj-cardprint-bar dj-noprint">
        <span>{mode === 'cards' ? `${cards.length} kart yazdırılıyor` : `${cards.filter((c) => c.activationCode).length} etkinleştirme kâğıdı yazdırılıyor`}. Yazıcı ayarında ölçek “%100 / gerçek boyut” seçin.</span>
        <button className="dj-btn" data-size="sm" onClick={() => window.print()}>Yeniden yazdır</button>
        <button className="dj-btn" data-size="sm" onClick={onDone}>Önizlemeyi kapat</button>
      </div>
      <div className="dj-cardprint-grid">
        {mode === 'cards' ? cards.map((c) => <StaffIdCard key={c.cardId} c={c} qr={qrs[c.cardId]} />) : cards.map((c) => <ActivationSlip key={c.cardId} c={c} />)}
      </div>
    </dialog>,
    document.body,
  );
}
