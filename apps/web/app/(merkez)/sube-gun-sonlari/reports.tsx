'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, SelectOptions, Segmented, StatusBadge, type Tone } from '@/components/ui';

type Msg = { tone: Tone; title: string; text?: string };
interface Row {
  id: string; branchId: string; branch: string; date: string; cash: string | null; pos: string; other: string; total: string;
  report: { status: 'SUBMITTED' | 'CORRECTION' | 'DONE'; label: string; version: number };
  sales: { status: 'PENDING' | 'POSTED' | 'SKIPPED' | 'VERIFIED' | string; label: string };
  count: { status: string; label: string; difference: string | null };
  remittance: { total: number; pending: number; disputed: number; label: string };
  missingDocs: number; needsAction: boolean;
}
interface ListView { items: Row[]; branches: { id: string; name: string }[]; canDecide: boolean }
interface MissingDoc { key: string; label: string; reason: string; followUp: 'OPEN' | 'DONE'; closedNote?: string }
interface Detail {
  id: string; branch: string; date: string;
  report: { status: Row['report']['status']; label: string; version: number; submittedBy: string; submittedAt: string; note: string | null; correctionReason: string | null };
  sales: { status: string; label: string; note: string | null; verify: null | { status: string; difference?: string } };
  totals: { cash: string | null; pos: string; other: string; total: string; onlineInPos: boolean };
  tracked: { returns: string | null; comps: string | null; discounts: string | null };
  terminals: { terminalId: string; name: string; bank: string | null; last4: string | null; closeRef: string | null; amount: string | null; noActivity: boolean; posAccount: string; document: boolean }[];
  other: { channel: string; label: string; amount: string; includedInPos?: boolean }[];
  documents: { id: string; docType: string | null; fileName: string; createdAt: string; suggestion: null | { net?: string | null } }[];
  missingDocs: MissingDoc[];
  count: { counted: string | null; countedAt: string | null; by: string; status: string; label: string; difference: string | null; preview: null | { expectedAtCount: string; difference: string } };
  expenses: { id: string; amount: string; description: string | null; paidFrom: string; status: string; createdAt: string; afterCount: boolean; by: string }[];
  remittances: { id: string; declared: string; received: string | null; status: string; statusLabel: string; createdAt: string; afterCount: boolean; by: string }[];
  sources: { reported: string; recordedElsewhere: string | null; compare: { status: 'MATCH' | 'DIFFERENT' | 'NO_SOURCE'; difference?: string } };
  revisions: { version: number; reason: string; by: string; at: string }[];
  activities: { id: string; name: string }[];
  canDecide: boolean;
}

const REPORT_TONE: Record<Row['report']['status'], Tone> = { SUBMITTED: 'warning', CORRECTION: 'info', DONE: 'good' };
const salesTone = (s: string): Tone => (s === 'PENDING' ? 'warning' : s === 'POSTED' || s === 'VERIFIED' ? 'good' : 'neutral');
const countTone = (s: string): Tone => (s === 'PENDING' ? 'warning' : s === 'WAITING' ? 'neutral' : s === 'NONE' || s === 'APPROVED' ? 'good' : 'neutral');
const DOC_LABEL: Record<string, string> = { Z_RAPORU: 'Z raporu', POS_SLIP: 'POS raporu / slip', FIS: 'Fiş', FATURA: 'Fatura', DEKONT: 'Dekont' };

/**
 * Paket 08 — şube gün sonu bildirimleri: gün başına tek satır (nakit, toplam POS, sayım farkı, durumlar) ve ayrıntı.
 * Satış kararı, nakit teslim teyidi ve kasa farkı kararı ayrı izlenir; sayım farkı burada yalnız gösterilir.
 */
