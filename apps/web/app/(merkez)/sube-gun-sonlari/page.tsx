'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { DayEndReports } from './reports';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge, type Tone } from '@/components/ui';

interface Day {
  id: string; businessId: string; branchId: string; branch: string; date: string; closedBy: string; closedAt: string | null;
  zReportTotal: string | null; cardTotal: string; cashSales: string | null; counted: string | null;
  preview: null | { expectedAfter: string; difference: string }; existingSales: string | null; posAccount: { id: string; name: string } | null;
  suggestedActivityId: string | null; countPending: boolean; waitingRemittances: number; status: 'PENDING' | 'POSTED' | 'SKIPPED'; statusLabel: string;
  decidedBy: string | null; decidedAt: string | null; note: string | null;
}
interface Remit {
  id: string; businessId: string; branchId: string; branch: string; date: string; createdAt: string; createdBy: string; carrier: string | null; note: string | null;
  declared: string; from: string; status: 'PENDING' | 'RECEIVED' | 'DISPUTED' | 'CANCELLED'; statusLabel: string; to: string | null; received: string | null; difference: string | null; decidedBy: string | null;
}
interface View { items: Day[]; activities: { id: string; name: string }[]; remittances: Remit[]; accounts: { id: string; name: string; kind: string; businessId: string; branchId: string | null }[]; canDecide: boolean }
const DAY_TONE: Record<Day['status'], Tone> = { PENDING: 'warning', POSTED: 'good', SKIPPED: 'neutral' };
const REM_TONE: Record<Remit['status'], Tone> = { PENDING: 'warning', RECEIVED: 'good', DISPUTED: 'critical', CANCELLED: 'neutral' };

