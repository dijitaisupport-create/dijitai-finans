'use client';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Loading } from '@/components/ui';
import { StaffPage } from '../mobile';

interface Item { id: string; supplier: string; waybillNo: string; expectedDate: string | null; lines: number }
interface Detail { id: string; status: string; supplier: string; waybillNo: string; waybillDate: string | null; expectedDate: string | null; lines: { id: string; name: string; unit: string; expected: string; received: string | null }[] }
const num = (v: string) => Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 3 });

/**
 * 09.29 Beklenen teslimatlar: merkezin girdiği irsaliye satırları gelen miktarla kaydedilir. Kayıt mevcut mal kabulü
 * akışını kullanır (stok bir kez hareket eder, finans kaydı oluşmaz). Fark varsa merkez incelemesine gider.
 */
export default function DeliveriesPage() {
  const [id, setId] = useState<string | null | undefined>(undefined);
  useEffect(() => { void Promise.resolve().then(() => setId(new URLSearchParams(window.location.search).get('id'))); }, []);
  const list = useApi<{ allowed: boolean; deliveries: Item[] }>(id === null ? '/benim/teslimatlar' : null);
  return (
    <StaffPage title="Beklenen teslimatlar" description="Gelen malı irsaliyedeki miktarlarla karşılaştırıp kaydedin">
      {id ? <Receive id={id} onBack={() => { window.history.replaceState(null, '', '/sube/teslimat'); setId(null); }} /> : null}
      {id === null ? (
        <>
          <ErrorState error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && !list.data.allowed ? <Alert tone="info" title="Mal kabulü yetkiniz yok">Mal kabulü sorumluluğu verilen personel ve şube yöneticisi bu ekranı kullanır.</Alert> : null}
          {list.data?.allowed ? (
            <Card title="Bekleyenler">
              {list.data.deliveries.length ? (
                <ul className="dj-task-list">
                  {list.data.deliveries.map((d) => <li key={d.id}><span><strong>{d.supplier}</strong> · İrsaliye {d.waybillNo}<br /><span className="dj-small muted">{d.expectedDate ? `Beklenen ${date(d.expectedDate)} · ` : ''}{d.lines} kalem</span></span><Link className="dj-btn" data-size="sm" data-variant="primary" href={`/sube/teslimat?id=${d.id}`} onClick={(e) => { e.preventDefault(); window.history.replaceState(null, '', `/sube/teslimat?id=${d.id}`); setId(d.id); }}>Malı teslim al</Link></li>)}
                </ul>
              ) : <EmptyState title="Bekleyen teslimat yok" reason="Merkez bir teslimat girdiğinde burada görünür." />}
            </Card>
          ) : null}
        </>
      ) : null}
    </StaffPage>
  );
}

function Receive({ id, onBack }: { id: string; onBack: () => void }) {
  const r = useApi<Detail>(`/benim/teslimatlar/${id}`);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ differences: { name: string; expected: number; received: number; diff: number }[] } | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const lines = d.lines.map((l) => ({ lineId: l.id, quantity: (qty[l.id] ?? l.expected).trim() || '0' }));
      setResult(await api<{ differences: { name: string; expected: number; received: number; diff: number }[] }>(`/benim/teslimatlar/${id}/kabul`, { method: 'POST', json: { lines, note: note.trim() || null } }));
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : 'Bağlantı kurulamadı, tekrar deneyin');
    } finally {
      setBusy(false);
    }
  }
  if (result || d.status === 'RECEIVED') {
    const diffs = result?.differences ?? [];
    return (
      <Card title="Mal kabulü kaydedildi" subtitle={`${d.supplier} · İrsaliye ${d.waybillNo}`}>
        {diffs.length ? <Alert tone="warning" title="Fark merkeze bildirildi">{diffs.map((x) => `${x.name}: ${x.diff < 0 ? `${-x.diff} eksik` : `${x.diff} fazla`}`).join(', ')}</Alert> : <p style={{ margin: 0 }}>Gelen miktarlar irsaliyeyle aynı.</p>}
        <Button onClick={onBack}>Teslimat listesine dön</Button>
      </Card>
    );
  }
  return (
    <Card title={d.supplier} subtitle={`İrsaliye ${d.waybillNo}${d.waybillDate ? ` · ${date(d.waybillDate)}` : ''}`}>
      <form className="stack" onSubmit={submit}>
        <p className="dj-small muted" style={{ margin: 0 }}>Her kalemi sayın. Gelen miktar beklenenden farklıysa değiştirin; fark merkeze bildirilir.</p>
        {d.lines.map((l) => (
          <div key={l.id} className="dj-cal-day">
            <label htmlFor={`q-${l.id}`}><strong>{l.name}</strong><br /><span className="dj-small muted">Beklenen {num(l.expected)} {l.unit}</span></label>
            <span className="row" style={{ alignItems: 'center', gap: 6 }}>
              <input id={`q-${l.id}`} inputMode="decimal" style={{ width: 96, textAlign: 'right' }} value={qty[l.id] ?? String(Number(l.expected))} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} aria-label={`${l.name} gelen miktar (${l.unit})`} />
              <span className="dj-small">{l.unit}</span>
            </span>
          </div>
        ))}
        <label className="dj-small" htmlFor="tnote">Not (isteğe bağlı)</label>
        <textarea id="tnote" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        {err ? <Alert tone="critical" title="Kaydedilemedi">{err}</Alert> : null}
        <Button variant="primary" type="submit" busy={busy}>Mal kabulünü kaydet</Button>
      </form>
    </Card>
  );
}