export function DayEndReports({ onMessage }: { onMessage: (m: Msg) => void }) {
  const [filter, setFilter] = useState<'bekleyen' | 'tum'>('bekleyen');
  const [branchId, setBranch] = useState('');
  const { data, error, loading, reload } = useApi<ListView>(`/sube-gun-sonlari/raporlar?durum=${filter}${branchId ? `&branchId=${branchId}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const done = async (m: Msg) => { setOpen(null); onMessage(m); await reload(); };
  return (
    <Card
      title="Şube gün sonu bildirimleri"
      subtitle={data ? (filter === 'bekleyen' ? (data.items.length ? `${data.items.length} gün sonunda işlem bekleyen adım var` : 'İşlem bekleyen gün sonu yok') : 'Son 31 gün') : undefined}
      actions={<Segmented label="Gün sonu filtresi" value={filter} onChange={setFilter} options={[{ value: 'bekleyen', label: 'Bekleyenler' }, { value: 'tum', label: 'Son 31 gün' }]} />}
    >
      {data && data.branches.length > 1 ? (
        <div className="dj-form" style={{ marginBottom: 'var(--dj-space-3)' }}>
          <Field label="Şube" optional>{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={data.branches} placeholder="Tüm şubeler" /></select>}</Field>
        </div>
      ) : null}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        !data.items.length ? (
          <EmptyState title={filter === 'bekleyen' ? 'İşlem bekleyen gün sonu yok' : 'Son 31 günde gün sonu bildirimi yok'} reason="Şube personeli telefonundan “Gün sonu gir” ile bildirdikçe burada görünür." />
        ) : (
          <div className="dj-table-wrap">
            <table className="dj-table dj-table-stack">
              <caption className="sr-only">Şube gün sonu bildirimleri</caption>
              <thead>
                <tr><th scope="col">Şube ve gün</th><th scope="col" className="num">Nakit</th><th scope="col" className="num">Toplam POS</th><th scope="col" className="num">Sayım farkı</th><th scope="col">Durum</th><th scope="col"><span className="sr-only">Eylem</span></th></tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id}>
                    <td><div className="dj-stack-cell"><strong>{r.branch}</strong><span className="muted dj-small">{date(r.date)}{r.report.version > 1 ? ` · ${r.report.version}. sürüm` : ''}</span></div></td>
                    <td className="num" data-label="Nakit"><Money value={r.cash} /></td>
                    <td className="num" data-label="Toplam POS"><Money value={r.pos} /></td>
                    <td className="num" data-label="Sayım farkı">{r.count.difference !== null ? <Money value={r.count.difference} sign /> : <span className="muted dj-small">{r.count.label}</span>}</td>
                    <td data-label="Durum">
                      <div className="dj-badges">
                        <StatusBadge tone={REPORT_TONE[r.report.status]}>{r.report.label}</StatusBadge>
                        <StatusBadge tone={salesTone(r.sales.status)}>Satış: {r.sales.label}</StatusBadge>
                        {r.count.difference !== null ? <StatusBadge tone={countTone(r.count.status)}>Sayım: {r.count.label}</StatusBadge> : null}
                        {r.remittance.total ? <StatusBadge tone={r.remittance.pending ? 'warning' : r.remittance.disputed ? 'critical' : 'good'}>{r.remittance.label}</StatusBadge> : null}
                        {r.missingDocs ? <StatusBadge tone="warning">{r.missingDocs} eksik belge</StatusBadge> : null}
                      </div>
                    </td>
                    <td><Button size="sm" variant={r.needsAction && data.canDecide ? 'primary' : undefined} onClick={() => setOpen(r.id)}>{r.needsAction && data.canDecide ? 'İncele' : 'Ayrıntı'}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
      <Dialog open={!!open} onClose={() => setOpen(null)} title="Gün sonu ayrıntısı">
        {open ? <DayEndDetail id={open} onDone={done} /> : null}
      </Dialog>
    </Card>
  );
}

function DayEndDetail({ id, onDone }: { id: string; onDone: (m: Msg) => Promise<void> }) {
  const { data: d, error, loading, reload } = useApi<Detail>(`/sube-gun-sonlari/rapor/${id}`);
  const [mode, setMode] = useState<null | 'decide' | 'correct'>(null);
  if (loading && !d) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!d) return null;
  const pending = d.sales.status === 'PENDING';
  const openMissing = d.missingDocs.filter((m) => m.followUp === 'OPEN');
  return (
    <div className="stack">
      <p style={{ margin: 0 }}><strong>{d.branch}</strong> · {date(d.date)} · Gönderen {d.report.submittedBy} ({dateTime(d.report.submittedAt)}) · <StatusBadge tone={REPORT_TONE[d.report.status]}>{d.report.label}</StatusBadge></p>
      {d.report.correctionReason && d.report.status === 'CORRECTION' ? <Alert tone="info" title="Şubeden düzeltme istendi">{d.report.correctionReason}</Alert> : null}

      <section aria-label="Satışlar">
        <h3 className="dj-subhead">Satışlar</h3>
        <dl className="dj-summary">
          <div className="dj-summary-row"><dt>Nakit satış</dt><dd><Money value={d.totals.cash} /></dd></div>
          {d.terminals.map((t, i) => (
            <div className="dj-summary-row" key={`${t.terminalId}-${t.closeRef ?? i}`}>
              <dt>{t.name}{t.last4 ? ` …${t.last4}` : ''}{t.closeRef ? ` · ${t.closeRef}` : ''}<span className="muted dj-small"> → {t.posAccount}{t.document ? '' : ' · rapor eklenmedi'}</span></dt>
              <dd>{t.noActivity ? 'İşlem yok' : <Money value={t.amount} />}</dd>
            </div>
          ))}
          {d.other.map((o) => <div className="dj-summary-row" key={o.channel}><dt>{o.label}{o.includedInPos ? ' (POS içinde, eklenmedi)' : ''}</dt><dd><Money value={o.amount} /></dd></div>)}
          <div className="dj-summary-row dj-summary-total"><dt>Toplam satış</dt><dd><Money value={d.totals.total} /></dd></div>
        </dl>
        {d.tracked.returns || d.tracked.comps || d.tracked.discounts ? <p className="muted dj-small">Yalnız bilgi (satıştan ayrıca düşülmez): {[d.tracked.returns ? <>İade <Money key="r" value={d.tracked.returns} /></> : null, d.tracked.comps ? <>İkram <Money key="c" value={d.tracked.comps} /></> : null, d.tracked.discounts ? <>İndirim <Money key="d" value={d.tracked.discounts} /></> : null].filter(Boolean).map((x, i) => <span key={i}>{i ? ' · ' : ''}{x}</span>)}</p> : null}
        <p className="dj-small" style={{ marginTop: 'var(--dj-space-2)' }}>
          Kaynak karşılaştırması: {d.sources.compare.status === 'NO_SOURCE' ? 'Bu gün için başka kaynaktan (Genresman, merkez girişi) satış yok.' : <>Defterde başka kaynaktan <Money value={d.sources.recordedElsewhere} /> satış var{d.sources.compare.status === 'MATCH' ? ' — bildirimle aynı.' : <> — fark <Money value={d.sources.compare.difference ?? null} sign />.</>}</>}
        </p>
        <p className="dj-small">Satış durumu: <StatusBadge tone={salesTone(d.sales.status)}>{d.sales.label}</StatusBadge>{d.sales.note ? ` · ${d.sales.note}` : ''}</p>
      </section>

      <section aria-label="Kasa sayımı">
        <h3 className="dj-subhead">Kasa sayımı</h3>
        <p className="dj-small">Sayılan <strong><Money value={d.count.counted} /></strong>{d.count.countedAt ? ` · ${dateTime(d.count.countedAt)}` : ''} · {d.count.by}</p>
        {d.count.difference !== null ? <p className="dj-small">Fark <Money value={d.count.difference} sign /> · <StatusBadge tone={countTone(d.count.status)}>{d.count.label}</StatusBadge>{d.count.status === 'PENDING' ? <> · <Link href="/mutabakat">Kontrol ve mutabakat</Link> sayfasında karar verin</> : null}</p> : null}
        {d.count.preview ? <p className="dj-small muted">Satış yazılırsa sayım anındaki beklenen kasa <Money value={d.count.preview.expectedAtCount} />, tahmini fark <Money value={d.count.preview.difference} sign /> (kayıt değildir).</p> : null}
      </section>

      {d.remittances.length || d.expenses.length ? (
        <section aria-label="Nakit teslimleri ve masraflar">
          <h3 className="dj-subhead">Nakit teslimleri ve masraflar</h3>
          <ul className="dj-plain-list">
            {d.remittances.map((x) => <li key={x.id}>Merkeze nakit <Money value={x.declared} /> · {x.statusLabel}{x.received && x.received !== x.declared ? <> (alınan <Money value={x.received} />)</> : null} · {x.afterCount ? 'sayımdan sonra' : 'sayımdan önce'} · {x.by}</li>)}
            {d.expenses.map((x) => <li key={x.id}>Masraf <Money value={x.amount} /> · {x.description ?? '—'} · {x.status === 'PENDING' ? 'onay bekliyor' : 'onaylandı'} · {x.afterCount ? 'sayımdan sonra' : 'sayımdan önce'}</li>)}
          </ul>
        </section>
      ) : null}

      <section aria-label="Belgeler">
        <h3 className="dj-subhead">Belgeler</h3>
        {d.documents.length ? <ul className="dj-plain-list">{d.documents.map((x) => <li key={x.id}>{DOC_LABEL[x.docType ?? ''] ?? 'Belge'} · {x.fileName}{x.suggestion?.net ? <> · okunan net <Money value={x.suggestion.net} /> (öneri)</> : null}</li>)}</ul> : <p className="dj-small muted">Belge eklenmedi.</p>}
        {d.missingDocs.length ? (
          <ul className="dj-plain-list">
            {d.missingDocs.map((m) => <MissingRow key={m.key} id={id} m={m} canDecide={d.canDecide} onClosed={reload} />)}
          </ul>
        ) : null}
      </section>

      {d.revisions.length ? (
        <details className="dj-branch-more">
          <summary>Düzeltme geçmişi ({d.revisions.length})</summary>
          <ul className="dj-plain-list">{d.revisions.map((x) => <li key={x.version}>{x.version}. sürüm · {x.by} · {dateTime(x.at)} · Gerekçe: {x.reason}</li>)}</ul>
        </details>
      ) : null}

      {d.canDecide && pending && d.report.status === 'SUBMITTED' ? (
        mode === 'decide' ? <DecideForm d={d} onDone={onDone} onCancel={() => setMode(null)} /> : mode === 'correct' ? <CorrectionForm id={id} onDone={onDone} onCancel={() => setMode(null)} /> : (
          <div className="dj-form-actions">
            <Button variant="primary" onClick={() => setMode('decide')}>Satış kararı ver</Button>
            <Button onClick={() => setMode('correct')}>Şubeden düzeltme iste</Button>
          </div>
        )
      ) : !d.canDecide && pending ? <Alert tone="info" title="Onay izniniz yok">Satış kararı “Onay” izni gerektirir.</Alert> : null}
      {openMissing.length && !pending ? <p className="dj-small muted">Açık eksik belge kaldığı için bu gün “bekleyen” listede kalır.</p> : null}
    </div>
  );
}

