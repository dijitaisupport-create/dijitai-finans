'use client';
/**
 * 09.30 Sevkiyat teslim alma formu (kişisel telefon, şube terminali ve merkez ortak kullanır).
 * Eksiksiz teslim tek dokunuştur; ayrıntı alanları yalnız "Fark var" seçilince açılır.
 * Seçenekler: eksiksiz, eksik / fazla / hasarlı bildir (farkla teslim), kısmi teslim (kalan sonra gelir), reddet.
 * Fotoğraf ve açıklama isteğe bağlıdır; ret için açıklama zorunludur. Miktarlar sunucuda yeniden hesaplanır.
 */
import { FormEvent, useRef, useState } from 'react';
import { ApiError, newKey } from '@/lib/api';
import { date } from '@/lib/format';
import { Alert, Button, Card, Field, StatusBadge, type Tone } from '@/components/ui';

export interface DeliveryLine { id: string; name: string; unit: string | null; expected: string; received: string | null; remaining: string; damaged: string; excess: string }
export interface DeliveryView { id: string; shipmentNo: string; status: string; statusLabel: string; sender: string; senderKind: 'SUPPLIER' | 'WAREHOUSE'; branchName: string; waybillNo: string; expectedDate: string | null; canReceive: boolean; lines: DeliveryLine[] }
export type Outcome = 'FULL' | 'WITH_DIFF' | 'PARTIAL' | 'REJECTED';
export interface ReceivePayload { outcome: Outcome; lines: { lineId: string; received: string; damaged?: string }[]; note: string | null; idempotencyKey: string }
export interface ReceiveResult { status: string; statusLabel: string; differences: boolean; diffText?: string | null; repeat?: boolean }

export const qtyText = (v: string | null | undefined) => (v == null ? '—' : Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 3 }));
const STATUS_TONE: Record<string, Tone> = { EXPECTED: 'info', PARTIAL: 'warning', RECEIVED: 'good', REJECTED: 'critical', CANCELLED: 'neutral' };
export const DeliveryStatus = ({ status, label }: { status: string; label: string }) => <StatusBadge tone={STATUS_TONE[status] ?? 'neutral'}>{label}</StatusBadge>;

