'use client';
/**
 * 09.30 Şube terminali: ortak (yetkili) cihazda teslim alma. Oturum açmadan çalışır; cihaz kendi anahtarıyla imzalar.
 * 1) Kişi kartını okutur (QR kart kamerayla, NFC kart okuyucuya dokundurularak) ve PIN girer.
 * 2) PIN doğrulanınca ad, görev, şube ve teslim alma yetkisi görünür (PIN'den önce kimlik gösterilmez).
 * 3) Yetkiliyse sevkiyat QR'ı okutulur veya listeden seçilir, miktarlar kontrol edilip onaylanır.
 * Kart okutma kendiliğinden teslimat veya stok hareketi oluşturmaz. Doğrulama 5 dakika geçerli ve tek kullanımlıktır.
 */
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { signNonce } from '@/lib/device-key';
import { Brandmark } from '@/components/brand';
import { Alert, Button, Card, EmptyState, Field, Loading, StatusBadge } from '@/components/ui';
import { PinPad, QrScanner, cardPayloadFromText, shipmentQrFromText } from '@/components/quick-login';
import { NfcIcon } from '@/components/pass-card';
import { DeliveryStatus, ReceiveCard, receiveBody, type DeliveryView, type ReceivePayload, type ReceiveResult } from '@/components/delivery-receive';

interface Who { name: string; title: string; branchName: string; canReceive: boolean; method: 'NFC_PIN' | 'QR_PIN'; verificationId: string | null; expiresAt: string | null; deliveries: { id: string; shipmentNo: string; status: string; statusLabel: string; supplier: string; waybillNo: string; lines: number }[] }
type CardRead = { qr: string } | { nfc: string };

async function proof() {
  const { nonce } = await api<{ nonce: string }>('/terminal/sinama', { method: 'POST' });
  const signature = await signNonce(nonce);
  if (!signature) throw new ApiError(401, 'DEVICE_PROOF', 'Bu cihaz yetkili şube cihazı değil. Merkezden eşleştirme isteyin.');
  return { nonce, signature };
}
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Sunucuya ulaşılamadı. Tekrar deneyin.');