function MissingRow({ id, m, canDecide, onClosed }: { id: string; m: MissingDoc; canDecide: boolean; onClosed: () => Promise<void> | void }) {
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState(false);
  const save = useSubmit(async () => {
    await api(`/sube-gun-sonlari/rapor/${id}/eksik-belge`, { method: 'POST', json: { key: m.key, note: note.trim() } });
    setEditing(false);
    await onClosed();
  });
  return (
    <li>
      <StatusBadge tone={m.followUp === 'OPEN' ? 'warning' : 'good'}>{m.followUp === 'OPEN' ? 'Eksik' : 'Kapatıldı'}</StatusBadge> {m.label} · Şubenin gerekçesi: {m.reason}{m.closedNote ? ` · Kapanış: ${m.closedNote}` : ''}
      {m.followUp === 'OPEN' && canDecide ? (
        editing ? (
          <form className="dj-form dj-form-one" style={{ marginTop: 'var(--dj-space-2)' }} onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
            <Field label="Kapatma gerekçesi" hint="Belge nasıl tamamlandı veya neden gerekmiyor?">{(fid) => <input id={fid} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} required minLength={3} />}</Field>
            {save.error ? <Alert tone="critical" title="Kapatılamadı">{save.error.message}</Alert> : null}
            <div className="dj-form-actions"><Button size="sm" variant="primary" type="submit" busy={save.busy} disabled={note.trim().length < 3}>Eksiği kapat</Button><Button size="sm" onClick={() => setEditing(false)}>Vazgeç</Button></div>
          </form>
        ) : <> · <button type="button" className="dj-linklike" onClick={() => setEditing(true)}>Gerekçeyle kapat</button></>
      ) : null}
    </li>
  );
}

