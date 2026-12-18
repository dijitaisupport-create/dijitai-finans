'use client';
/**
 * Paket 09.23 hızlı giriş bileşenleri: geçiş anahtarı düğmesi ve yöneticisi, PIN tuş takımı, QR kart okuyucu.
 * Kart belirteci ve PIN tarayıcıda yalnız bellekte tutulur; yerel depolamaya, adrese veya günlüğe yazılmaz.
 */
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { api, ApiError } from '@/lib/api';
import type { Me } from '@/lib/hooks';
import { useApi } from '@/lib/hooks';
import { Alert, Button, Card, EmptyState, Field, Loading, StatusBadge, useConfirm, type Tone } from '@/components/ui';
import { dateTime as fmtDateTime } from '@/lib/format';

/** Sayfa açılışından girişe geçen süre (istatistik için; kişisel veri değildir) */
export function useStartedAt() {
  const ref = useRef<number>(0);
  useEffect(() => {
    ref.current = performance.now();
  }, []);
  return () => Math.max(0, Math.min(600000, Math.round(performance.now() - ref.current)));
}

const cancelled = (e: unknown) => e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError');

export function usePasskeySupport() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    void Promise.resolve().then(() => setOk(browserSupportsWebAuthn()));
  }, []);
  return ok;
}

/** Giriş ekranlarında "Geçiş anahtarını kullan" (parola yazmadan; parmak izi, yüz veya cihaz kilidi) */
export function PasskeyLoginButton({ elapsed, onError }: { elapsed: () => number; onError: (m: string | null) => void }) {
  const supported = usePasskeySupport();
  const [busy, setBusy] = useState(false);
  if (!supported) return null;
  async function go() {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      const o = await api<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/auth/gecis-anahtari/secenekler', { method: 'POST' });
      const response = await startAuthentication({ optionsJSON: o.options });
      const r = await api<Me>('/auth/gecis-anahtari/giris', { method: 'POST', json: { challengeId: o.challengeId, response, durationMs: elapsed() } });
      window.location.replace(r.home);
    } catch (e) {
      onError(cancelled(e) ? 'Geçiş anahtarı onaylanmadı. Tekrar deneyin ya da parolayla giriş yapın.' : e instanceof ApiError ? e.message : 'Geçiş anahtarı kullanılamadı. Parolayla giriş yapın.');
      setBusy(false);
    }
  }
  return (
    <Button type="button" onClick={go} busy={busy} data-testid="passkey-login">
      <KeyIcon /> Geçiş anahtarını kullan
    </Button>
  );
}

function KeyIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="15" r="4" />
      <path d="M10.85 12.15 19 4M18 5l2 2M15 8l2 2" />
    </svg>
  );
}

function guessLabel() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android telefon';
  if (/Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows bilgisayar';
  return 'Bu cihaz';
}

interface PasskeyRow {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  synced: boolean;
}