export default function TerminalPage() {
  const [step, setStep] = useState<'card' | 'qr' | 'nfc' | 'pin' | 'who'>('card');
  const [card, setCard] = useState<CardRead | null>(null);
  const [pin, setPin] = useState('');
  const [who, setWho] = useState<Who | null>(null);
  const [view, setView] = useState<DeliveryView | null>(null);
  const [scanShip, setScanShip] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  // Doğrulama tek kullanımlıktır: teslim alındıktan sonra liste dönüşü oturumu kapatır, sıradaki kişi kartını okutur
  const [received, setReceived] = useState(false);

  const reset = useCallback(() => { setReceived(false); setStep('card'); setCard(null); setPin(''); setWho(null); setView(null); setScanShip(false); setLeft(null); }, []);

  // Doğrulama süresi dolunca kimlik ekrandan kalkar
  useEffect(() => {
    if (!who?.expiresAt) return;
    const tick = () => {
      const s = Math.max(0, Math.round((new Date(who.expiresAt!).getTime() - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) { reset(); setErr('Süre doldu. Kartınızı yeniden okutun.'); }
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [who, reset]);

  async function verify(e?: FormEvent) {
    e?.preventDefault();
    if (busy || !card || !/^\d{6}$/.test(pin)) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<Who>('/terminal/teslimat/kimlik', { method: 'POST', json: { proof: await proof(), card, pin } });
      setWho(r); setStep('who'); setPin(''); setCard(null);
    } catch (x) {
      setErr(errText(x));
      setPin('');
      // NFC okutması tek kullanımlıktır (sayaç); hatalı PIN'de bile kart yeniden okutulur. QR kartta yalnız PIN tekrar istenir.
      if (!(x instanceof ApiError && x.code === 'VERIFY_FAILED' && card && 'qr' in card)) { setCard(null); setStep('card'); }
    }
    finally { setBusy(false); }
  }

  const openShip = useCallback(async (by: { qr: string } | { id: string }) => {
    if (!who?.verificationId) return;
    setScanShip(false); setErr(null);
    try { setView(await api<DeliveryView>('/terminal/teslimat/bul', { method: 'POST', json: { verificationId: who.verificationId, ...by } })); }
    catch (x) { setErr(errText(x)); }
  }, [who]);

  const send = async (p: ReceivePayload, photo: File | null): Promise<ReceiveResult> =>
    api<ReceiveResult>(`/terminal/teslimat/${view!.id}/kabul`, { method: 'POST', ...receiveBody({ ...p, verificationId: who!.verificationId }, photo) });

  return (
    <main className="dj-auth" data-variant="branch">
      <section className="dj-auth-hero" aria-label="Dijitai Finans">
        <Brandmark width={130} />
        <div className="dj-auth-hero-body">
          <p className="dj-eyebrow"><span aria-hidden="true" className="dot" />Şube terminali</p>
          <p className="dj-auth-title">Teslim alma</p>
        </div>
      </section>
      <section className="dj-auth-panel">
      <div className="stack dj-auth-form" style={{ maxWidth: 640 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0 }}>Teslim alma terminali</h1>
          {step !== 'card' ? <Button size="sm" variant="ghost" onClick={() => { reset(); setErr(null); }}>Çıkış · Personel değiştir</Button> : null}
        </div>
        {err ? <Alert tone="critical" title={err} action={<button className="dj-linklike" onClick={() => setErr(null)}>Kapat</button>} /> : null}

        {step === 'card' ? (
          <Card title="Kartınızı okutun" subtitle="Teslim almak için önce kimliğinizi doğrulayın. Kart okutmak tek başına kayıt oluşturmaz.">
            <div className="stack" style={{ gap: 8 }}>
              <Button variant="primary" onClick={() => setStep('nfc')}><NfcIcon size={18} /> NFC kartı okuyucuya dokundur</Button>
              <Button onClick={() => setStep('qr')}>QR kartı kamerayla okut</Button>
            </div>
          </Card>
        ) : null}
        {step === 'qr' ? <Card title="QR kartınızı okutun"><QrScanner onCard={(t) => { setCard({ qr: t }); setStep('pin'); }} onCancel={() => setStep('card')} accept={cardPayloadFromText} /></Card> : null}
        {step === 'nfc' ? <NfcRead onRead={(m) => { setCard({ nfc: m }); setStep('pin'); }} onCancel={() => setStep('card')} /> : null}
        {step === 'pin' ? (
          <Card title="PIN’inizi girin" subtitle="Kimliğiniz PIN doğrulandıktan sonra görünür.">
            <form className="stack" onSubmit={verify}>
              <PinPad id="tpin" label="6 haneli PIN" value={pin} onChange={setPin} onSubmit={() => void verify()} autoFocus disabled={busy} />
              <Button variant="primary" type="submit" busy={busy} disabled={pin.length !== 6}>Kimliğimi doğrula</Button>
            </form>
          </Card>
        ) : null}

        {step === 'who' && who ? (
          <>
            <Card title={who.name} subtitle={[who.title, who.branchName].filter(Boolean).join(' · ')}>
              <p style={{ margin: 0 }}>
                {who.canReceive ? <StatusBadge tone="good">Teslim alma yetkisi var</StatusBadge> : <StatusBadge tone="critical">Teslim alma yetkisi yok</StatusBadge>}{' '}
                <span className="dj-small muted">{who.method === 'NFC_PIN' ? 'NFC kart + PIN' : 'QR kart + PIN'}{left != null ? ` · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} kaldı` : ''}</span>
              </p>
              {!who.canReceive ? <p className="dj-small muted" style={{ margin: 0 }}>Mal kabulü sorumluluğu şube yöneticisi veya merkez tarafından verilir.</p> : null}
            </Card>
            {who.canReceive && view ? <ReceiveCard d={view} who={who.name} send={send} onBack={() => (received ? reset() : setView(null))} onReceived={() => setReceived(true)} /> : null}
            {who.canReceive && !view ? (
              scanShip ? (
                <Card title="Teslimat QR’ını okutun"><QrScanner onCard={(t) => void openShip({ qr: t })} onCancel={() => setScanShip(false)} accept={shipmentQrFromText} hint="Sevk irsaliyesindeki veya gönderenin ekranındaki teslimat QR’ını çerçeveye tutun." wrong="Bu QR bir Dijitai teslimat kodu değil." fallback="Teslimatı listeden seçin." /></Card>
              ) : (
                <Card title="Bekleyen teslimatlar" actions={<Button size="sm" variant="primary" onClick={() => setScanShip(true)}>Teslimat QR’ını okut</Button>}>
                  {who.deliveries.length ? (
                    <ul className="dj-task-list">{who.deliveries.map((d) => <li key={d.id}><span><strong>{d.supplier}</strong> · {d.shipmentNo} <DeliveryStatus status={d.status} label={d.statusLabel} /><br /><span className="dj-small muted">İrsaliye {d.waybillNo} · {d.lines} kalem</span></span><Button size="sm" onClick={() => void openShip({ id: d.id })}>Aç</Button></li>)}</ul>
                  ) : <EmptyState title="Bu şubede bekleyen teslimat yok" reason="Gelen sevkiyatın QR’ını okutarak da açabilirsiniz." />}
                </Card>
              )
            ) : null}
          </>
        ) : null}
      </div>
      </section>
    </main>
  );
}

/**
 * NFC okuma. Klavye gibi çalışan USB/Bluetooth okuyucular kodu odaktaki alana yazar; Android Chrome'da Web NFC
 * desteklenirse kart doğrudan okunur. İçerik sunucuda imza, sayaç ve kart durumu ile doğrulanır (UID tek başına yetmez).
 */
function NfcRead({ onRead, onCancel }: { onRead: (m: string) => void; onCancel: () => void }) {
  const [v, setV] = useState('');
  const [web, setWeb] = useState<'idle' | 'on' | 'none'>('idle');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const NDEF = (window as unknown as { NDEFReader?: new () => { scan: (o?: { signal?: AbortSignal }) => Promise<void>; onreading: ((e: { message: { records: { recordType: string; data: DataView }[] } }) => void) | null } }).NDEFReader;
    if (!NDEF) { void Promise.resolve().then(() => setWeb('none')); return; }
    const ac = new AbortController();
    const r = new NDEF();
    r.onreading = (e) => {
      const rec = e.message.records.find((x) => x.recordType === 'text' || x.recordType === 'url');
      if (rec) onRead(new TextDecoder().decode(rec.data).trim());
    };
    r.scan({ signal: ac.signal }).then(() => setWeb('on')).catch(() => setWeb('none'));
    return () => ac.abort();
  }, [onRead]);
  return (
    <Card title="Kartı okuyucuya dokundurun" subtitle={web === 'on' ? 'Kartı telefonun arkasına yaklaştırın.' : 'Okuyucu kodu aşağıdaki alana kendisi yazar.'}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onRead(v.trim()); }}>
        <Field label="Okuyucudan gelen kod">{(id) => <input id={id} ref={ref} value={v} onChange={(e) => setV(e.target.value)} autoComplete="off" spellCheck={false} />}</Field>
        <div className="row" style={{ gap: 8 }}>
          <Button variant="primary" type="submit" disabled={!v.trim()}>Devam et</Button>
          <Button type="button" variant="ghost" onClick={onCancel}>Vazgeç</Button>
        </div>
        {web === 'idle' ? <Loading label="Okuyucu hazırlanıyor…" /> : null}
      </form>
    </Card>
  );
}