function DecideForm({ d, onDone, onCancel }: { d: Detail; onDone: (m: Msg) => Promise<void>; onCancel: () => void }) {
  const hasOther = d.sources.compare.status !== 'NO_SOURCE';
  const [action, setAction] = useState<'post' | 'verify' | 'skip'>(hasOther ? 'verify' : 'post');
  const [activityId, setActivity] = useState('');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => {
    const r = await api<{ salesStatus: string; verify: null | { status: string; difference?: string }; count: null | { difference: string }; countWaiting: boolean }>(`/sube-gun-sonlari/rapor/${d.id}/karar`, { method: 'POST', json: { action, ...(action === 'post' && activityId ? { activityId } : {}), ...(note.trim() ? { note: note.trim() } : {}) } });
    const countText = r.count ? (Number(r.count.difference) === 0 ? 'Kasa sayımı kaydedildi, fark yok.' : `Kasa sayımı kaydedildi, fark ${Number(r.count.difference).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺; Kontrol ve mutabakat sayfasında onaylanana kadar deftere yazılmaz.`) : r.countWaiting ? 'Kasa sayımı, sayımdan önceki nakit teslimi ve masraflar sonuçlanınca kaydedilecek.' : undefined;
    const title = action === 'post' ? 'Satışlar deftere yazıldı' : action === 'verify' ? (r.verify?.status === 'MATCH' ? 'Satış başka kaynakla aynı, ikinci kez yazılmadı' : 'Satış farkı incelemeye düştü') : 'Satış yazılmadan kapatıldı';
    await onDone({ tone: action === 'verify' && r.verify?.status !== 'MATCH' ? 'warning' : 'good', title, text: countText });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <fieldset className="dj-fieldset">
        <legend>Satış kararı</legend>
        <label className="dj-check-inline"><input type="radio" name="dact" checked={action === 'post'} disabled={hasOther} onChange={() => setAction('post')} /> Satışları deftere yaz (nakit kasaya, her cihaz kendi bekleyen POS hesabına)</label>
        <label className="dj-check-inline"><input type="radio" name="dact" checked={action === 'verify'} onChange={() => setAction('verify')} /> Başka kaynaktan girildi, yalnız karşılaştır</label>
        <label className="dj-check-inline"><input type="radio" name="dact" checked={action === 'skip'} onChange={() => setAction('skip')} /> Yazmadan kapat (gerekçeyle)</label>
      </fieldset>
      {hasOther ? <p className="dj-small muted">Bu gün için defterde başka kaynaktan satış olduğundan yeniden yazılamaz; aynı satış iki kez gelir olmaz.</p> : null}
      {action === 'post' ? <Field label="Faaliyet" optional hint="Seçilmezse faaliyete atanmamış gelir olur">{(fid) => <select id={fid} value={activityId} onChange={(e) => setActivity(e.target.value)}><SelectOptions items={d.activities} placeholder="Faaliyet seçin" /></select>}</Field> : null}
      <Field label={action === 'skip' ? 'Gerekçe' : 'Not'} optional={action !== 'skip'}>{(fid) => <input id={fid} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={action === 'skip'} />}</Field>
      {save.error ? <Alert tone="critical" title="Karar kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={action === 'skip' && note.trim().length < 3}>{action === 'post' ? 'Satışları yaz' : action === 'verify' ? 'Karşılaştır ve kapat' : 'Yazmadan kapat'}</Button><Button onClick={onCancel} disabled={save.busy}>Vazgeç</Button></div>
    </form>
  );
}

function CorrectionForm({ id, onDone, onCancel }: { id: string; onDone: (m: Msg) => Promise<void>; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  const save = useSubmit(async () => {
    await api(`/sube-gun-sonlari/rapor/${id}/duzeltme`, { method: 'POST', json: { reason: reason.trim() } });
    await onDone({ tone: 'info', title: 'Şubeden düzeltme istendi', text: 'Şube personeli “Gönderilerim” altında gerekçeyi görür; önceki sürüm saklanır.' });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Düzeltme gerekçesi" hint="Şube personeli bu metni görür">{(fid) => <textarea id={fid} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required minLength={5} />}</Field>
      {save.error ? <Alert tone="critical" title="Gönderilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={reason.trim().length < 5}>Düzeltme iste</Button><Button onClick={onCancel} disabled={save.busy}>Vazgeç</Button></div>
    </form>
  );
}