/** Hesabım › Geçiş anahtarları. Ortak şube cihazında anahtar eklenmez (kişisel cihazda eklenir). */
export function PasskeyManager({ sharedDevice }: { sharedDevice?: boolean }) {
  const supported = usePasskeySupport();
  const list = useApi<PasskeyRow[]>('/auth/gecis-anahtarlari');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  const [confirmUi, confirm] = useConfirm();
  async function add(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const o = await api<{ options: Parameters<typeof startRegistration>[0]['optionsJSON']; challengeId: string }>('/auth/gecis-anahtari/kayit-secenekleri', { method: 'POST' });
      const response = await startRegistration({ optionsJSON: o.options });
      await api('/auth/gecis-anahtari/kayit', { method: 'POST', json: { challengeId: o.challengeId, response, label: label.trim() || guessLabel() } });
      setLabel('');
      setMsg({ tone: 'good', text: 'Geçiş anahtarı eklendi. Bir sonraki girişte "Geçiş anahtarını kullan" düğmesini kullanabilirsiniz.' });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'critical', text: cancelled(err) ? 'İşlem onaylanmadı. Tekrar deneyin.' : err instanceof ApiError ? err.message : 'Geçiş anahtarı eklenemedi.' });
    } finally {
      setBusy(false);
    }
  }
  async function remove(p: PasskeyRow) {
    if (!(await confirm({ title: 'Geçiş anahtarını kaldır', message: `"${p.label}" ile artık giriş yapılamaz. Cihazdaki anahtarı cihaz ayarlarından da silebilirsiniz.`, confirmLabel: 'Anahtarı kaldır', danger: true, undo: 'Gerekirse aynı cihazdan yeniden eklenebilir.' }))) return;
    try {
      await api(`/auth/gecis-anahtarlari/${p.id}/kaldir`, { method: 'POST' });
      list.reload();
    } catch (err) {
      setMsg({ tone: 'critical', text: err instanceof ApiError ? err.message : 'Kaldırılamadı' });
    }
  }
  return (
    <Card title="Geçiş anahtarları" subtitle="Parola yazmadan, telefonunuzun parmak izi, yüz tanıma veya ekran kilidiyle giriş yaparsınız.">
      {confirmUi}
      <div className="stack">
        {msg ? <Alert tone={msg.tone} title={msg.tone === 'good' ? 'Tamam' : 'Yapılamadı'}>{msg.text}</Alert> : null}
        {list.loading ? <Loading /> : list.data && list.data.length ? (
          <ul className="dj-list" aria-label="Kayıtlı geçiş anahtarları">
            {list.data.map((p) => (
              <li key={p.id} className="dj-list-row">
                <div>
                  <strong>{p.label}</strong>
                  <div className="muted dj-small">Eklendi {fmtDateTime(p.createdAt)} · {p.lastUsedAt ? `son kullanım ${fmtDateTime(p.lastUsedAt)}` : 'henüz kullanılmadı'}{p.synced ? ' · hesabınızla eşitleniyor' : ''}</div>
                </div>
                <Button size="sm" onClick={() => remove(p)}>Kaldır</Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Geçiş anahtarı yok" reason="Kendi telefonunuzda bir geçiş anahtarı ekleyerek bir dahaki girişte parola yazmazsınız." />
        )}
        {sharedDevice ? (
          <Alert tone="info" title="Ortak şube cihazındasınız">Geçiş anahtarını kendi telefonunuzdan ekleyin. Ortak cihaza kişisel anahtar eklenmez.</Alert>
        ) : !supported ? (
          <Alert tone="warning" title="Bu tarayıcı desteklemiyor">Geçiş anahtarı için güncel bir Safari, Chrome veya Edge kullanın.</Alert>
        ) : (
          <form onSubmit={add} className="dj-inline-form">
            <Field label="Anahtarın adı" optional hint="Örn. Ayşe'nin telefonu">{(id) => <input id={id} value={label} maxLength={60} placeholder={guessLabel()} onChange={(e) => setLabel(e.target.value)} />}</Field>
            <Button variant="primary" type="submit" busy={busy}>Bu cihaza geçiş anahtarı ekle</Button>
          </form>
        )}
      </div>
    </Card>
  );
}

/** Kısa PIN girişi: büyük tuş takımı + klavye ile yazılabilen alan (ekran okuyucu ve fiziksel klavye için) */
export function PinPad({ id, label, value, onChange, onSubmit, length = 6, autoFocus, disabled }: { id: string; label: string; value: string; onChange: (v: string) => void; onSubmit?: () => void; length?: number; autoFocus?: boolean; disabled?: boolean }) {
  const set = (v: string) => onChange(v.replace(/\D/g, '').slice(0, length));
  return (
    <div className="dj-pinpad">
      <label htmlFor={id} className="dj-pinpad-label">{label}</label>
      <input
        id={id}
        className="dj-pin-input"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        pattern="[0-9]*"
        maxLength={length}
        value={value}
        disabled={disabled}
        autoFocus={autoFocus}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onSubmit) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
      <div className="dj-pin-keys" role="group" aria-label={`${label} tuşları`}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button key={k} type="button" disabled={disabled} onClick={() => set(value + k)} aria-label={k}>{k}</button>
        ))}
        <button type="button" disabled={disabled || !value} onClick={() => set(value.slice(0, -1))} aria-label="Son rakamı sil">⌫</button>
        <button type="button" disabled={disabled} onClick={() => set(value + '0')} aria-label="0">0</button>
        <button type="button" disabled={disabled || !value} onClick={() => set('')} aria-label="Temizle">Sil</button>
      </div>
    </div>
  );
}

/**
 * Okunan QR metninden giriş kartı içeriğini alır: yalnız sürümlü opak kimlik (DJF1.<43 karakter>) kabul edilir.
 * İçerik bir adres değildir; telefonun kamera uygulaması onu açamaz ve kimseyi otomatik giriş yaptırmaz.
 */
export function cardPayloadFromText(text: string): string | null {
  const t = text.trim();
  return /^DJF1\.[A-Za-z0-9_-]{43}$/.test(t) ? t : null;
}

/** 09.30 sevkiyat QR'ı (DJS1.<kimlik>.<imza>); içerik yalnız sunucuda doğrulanır */
export function shipmentQrFromText(text: string): string | null {
  const t = text.trim();
  return /^DJS1\.[A-Za-z0-9_.-]{20,160}$/.test(t) ? t : null;
}

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

/**
 * Kamera ile QR okuma. Tarayıcının BarcodeDetector özelliği varsa o, yoksa jsQR kullanılır (görüntü cihazdan çıkmaz).
 * Kamera izni yoksa kullanıcı adı ve parolayla giriş yapılır (kart içeriği bir bağlantı değildir).
 */