/** Merkez: şubelerin gün sonu satış bildirimleri ve merkeze gönderilen nakit */
export default function BranchDayEndPage() {
  const [status, setStatus] = useState<'PENDING' | 'DONE'>('PENDING');
  const { data, error, loading, reload } = useApi<View>(`/sube-gun-sonlari?durum=${status}`);
  const [deciding, setDeciding] = useState<Day | null>(null);
  const [receiving, setReceiving] = useState<Remit | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const done = async (m: { tone: Tone; title: string; text?: string }) => { setDeciding(null); setReceiving(null); setMsg(m); await reload(); };
  const pendingRemit = data?.remittances.filter((r) => r.status === 'PENDING') ?? [];
  const doneRemit = data?.remittances.filter((r) => r.status !== 'PENDING') ?? [];

  return (
    <>
      <PageHeader title="Gün sonu ve nakit teslimleri" description="Şubelerin telefondan bildirdiği gün sonları (nakit ve cihaz bazında POS), merkeze gönderilen nakit. Satış onaylanana kadar deftere yazılmaz." />
      <ProcedureNote>
        <ul>
          <li>Şube gün sonunda nakit satışı ve her POS cihazının tutarını ayrı girer, Z ve POS raporlarını ekler, kasayı beklenen tutarı görmeden sayar. Satışı yazdığınızda nakit şube kasasına, her cihazın tutarı kendi bekleyen POS hesabına bir kez yazılır; satış Genresman veya merkezden zaten girildiyse yalnız karşılaştırılır.</li>
          <li>Kasa sayım farkı sayım anına göre hesaplanır: sayımdan sonra yapılan nakit teslimi veya masraf sahte fark üretmez. Fark Kontrol ve mutabakat sayfasında onaylanana kadar deftere yazılmaz.</li>
          <li><strong>Eski usul (Z toplamı ile):</strong> Şube Z raporu toplamını ve kartlı satışı girer. Nakit satış = Z raporu − kartlı satış. Onayınızla nakit satış şube kasasına, kartlı satış bekleyen POS hesabına gelir olarak bir kez yazılır.</li>
          <li><strong>Tahmini sayım farkı</strong> = kasa sayımı − (defterdeki kasa + nakit satış − merkeze gönderilen nakit). Karar vermenize yardım eder; kayıt değildir.</li>
          <li>Şubenin kasa sayımı satışlar yazıldıktan ve o güne ait nakit teslim alındıktan sonra kaydedilir. Böylece günün satışı sahte sayım farkı olarak görünmez.</li>
          <li>Satışlar Genresman aktarımı veya elle zaten girildiyse <strong>Satışı yazmadan sayımı kaydet</strong> seçin; satış ikinci kez gelir olmaz.</li>
          <li>Merkeze gönderilen nakdi sayıp aldığınız hesaba kaydedin. Bu, aynı işletme içinde transferdir (gelir veya gider değildir). Fark varsa incelemeye düşer.</li>
        </ul>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {!data.canDecide && (data.items.length || pendingRemit.length) ? <Alert tone="info" title="Onay izniniz yok">Listeyi görebilirsiniz; onay “Onay” izni gerektirir.</Alert> : null}
          <DayEndReports onMessage={setMsg} />
          <Card title="Merkeze gönderilen nakit" subtitle={pendingRemit.length ? `${pendingRemit.length} gönderim teslim alınmayı bekliyor` : 'Teslim alınmayı bekleyen nakit yok'}>
            {!pendingRemit.length && !doneRemit.length ? <EmptyState title="Nakit gönderimi yok" reason="Şube personeli “Nakit teslim et” ile bildirdikçe burada görünür." /> : (
              <ul className="dj-interco-list">
                {[...pendingRemit, ...doneRemit].map((r) => (
                  <li key={r.id}>
                    <div className="dj-interco-head">
                      <span><strong>{r.branch}</strong> · {date(r.date)}</span>
                      <span className="row" style={{ gap: 6 }}><strong><Money value={r.declared} /></strong><StatusBadge tone={REM_TONE[r.status]}>{r.statusLabel}</StatusBadge></span>
                    </div>
                    <p className="dj-dayend-note">Gönderen: {r.createdBy} ({dateTime(r.createdAt)}){r.carrier ? ` · Getiren: ${r.carrier}` : ''}{r.note ? ` · Not: ${r.note}` : ''}</p>
                    {r.status === 'RECEIVED' || r.status === 'DISPUTED' ? <p className="dj-dayend-note">Alınan: <Money value={r.received} /> → {r.to}{r.difference && Number(r.difference) !== 0 ? <> · Fark <Money value={r.difference} sign /></> : null}{r.decidedBy ? ` · ${r.decidedBy}` : ''}</p> : null}
                    {r.status === 'PENDING' && data.canDecide ? <div><Button size="sm" variant="primary" onClick={() => setReceiving(r)}>Sayıp teslim al</Button></div> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={status === 'PENDING' ? 'Eski usul gün sonları (Z toplamıyla): onay bekleyen' : 'Eski usul gün sonları: sonuçlanan'} actions={<Segmented label="Gün sonu durumu" value={status} onChange={setStatus} options={[{ value: 'PENDING', label: 'Onay bekleyen' }, { value: 'DONE', label: 'Son 14 gün' }]} />}>
            {!data.items.length ? <EmptyState title={status === 'PENDING' ? 'Eski usulle bekleyen gün sonu yok' : 'Son 14 günde eski usulle sonuçlanan gün sonu yok'} reason="Yeni gün sonları yukarıdaki listede görünür. Bu liste önceki sürümle (yalnız Z toplamı) kapatılan vardiyalar içindir." /> : (
              <ul className="dj-interco-list">
                {data.items.map((d) => (
                  <li key={d.id}>
                    <div className="dj-interco-head">
                      <span><strong>{d.branch}</strong> · {date(d.date)}</span>
                      <StatusBadge tone={DAY_TONE[d.status]}>{d.statusLabel}</StatusBadge>
                    </div>
                    <dl className="dj-dayend-figs" style={{ maxWidth: 420 }}>
                      <div><dt>Z raporu</dt><dd><Money value={d.zReportTotal} /></dd></div>
                      <div><dt>Kartlı satış</dt><dd><Money value={d.cardTotal} /></dd></div>
                      <div><dt>Nakit satış</dt><dd><Money value={d.cashSales} /></dd></div>
                      {d.counted ? <div><dt>Kasa sayımı</dt><dd><Money value={d.counted} /></dd></div> : null}
                      {d.preview ? <div><dt>Tahmini sayım farkı</dt><dd><Money value={d.preview.difference} sign /></dd></div> : null}
                    </dl>
                    <p className="dj-dayend-note">Gün sonunu yapan: {d.closedBy}{d.closedAt ? ` (${dateTime(d.closedAt)})` : ''}{d.decidedBy ? ` · Karar: ${d.decidedBy}` : ''}{d.note ? ` · ${d.note}` : ''}</p>
                    {d.status === 'PENDING' && d.existingSales ? <Alert tone="warning" title={`Bu gün için defterde zaten satış var`}>Şube ve gün için <Money value={d.existingSales} /> satış kayıtlı. Aynı satışsa yazmadan sayımı kaydedin.</Alert> : null}
                    {d.status === 'PENDING' && Number(d.cardTotal) > 0 && !d.posAccount ? <Alert tone="warning" title="Şubenin bekleyen POS hesabı yok">Kartlı satışı yazmak için <Link href="/hesaplar">Banka ve kasa</Link> sayfasından şubeye POS hesabı açın.</Alert> : null}
                    {d.countPending && d.status !== 'PENDING' && d.waitingRemittances ? <p className="dj-dayend-note"><StatusBadge tone="info">Kasa sayımı nakit teslimini bekliyor</StatusBadge></p> : null}
                    {d.status === 'PENDING' && data.canDecide ? <div><Button size="sm" variant="primary" onClick={() => setDeciding(d)}>Gün sonunu incele</Button></div> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
      <Dialog open={!!deciding} onClose={() => setDeciding(null)} title="Gün sonu satışı">
        {deciding && data ? <DayForm d={deciding} activities={data.activities} onDone={done} /> : null}
      </Dialog>
      <Dialog open={!!receiving} onClose={() => setReceiving(null)} title="Nakdi teslim al">
        {receiving && data ? <ReceiveForm r={receiving} accounts={data.accounts.filter((a) => a.businessId === receiving.businessId)} onDone={done} /> : null}
      </Dialog>
    </>
  );
}

function DayForm({ d, activities, onDone }: { d: Day; activities: { id: string; name: string }[]; onDone: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const [action, setAction] = useState<'post' | 'skip'>(d.existingSales ? 'skip' : 'post');
  const [z, setZ] = useState(d.zReportTotal ? Number(d.zReportTotal).toLocaleString('tr-TR', { minimumFractionDigits: 2 }) : '');
  const [card, setCard] = useState(Number(d.cardTotal).toLocaleString('tr-TR', { minimumFractionDigits: 2 }));
  const [activityId, setActivity] = useState(d.suggestedActivityId ?? '');
  const [allowExisting, setAllow] = useState(false);
  const [note, setNote] = useState('');
  const zN = Number(normalizeAmount(z) || 0);
  const cN = Number(normalizeAmount(card) || 0);
  const save = useSubmit(async () => {
    const zv = normalizeAmount(z);
    const cv = normalizeAmount(card);
    const r = await api<{ count: { difference: string } | null; countWaiting: boolean }>(`/sube-gun-sonlari/${d.id}/karar`, {
      method: 'POST',
      json: { action, ...(action === 'post' ? { activityId: activityId || null, ...(zv !== d.zReportTotal ? { zReportTotal: zv } : {}), ...(cv !== d.cardTotal ? { cardTotal: cv } : {}), ...(d.existingSales ? { allowExisting } : {}) } : {}), ...(note.trim() ? { note: note.trim() } : {}) },
    });
    const countText = r.count ? (Number(r.count.difference) === 0 ? 'Kasa sayımı kaydedildi, fark yok.' : `Kasa sayımı kaydedildi, fark ${Number(r.count.difference).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺. Fark Kontrol ve mutabakat sayfasında onaylanana kadar deftere yazılmaz.`) : r.countWaiting ? 'Kasa sayımı, merkeze gönderilen nakit teslim alınınca kaydedilecek.' : undefined;
    await onDone({ tone: 'good', title: action === 'post' ? 'Satışlar deftere yazıldı' : 'Sayım kaydedildi, satış yazılmadı', text: countText });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p style={{ margin: 0 }}><strong>{d.branch}</strong> · {date(d.date)} · {d.closedBy}</p>
      <fieldset className="dj-fieldset">
        <legend>Ne yapılsın?</legend>
        <label className="dj-check-inline"><input type="radio" name="act" checked={action === 'post'} onChange={() => setAction('post')} /> Satışları deftere yaz</label>
        <label className="dj-check-inline"><input type="radio" name="act" checked={action === 'skip'} onChange={() => setAction('skip')} /> Satışı yazmadan sayımı kaydet (satış başka kaynaktan girildi)</label>
      </fieldset>
      {action === 'post' ? (
        <>
          <Field label="Z raporu toplamı" hint="Belgeyle karşılaştırın; gerekirse düzeltin">{(id) => <MoneyInput id={id} value={z} onChange={setZ} required />}</Field>
          <Field label="Kartlı satış" hint={d.posAccount ? `Bekleyen POS hesabına yazılır: ${d.posAccount.name}` : 'Kartlı satış varsa şubenin POS hesabı gerekir'}>{(id) => <MoneyInput id={id} value={card} onChange={setCard} required />}</Field>
          <p className="muted" style={{ margin: 0 }}>Nakit satış: <strong><Money value={Math.max(0, zN - cN)} /></strong>{cN > zN ? ' · Kartlı satış Z raporundan büyük olamaz' : ''}</p>
          <Field label="Faaliyet" optional hint={d.suggestedActivityId ? 'Öneri: bu şubenin son 90 günde en çok gelir yazılan faaliyeti' : 'Seçilmezse faaliyete atanmamış gelir olur'}>{(id) => <select id={id} value={activityId} onChange={(e) => setActivity(e.target.value)}><SelectOptions items={activities} placeholder="Faaliyet seçin" /></select>}</Field>
          {d.existingSales ? <label className="dj-check-inline"><input type="checkbox" checked={allowExisting} onChange={(e) => setAllow(e.target.checked)} /> Defterdeki <Money value={d.existingSales} /> satıştan ayrı bir satış olduğunu kontrol ettim</label> : null}
        </>
      ) : null}
      <Field label={action === 'skip' ? 'Satış nereden girildi?' : 'Not'} optional={action === 'post'}>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} required={action === 'skip'} />}</Field>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={action === 'post' ? !z.trim() || cN > zN || (!!d.existingSales && !allowExisting) : note.trim().length < 5}>{action === 'post' ? 'Satışları yaz' : 'Sayımı kaydet'}</Button></div>
    </form>
  );
}

function ReceiveForm({ r, accounts, onDone }: { r: Remit; accounts: View['accounts']; onDone: (m: { tone: Tone; title: string; text?: string }) => Promise<void> }) {
  const options = accounts.filter((a) => a.branchId !== r.branchId);
  const center = options.filter((a) => a.kind === 'CASH' && !a.branchId);
  const [to, setTo] = useState(center.length === 1 ? center[0].id : '');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => {
    const x = await api<{ difference: string }>(`/sube-nakit-teslimleri/${r.id}/teslim-al`, { method: 'POST', json: { toAccountId: to, counted: normalizeAmount(counted), ...(note.trim() ? { note: note.trim() } : {}) } });
    await onDone(Number(x.difference) === 0 ? { tone: 'good', title: 'Nakit teslim alındı', text: 'Bildirilen tutarla aynı.' } : { tone: 'warning', title: 'Nakit teslim alındı, tutar farklı', text: `Fark ${Number(x.difference).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺ incelemeye düştü.` });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p style={{ margin: 0 }}><strong>{r.branch}</strong> · {date(r.date)} · Gönderen {r.createdBy}</p>
      <Field label="Teslim alan hesap" hint="Aynı işletmenin kasası veya bankası">{(id) => <select id={id} value={to} onChange={(e) => setTo(e.target.value)} required><SelectOptions items={options.map((a) => ({ id: a.id, name: `${a.name} (${a.kind === 'CASH' ? 'kasa' : 'banka'})` }))} placeholder="Hesap seçin" /></select>}</Field>
      <Field label="Saydığınız tutar" hint="Şubenin bildirdiği tutar karşılaştırma için kayıtlıdır; kendi saydığınızı girin">{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} required />}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />}</Field>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!to || !counted.trim()}>Teslim al</Button></div>
    </form>
  );
}
