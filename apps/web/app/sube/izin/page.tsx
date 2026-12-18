'use client';
import { FormEvent, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, StatusBadge, type Tone } from '@/components/ui';
import { StaffPage } from '../mobile';

type Status = 'PENDING' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
interface Kind { kind: string; label: string; hourly: boolean; document: boolean }
interface Leave { id: string; kind: string; kindLabel: string; from: string; to: string; hours: string | null; note: string | null; status: Status; statusLabel: string; decisionNote: string | null; canWithdraw: boolean; canAttach: boolean; attachment: { fileName: string; size: number } | null; byManager: boolean }
const TONE: Record<Status, Tone> = { PENDING: 'warning', IN_REVIEW: 'info', APPROVED: 'good', REJECTED: 'critical', CANCELLED: 'neutral' };
const todayIst = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const span = (l: { from: string; to: string; hours: string | null }) => (l.from === l.to ? date(l.from) : `${date(l.from)} – ${date(l.to)}`) + (l.hours ? ` · ${l.hours}` : '');

/**
 * 09.33 Personel mobil izin merkezi: talep oluştur, durumu izle, karar verilmemiş talebi geri çek, belge ekle.
 * Karar şube yöneticisinde veya merkezdedir; personel kendi talebini onaylayamaz. Sağlık belgesi ve açıklaması
 * yalnız yetkili merkez kullanıcılarına açılır (şube yöneticisi yalnız "belge var" bilgisini görür).
 */
export default function LeavePage() {
  const r = useApi<{ kinds: Kind[]; items: Leave[] }>('/benim/izin');
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const items = r.data?.items ?? [];
  const active = items.filter((x) => x.status === 'PENDING' || x.status === 'IN_REVIEW');
  const past = items.filter((x) => !(x.status === 'PENDING' || x.status === 'IN_REVIEW'));
  return (
    <StaffPage title="İzinlerim" description="İzin talebi oluşturun, durumunu izleyin. Karar şube yöneticinizde veya merkezdedir.">
      <ErrorState error={r.error} onRetry={r.reload} />
      {r.loading && !r.data ? <Loading /> : null}
      {msg ? <Alert tone={msg.tone} title={msg.text} /> : null}
      {r.data ? (
        <>
          <Card title="Yeni izin talebi">
            {open ? (
              <LeaveForm kinds={r.data.kinds} onCancel={() => setOpen(false)} onDone={async (t) => { setOpen(false); setMsg({ tone: 'good', text: t }); await r.reload(); }} />
            ) : <Button variant="primary" onClick={() => { setOpen(true); setMsg(null); }} data-testid="izin-yeni">İzin talebi oluştur</Button>}
          </Card>
          <Card title={`Karar bekleyen (${active.length})`}>
            {active.length ? <LeaveList items={active} onChanged={async (t) => { setMsg(t); await r.reload(); }} /> : <EmptyState title="Bekleyen talebiniz yok" reason="Gönderdiğiniz talepler karar verilene kadar burada görünür." />}
          </Card>
          <Card title="Geçmiş talepler">
            {past.length ? <LeaveList items={past} onChanged={async (t) => { setMsg(t); await r.reload(); }} /> : <EmptyState title="Geçmiş talep yok" reason="Onaylanan, reddedilen veya geri çektiğiniz talepler burada görünür." />}
          </Card>
        </>
      ) : null}
    </StaffPage>
  );
}