export function QrScanner({ onCard, onCancel, accept = cardPayloadFromText, hint = 'Kartınızdaki QR kodu çerçevenin içine tutun.', wrong = 'Bu QR kod Dijitai Finans giriş kartı değil. Kartınızdaki QR kodu okutun.', fallback = 'Kamera kullanılamıyorsa kullanıcı adı ve parolayla giriş yapın.' }: { onCard: (payload: string) => void; onCancel: () => void; accept?: (text: string) => string | null; hint?: string; wrong?: string; fallback?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const done = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const handle = useCallback(
    (text: string) => {
      if (done.current) return;
      const t = accept(text);
      if (t) {
        done.current = true;
        // Okutma bitince kamera hemen kapanır (görüntü tutulmaz, sunucuya gönderilmez)
        streamRef.current?.getTracks().forEach((x) => x.stop());
        onCard(t);
      } else setErr(wrong);
    },
    [onCard, accept, wrong],
  );
  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stop = false;
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('kamera yok');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        streamRef.current = stream;
        const v = video.current;
        if (stop || done.current) {
          stream.getTracks().forEach((x) => x.stop());
          return;
        }
        if (!v || stop) return;
        v.srcObject = stream;
        await v.play();
        const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
        const detector = BD ? new BD({ formats: ['qr_code'] }) : null;
        const jsqr = detector ? null : (await import('jsqr')).default;
        const canvas = document.createElement('canvas');
        const c2d = canvas.getContext('2d', { willReadFrequently: true });
        const tick = async () => {
          if (stop || done.current) return;
          if (v.readyState >= 2) {
            if (detector) {
              const r = await detector.detect(v).catch(() => []);
              if (r[0]) handle(r[0].rawValue);
            } else if (jsqr && c2d) {
              const w = Math.min(640, v.videoWidth);
              const h = Math.round((v.videoHeight / v.videoWidth) * w);
              canvas.width = w;
              canvas.height = h;
              c2d.drawImage(v, 0, 0, w, h);
              const code = jsqr(c2d.getImageData(0, 0, w, h).data, w, h);
              if (code?.data) handle(code.data);
            }
          }
          raf = window.setTimeout(() => void tick(), 180);
        };
        void tick();
      } catch {
        if (!stop) setErr(`Kamera açılamadı. Tarayıcıya kamera izni verin. ${fallback}`);
      }
    })();
    return () => {
      stop = true;
      window.clearTimeout(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [handle, fallback]);
  return (
    <div className="stack">
      <div className="dj-scan">
        <video ref={video} muted playsInline aria-label="Kamera görüntüsü" />
        <span className="dj-scan-frame" aria-hidden="true" />
      </div>
      <p className="muted dj-small" role="status">{hint}</p>
      {err ? <Alert tone="warning" title="Kod okunamadı">{err}</Alert> : null}
      <Button type="button" onClick={onCancel}>Okutmayı bırak</Button>
    </div>
  );
}

export function CardStateBadge({ state, label }: { state: string; label: string }) {
  const tone: Tone = state === 'ACTIVE' ? 'good' : state === 'REVOKED' ? 'critical' : state === 'AWAITING_ACTIVATION' || state === 'SUSPENDED' || state === 'EXPIRED' ? 'warning' : 'neutral';
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

/**
 * Kişisel telefonda kart + geçiş anahtarı: kart okutulur, aynı hesaba bağlı geçiş anahtarı (parmak izi, yüz, ekran
 * kilidi) onaylanır. Ortak cihaz gerekmez; yalnız bu telefonda "hızlı giriş" ayarlanmışsa çalışır.
 */
export function CardPasskeyLogin({ elapsed, onError, onClose }: { elapsed: () => number; onError: (m: string | null) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  async function go(card: string) {
    setBusy(true);
    onError(null);
    try {
      const a = new Uint8Array(16);
      crypto.getRandomValues(a);
      const scanKey = btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const s = await api<{ requestId: string; challengeId: string; options: Parameters<typeof startAuthentication>[0]['optionsJSON'] }>('/auth/kart/anahtar', { method: 'POST', json: { card, scanKey } });
      const response = await startAuthentication({ optionsJSON: s.options });
      const r = await api<Me>('/auth/kart/anahtar/giris', { method: 'POST', json: { requestId: s.requestId, challengeId: s.challengeId, response, durationMs: elapsed() } });
      window.location.replace(r.home);
    } catch (e) {
      onError(cancelled(e) ? 'Geçiş anahtarı onaylanmadı. Kartı yeniden okutun ya da parolayla giriş yapın.' : e instanceof ApiError ? e.message : 'Giriş yapılamadı. Parolayla giriş yapın.');
      setBusy(false);
      onClose();
    }
  }
  if (busy) return <Loading label="Geçiş anahtarı bekleniyor…" />;
  return <QrScanner onCard={(c) => void go(c)} onCancel={onClose} />;
}