/** Sevkiyat bilgisi: no, gönderen, alıcı şube, ürünler ve beklenen miktarlar, durum (fiyat yok) */
export function DeliverySummary({ d }: { d: DeliveryView }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <dl className="dj-dl">
        <dt>Sevkiyat no</dt><dd className="dj-pass-serial">{d.shipmentNo}</dd>
        <dt>{d.senderKind === 'WAREHOUSE' ? 'Gönderen depo' : 'Tedarikçi'}</dt><dd>{d.sender}</dd>
        <dt>Alıcı şube</dt><dd>{d.branchName}</dd>
        <dt>Durum</dt><dd><DeliveryStatus status={d.status} label={d.statusLabel} /></dd>
        {d.expectedDate ? <><dt>Beklenen tarih</dt><dd>{date(d.expectedDate)}</dd></> : null}
      </dl>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <thead><tr><th>Ürün</th><th className="num">Beklenen</th><th className="num">Gelen</th><th className="num">Kalan</th></tr></thead>
          <tbody>
            {d.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.name}{Number(l.damaged) > 0 ? <><br /><span className="dj-small muted">Hasarlı {qtyText(l.damaged)}</span></> : null}</td>
                <td className="num">{qtyText(l.expected)} {l.unit ?? ''}</td>
                <td className="num">{qtyText(l.received)}</td>
                <td className="num">{qtyText(l.remaining)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Teslim alma kararı. `send` sunucuya gönderir (fotoğraf varsa çok parçalı). Aynı işlem anahtarı bağlantı
 * kesilip yeniden gönderildiğinde korunur; sunucu ikinci kaydı üretmez.
 */
export function ReceiveForm({ d, who, send, onDone }: { d: DeliveryView; who?: string; send: (p: ReceivePayload, photo: File | null) => Promise<ReceiveResult>; onDone?: (r: ReceiveResult) => void }) {
  const open = d.lines.filter((l) => Number(l.remaining) > 0);
  const [mode, setMode] = useState<'quick' | 'diff'>('quick');
  const [kind, setKind] = useState<'WITH_DIFF' | 'PARTIAL' | 'REJECTED'>('WITH_DIFF');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [dmg, setDmg] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<ReceiveResult | null>(null);
  const key = useRef<string | null>(null);

  async function submit(outcome: Outcome, e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    if (outcome === 'REJECTED' && !note.trim()) return setErr('Reddetme nedenini açıklamaya yazın.');
    setBusy(true);
    setErr(null);
    key.current ??= newKey();
    const lines = outcome === 'WITH_DIFF' || outcome === 'PARTIAL' ? open.map((l) => ({ lineId: l.id, received: (qty[l.id] ?? l.remaining).trim().replace(',', '.') || '0', ...(outcome === 'WITH_DIFF' && dmg[l.id] ? { damaged: dmg[l.id].trim().replace(',', '.') } : {}) })) : [];
    try {
      const r = await send({ outcome, lines, note: note.trim() || null, idempotencyKey: key.current }, photo);
      setDone(r);
      onDone?.(r);
    } catch (x) {
      const a = x instanceof ApiError ? x : null;
      if (a && a.status !== 0) key.current = null;
      setErr(a?.message ?? 'Bağlantı kurulamadı. Tekrar deneyin; aynı işlem yeniden gönderilir, iki kez kaydedilmez.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Alert tone={done.differences ? 'warning' : 'good'} title={`${d.shipmentNo}: ${done.statusLabel}`}>
        {done.differences ? `Fark merkeze incelemeye gönderildi${done.diffText ? `: ${done.diffText}` : '.'}` : 'Miktarlar sevkiyatla aynı.'}
      </Alert>
    );
  }
  if (!d.canReceive) return <Alert tone="info" title="Bu sevkiyat teslim almaya kapalı">Durum: {d.statusLabel}.</Alert>;

  return (
    <div className="stack">
      {who ? <p className="dj-small muted" style={{ margin: 0 }}>Teslim alan: <strong>{who}</strong></p> : null}
      {err ? <Alert tone="critical" title={err} /> : null}
      {mode === 'quick' ? (
        <div className="stack" style={{ gap: 8 }}>
          <Button variant="primary" busy={busy} onClick={() => void submit('FULL')}>Eksiksiz teslim al</Button>
          <Button onClick={() => setMode('diff')}>Fark var (eksik, fazla, hasarlı, kısmi veya ret)</Button>
        </div>
      ) : (
        <form className="stack" onSubmit={(e) => void submit(kind, e)}>
          <fieldset className="dj-choice" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, marginBottom: 6 }}>Ne oldu?</legend>
            <label className="dj-check-inline"><input type="radio" name="kind" checked={kind === 'WITH_DIFF'} onChange={() => setKind('WITH_DIFF')} /> Eksik, fazla veya hasarlı ürün var</label>
            <label className="dj-check-inline"><input type="radio" name="kind" checked={kind === 'PARTIAL'} onChange={() => setKind('PARTIAL')} /> Kısmi teslim: kalanı sonra gelecek</label>
            <label className="dj-check-inline"><input type="radio" name="kind" checked={kind === 'REJECTED'} onChange={() => setKind('REJECTED')} /> Teslimatı reddet</label>
          </fieldset>
          {kind !== 'REJECTED' ? (
            <div className="stack" style={{ gap: 8 }}>
              <p className="dj-small muted" style={{ margin: 0 }}>Gelen sağlam miktarı yazın. {kind === 'WITH_DIFF' ? 'Fazla geldiyse beklenenden büyük yazın; hasarlıları ayrı girin.' : 'Kalan miktar açık kalır.'}</p>
              {open.map((l) => (
                <div key={l.id} className="dj-form-row">
                  <Field label={`${l.name} · gelen${l.unit ? ` (${l.unit})` : ''}`} hint={`Beklenen ${qtyText(l.remaining)}`}>{(id) => <input id={id} inputMode="decimal" value={qty[l.id] ?? qtyText(l.remaining).replace(/\./g, '')} onChange={(e) => setQty((x) => ({ ...x, [l.id]: e.target.value }))} />}</Field>
                  {kind === 'WITH_DIFF' ? <Field label="Hasarlı">{(id) => <input id={id} inputMode="decimal" placeholder="0" value={dmg[l.id] ?? ''} onChange={(e) => setDmg((x) => ({ ...x, [l.id]: e.target.value }))} />}</Field> : null}
                </div>
              ))}
            </div>
          ) : null}
          <Field label={kind === 'REJECTED' ? 'Reddetme nedeni' : 'Açıklama'} required={kind === 'REJECTED'}>{(id) => <textarea id={id} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          <Field label="Fotoğraf (isteğe bağlı)">{(id) => <input id={id} type="file" accept="image/*" capture="environment" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />}</Field>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button variant={kind === 'REJECTED' ? 'danger' : 'primary'} type="submit" busy={busy}>{kind === 'REJECTED' ? 'Teslimatı reddet' : kind === 'PARTIAL' ? 'Kısmi teslim al' : 'Farkla teslim al'}</Button>
            <Button type="button" variant="ghost" onClick={() => { setMode('quick'); setErr(null); }}>Vazgeç</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Teslim alma sonucu kartı (liste dönüşüyle) */
export function ReceiveCard({ d, who, send, onBack, onReceived }: { d: DeliveryView; who?: string; send: (p: ReceivePayload, photo: File | null) => Promise<ReceiveResult>; onBack: () => void; onReceived?: () => void }) {
  const [finished, setFinished] = useState(false);
  return (
    <Card title={`${d.sender} · ${d.shipmentNo}`} subtitle={`İrsaliye ${d.waybillNo} · ${d.branchName}`}>
      <DeliverySummary d={d} />
      <ReceiveForm d={d} who={who} send={send} onDone={() => { setFinished(true); onReceived?.(); }} />
      <Button variant={finished ? 'primary' : 'ghost'} onClick={onBack}>{finished ? 'Teslimat listesine dön' : 'Listeye dön'}</Button>
    </Card>
  );
}

/** Çok parçalı gövde: veriler "data" alanında JSON, fotoğraf "foto" alanında */
export function receiveBody(p: object, photo: File | null): { body: FormData } | { json: object } {
  if (!photo) return { json: p };
  const fd = new FormData();
  fd.append('data', JSON.stringify(p));
  fd.append('foto', photo);
  return { body: fd };
}
