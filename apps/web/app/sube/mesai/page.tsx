'use client';
import { FormEvent, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Segmented, StatusBadge, type Tone } from '@/components/ui';
import { StaffPage } from '../mobile';

interface Rec { id: string; date: string; status: string; statusLabel: string; start: string | null; end: string | null; breakMinutes?: number; reviewLabel: string | null }
interface Corr { id: string; kindLabel: string; claimedStart: string | null; claimedEnd: string | null; reason: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; statusLabel: string; requestedAt: string }
type Kind = 'START' | 'END' | 'BOTH' | 'BREAK';
const hm = (x: string | null) => (x ? x.slice(11, 16) : '—');
const TONE: Record<Corr['status'], Tone> = { PENDING: 'warning', APPROVED: 'good', REJECTED: 'critical' };
const todayIst = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });

/**
 * 09.25 Mesai kayıtlarım ve "Yardım iste": konum doğrulanamadığında veya unutulduğunda saat düzeltme talebi.
 * Talep mesaiyi doğrudan başlatmaz/bitirmez; yöneticinin (kendi talebi ise merkezin) onayıyla kayda işlenir.
 */
export default function MyWorkPage() {
  const r = useApi<{ records: Rec[]; corrections: Corr[] }>('/benim/mesai');
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => { if (new URLSearchParams(window.location.search).get('yardim')) void Promise.resolve().then(() => setOpen(true)); }, []);
  return (
    <StaffPage title="Mesai kayıtlarım" description="Son 14 günün mesai kayıtları ve saat düzeltme talepleriniz">
      <ErrorState error={r.error} onRetry={r.reload} />
      {r.loading && !r.data ? <Loading /> : null}
      {done ? <Alert tone="good" title="Talebiniz gönderildi">Şube yöneticiniz onaylayınca kayda işlenir. Sonucu bu sayfada görürsünüz.</Alert> : null}
      <Card title="Yardım iste" subtitle="Konum doğrulanamadı, mesaiyi başlatmayı, bitirmeyi veya molayı bitirmeyi unuttunuz ya da saat yanlış ise düzeltme isteyin.">
        {open && r.data ? (
          <CorrectionForm records={r.data.records} onDone={async () => { setOpen(false); setDone(true); await r.reload(); }} />
        ) : <Button variant="primary" onClick={() => { setOpen(true); setDone(false); }}>Saat düzeltmesi iste</Button>}
      </Card>
      {r.data ? (
        <>
          <Card title="Taleplerim">
            {r.data.corrections.length ? (
              <ul className="dj-task-list">
                {r.data.corrections.map((c) => (
                  <li key={c.id}><span>{c.kindLabel}: {[c.claimedStart ? `başlangıç ${date(c.claimedStart.slice(0, 10))} ${hm(c.claimedStart)}` : null, c.claimedEnd ? `bitiş ${hm(c.claimedEnd)}` : null].filter(Boolean).join(', ')}<br /><span className="dj-small muted">{c.reason}</span></span><StatusBadge tone={TONE[c.status]}>{c.statusLabel}</StatusBadge></li>
                ))}
              </ul>
            ) : <EmptyState title="Düzeltme talebiniz yok" reason="Saatlerde sorun olursa “Saat düzeltmesi iste” ile bildirin." />}
          </Card>
          <Card title="Kayıtlarım">
            {r.data.records.length ? (
              <ul className="dj-task-list">
                {r.data.records.map((x) => (
                  <li key={x.id}><span><strong>{date(x.date)}</strong> · {hm(x.start)}–{x.end ? hm(x.end) : 'devam ediyor'}{x.breakMinutes ? ` · mola ${x.breakMinutes} dk` : ''}{x.reviewLabel ? <><br /><span className="dj-small muted">{x.reviewLabel}</span></> : null}</span><StatusBadge tone={x.status === 'STARTED' ? 'good' : 'neutral'}>{x.statusLabel}</StatusBadge></li>
                ))}
              </ul>
            ) : <EmptyState title="Son 14 günde mesai kaydı yok" reason="Mesaiye başladığınızda kayıt burada görünür." />}
          </Card>
        </>
      ) : null}
    </StaffPage>
  );
}

function CorrectionForm({ records, onDone }: { records: Rec[]; onDone: () => Promise<void> }) {
  const openRec = records.find((x) => x.status === 'STARTED' && !x.end);
  const [kind, setKind] = useState<Kind>(openRec ? 'END' : 'BOTH');
  const [day, setDay] = useState(openRec?.date ?? todayIst());
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const dayRecords = records.filter((x) => x.date === day);
  const recordId = kind === 'END' ? (dayRecords.find((x) => !x.end)?.id ?? null) : kind === 'BREAK' ? (dayRecords[0]?.id ?? null) : null;
  const noRecord = kind === 'BREAK' && !recordId;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api('/benim/mesai/duzeltme', { method: 'POST', json: { kind, date: day, start: kind !== 'END' ? start || null : null, end: kind !== 'START' ? end || null : null, reason, recordId } });
      await onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x : new ApiError(0, 'NETWORK', 'Bağlantı kurulamadı, tekrar deneyin'));
    } finally {
      setBusy(false);
    }
  }
  const fieldErr = (f: string) => (err?.details as { field?: string; message: string }[] | undefined)?.find((d) => d.field === f)?.message;
  return (
    <form className="stack" onSubmit={submit}>
      <Segmented label="Neyi düzeltmek istiyorsunuz?" value={kind} onChange={setKind} options={[{ value: 'START', label: 'Başlangıç' }, { value: 'END', label: 'Bitiş' }, { value: 'BOTH', label: 'İkisi de' }, { value: 'BREAK', label: 'Mola' }]} />
      <Field label="Gün" required error={fieldErr('date')}>{(id) => <input id={id} type="date" value={day} max={todayIst()} onChange={(e) => setDay(e.target.value)} required />}</Field>
      <div className="dj-form-row">
        {noRecord ? <Alert tone="warning" title="Bu gün için mesai kaydınız yok">Mola düzeltmesi, o günün mesai kaydına eklenir. Önce mesai saatleri için talep gönderin.</Alert> : null}
        {kind !== 'END' ? <Field label={kind === 'BREAK' ? 'Mola başlangıcı' : 'Başlangıç saati'} required error={fieldErr('start')}>{(id) => <input id={id} type="time" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field> : null}
        {kind !== 'START' ? <Field label={kind === 'BREAK' ? 'Mola bitişi' : 'Bitiş saati'} required error={fieldErr('end')}>{(id) => <input id={id} type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />}</Field> : null}
      </div>
      <Field label="Gerekçe" required hint="Örnek: Konum açılmadı, 09.00'da şubedeydim." error={fieldErr('reason')}>{(id) => <textarea id={id} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} required />}</Field>
      {err && !fieldErr('date') && !fieldErr('start') && !fieldErr('end') && !fieldErr('reason') ? <Alert tone="critical" title="Talep gönderilemedi">{err.message}</Alert> : null}
      <Button variant="primary" type="submit" busy={busy} disabled={noRecord}>Talebi gönder</Button>
    </form>
  );
}
