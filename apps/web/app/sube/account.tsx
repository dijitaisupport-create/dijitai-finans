'use client';
/**
 * Paket 09.23: şube personeli "Hesabım" — kart PIN'ini değiştirme ve geçiş anahtarları; ortak cihazda hareketsizlik çıkışı.
 */
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Alert, Button, Card } from '@/components/ui';
import { PasskeyManager, PinPad } from '@/components/quick-login';

export const IDLE_MINUTES = 10;

/** Ortak şube cihazında belirli süre dokunulmazsa oturumu kapatır (bir sonraki kişi kendi kartıyla girer) */
export function useIdleLogout(enabled: boolean, onIdle: () => void) {
  const last = useRef(0);
  const fn = useRef(onIdle);
  useEffect(() => {
    fn.current = onIdle;
  }, [onIdle]);
  useEffect(() => {
    if (!enabled) return;
    last.current = Date.now();
    const bump = () => { last.current = Date.now(); };
    const evs = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const t = window.setInterval(() => {
      if (Date.now() - last.current > IDLE_MINUTES * 60_000) fn.current();
    }, 15_000);
    return () => {
      evs.forEach((e) => window.removeEventListener(e, bump));
      window.clearInterval(t);
    };
  }, [enabled]);
}

function PinChange() {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (next !== next2) return setMsg({ tone: 'critical', text: 'Yeni PIN’i iki kez aynı girin.' });
    setBusy(true);
    setMsg(null);
    try {
      await api('/auth/kart/pin', { method: 'POST', json: { currentPin: cur, newPin: next } });
      setMsg({ tone: 'good', text: 'PIN değiştirildi. Bir sonraki girişte yeni PIN’inizi kullanın.' });
      setCur(''); setNext(''); setNext2('');
    } catch (err) {
      setMsg({ tone: 'critical', text: err instanceof ApiError ? err.message : 'PIN değiştirilemedi' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Kart PIN’im" subtitle="PIN’inizi kimseyle paylaşmayın. Unutursanız merkez yöneticisi sıfırlar.">
      <form onSubmit={submit} className="stack" noValidate>
        {msg ? <Alert tone={msg.tone} title={msg.tone === 'good' ? 'Tamam' : 'Yapılamadı'}>{msg.text}</Alert> : null}
        <PinPad id="pin-mevcut" label="Mevcut PIN" value={cur} onChange={setCur} />
        <PinPad id="pin-yeni" label="Yeni PIN (4–6 hane)" value={next} onChange={setNext} />
        <PinPad id="pin-yeni2" label="Yeni PIN tekrar" value={next2} onChange={setNext2} />
        <Button variant="primary" type="submit" busy={busy} disabled={cur.length < 4 || next.length < 4}>PIN’i değiştir</Button>
      </form>
    </Card>
  );
}

export function BranchAccount({ via, sharedDevice }: { via?: string; sharedDevice?: boolean }) {
  return (
    <div className="stack">
      {via === 'CARD' ? <PinChange /> : null}
      <PasskeyManager sharedDevice={sharedDevice} />
    </div>
  );
}