function LeaveList({ items, onChanged }: { items: Leave[]; onChanged: (m: { tone: Tone; text: string }) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<Record<string, HTMLInputElement | null>>({});
  async function withdraw(l: Leave) {
    if (busy) return;
    setBusy(l.id);
    try {
      await api(`/benim/izin/${l.id}/geri-cek`, { method: 'POST' });
      await onChanged({ tone: 'info', text: `${l.kindLabel} talebiniz geri çekildi` });
    } catch (e) {
      await onChanged({ tone: 'critical', text: e instanceof ApiError ? e.message : 'Bağlantı kurulamadı' });
    } finally {
      setBusy(null);
    }
  }
  async function attach(l: Leave, f: File | undefined) {
    if (!f || busy) return;
    setBusy(l.id);
    try {
      const fd = new FormData();
      fd.append('file', f);
      await api(`/benim/izin/${l.id}/belge`, { method: 'POST', body: fd });
      await onChanged({ tone: 'good', text: 'Belge eklendi' });
    } catch (e) {
      await onChanged({ tone: 'critical', text: e instanceof ApiError ? e.message : 'Belge yüklenemedi' });
    } finally {
      setBusy(null);
    }
  }
  return (
    <ul className="dj-task-list">
      {items.map((l) => (
        <li key={l.id} data-testid="izin-satir">
          <span>
            <strong>{l.kindLabel}</strong> · {span(l)}
            {l.note ? <><br /><span className="dj-small muted">{l.note}</span></> : null}
            {l.decisionNote ? <><br /><span className="dj-small">Karar notu: {l.decisionNote}</span></> : null}
            {l.attachment ? <><br /><a className="dj-small" href={`/api/benim/izin/${l.id}/belge`} target="_blank" rel="noreferrer">Belge: {l.attachment.fileName}</a></> : null}
            {l.byManager ? <><br /><span className="dj-small muted">Yöneticiniz sizin adınıza açtı</span></> : null}
            {(l.canWithdraw || l.canAttach) ? (
              <span className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                {l.canAttach ? (
                  <>
                    <input ref={(x) => { fileRef.current[l.id] = x; }} type="file" accept="application/pdf,image/jpeg,image/png" hidden aria-label={`${l.kindLabel} için belge seç`} onChange={(e) => void attach(l, e.target.files?.[0])} />
                    <Button size="sm" busy={busy === l.id} onClick={() => fileRef.current[l.id]?.click()}>Belge ekle</Button>
                  </>
                ) : null}
                {l.canWithdraw ? <Button size="sm" variant="ghost" busy={busy === l.id} onClick={() => void withdraw(l)}>Talebi geri çek</Button> : null}
              </span>
            ) : null}
          </span>
          <StatusBadge tone={TONE[l.status]}>{l.statusLabel}</StatusBadge>
        </li>
      ))}
    </ul>
  );
}

function LeaveForm({ kinds, onCancel, onDone }: { kinds: Kind[]; onCancel: () => void; onDone: (text: string) => Promise<void> }) {
  const [kind, setKind] = useState(kinds[0]?.kind ?? 'ANNUAL_LEAVE');
  const [from, setFrom] = useState(todayIst());
  const [to, setTo] = useState('');
  const [hourly, setHourly] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const k = kinds.find((x) => x.kind === kind);
  const isHourly = !!k?.hourly && hourly;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ id: string }>('/benim/izin', { method: 'POST', json: { kind, from, to: isHourly ? from : to || from, startTime: isHourly ? start || null : null, endTime: isHourly ? end || null : null, note: note.trim() || null } });
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        try {
          await api(`/benim/izin/${r.id}/belge`, { method: 'POST', body: fd });
        } catch (x) {
          return await onDone(`Talebiniz gönderildi ancak belge eklenemedi: ${x instanceof ApiError ? x.message : 'bağlantı hatası'}. Listeden yeniden ekleyin.`);
        }
      }
      await onDone('Talebiniz gönderildi. Karar verilince bildirim alırsınız.');
    } catch (x) {
      setErr(x instanceof ApiError ? x : new ApiError(0, 'NETWORK', 'Bağlantı kurulamadı, tekrar deneyin'));
    } finally {
      setBusy(false);
    }
  }
  const fieldErr = (f: string) => (err?.details as { field?: string; message: string }[] | undefined)?.find((d) => d.field === f)?.message;
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="İzin türü" required>{(id) => <select id={id} value={kind} onChange={(e) => { setKind(e.target.value); setHourly(false); }}>{kinds.map((x) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</select>}</Field>
      {k?.hourly ? (
        <label className="row" style={{ gap: 8, alignItems: 'center' }}><input type="checkbox" checked={hourly} onChange={(e) => setHourly(e.target.checked)} /> Saatlik izin (tek gün)</label>
      ) : null}
      <div className="dj-form-row">
        <Field label={isHourly ? 'Gün' : 'Başlangıç tarihi'} required error={fieldErr('from')}>{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
        {isHourly ? null : <Field label="Bitiş tarihi" optional hint="Tek gün için boş bırakın" error={fieldErr('to')}>{(id) => <input id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>}
      </div>
      {isHourly ? (
        <div className="dj-form-row">
          <Field label="Başlangıç saati" required error={fieldErr('startTime')}>{(id) => <input id={id} type="time" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
          <Field label="Bitiş saati" required error={fieldErr('endTime')}>{(id) => <input id={id} type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />}</Field>
        </div>
      ) : null}
      <Field label="Açıklama" optional hint={k?.kind === 'SICK_LEAVE' ? 'Sağlık bilgisi yalnız yetkili merkez kullanıcılarına görünür.' : undefined} error={fieldErr('note')}>{(id) => <textarea id={id} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300} />}</Field>
      <Field label="Belge" optional hint="PDF, JPEG veya PNG, en çok 2 MB. Sağlık raporunda rapor belgesini ekleyin.">{(id) => <input id={id} type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}</Field>
      {err && !['from', 'to', 'startTime', 'endTime', 'note'].some((f) => fieldErr(f)) ? <Alert tone="critical" title="Talep gönderilemedi">{err.message}</Alert> : null}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Button variant="primary" type="submit" busy={busy} data-testid="izin-gonder">Talebi gönder</Button>
        <Button onClick={onCancel}>Vazgeç</Button>
      </div>
    </form>
  );
}
