'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge, type Tone } from '@/components/ui';

type Msg = { tone: Tone; title: string; text?: string };
interface Pay { code: string; name: string; amount: string; mapping: 'ACCOUNT' | 'REVIEW' | null }
interface Row {
  id: string; date: string; externalBranch: string; externalBranchName: string; branchId: string | null; branch: string | null; mapped: boolean;
  revision: number; status: 'PENDING' | 'POSTED' | 'SKIPPED'; statusLabel: string; gross: string; net: string; vat: string;
  vatLines: { rate: string; gross: string; net: string; vat: string }[]; payments: Pay[];
  sales: { adet: number; brut: string }; voids: { adet: number; brut: string }; refunds: { adet: number; brut: string };
  nonSales: { adet: number; menuDegeri: string }; count: { vardiya: number; fark: string; tipler: { kod: string; fark: string }[] };
  tillClosed: boolean; recordedElsewhere: string | null;
  decision: null | { action: string; label: string; by: string; at: string | null; note: string | null; verify: null | { status: string; difference?: string } };
  correctionPending: null | { revision: number; gross: string }; receivedAt: string;
}
interface ListView { items: Row[]; activities: { id: string; name: string }[]; canDecide: boolean }
interface Settings {
  source: string; key: null | { prefix: string; createdAt: string; lastUsedAt: string | null };
  branchCodes: { externalCode: string; name: string; branchId: string | null }[];
  paymentCodes: { externalCode: string; name: string; maps: { branchId: string | null; mode: 'ACCOUNT' | 'REVIEW'; moneyAccountId: string | null }[] }[];
  branches: { id: string; name: string; code: string }[];
  accounts: { id: string; name: string; kind: 'CASH' | 'BANK' | 'POS_PENDING'; businessId: string; branchId: string | null }[];
  canEdit: boolean;
}
const TONE: Record<Row['status'], Tone> = { PENDING: 'warning', POSTED: 'good', SKIPPED: 'neutral' };
const KIND_LABEL: Record<string, string> = { CASH: 'kasa', BANK: 'banka', POS_PENDING: 'bekleyen POS' };

/** A7b — Holy Cup Master'dan gelen şube gün cirosu: merkez onayı ve bağlantı ayarları */
export default function HolyCupMasterPage() {
  const [tab, setTab] = useState<'ciro' | 'ayar'>('ciro');
  const [msg, setMsg] = useState<Msg | null>(null);
  return (
    <>
      <PageHeader title="Holy Cup gün cirosu" description="Holy Cup Master, kasada kapanan ve Master'da aktarımı kesinleşen günün cirosunu gönderir. Onaylanana kadar deftere yazılmaz." />
      <ProcedureNote>
        <ul>
          <li>Ciro = satış − iptal − iade. İkram, personel tüketimi ve hatalı hazırlama ciroya girmez; yalnız bilgi olarak gösterilir.</li>
          <li>Satışı yazdığınızda her ödeme tipi eşlendiği hesaba bir kez yazılır: kasa veya banka hesabına nakit satış, bekleyen POS hesabına kart satışı. “Yalnız inceleme” seçilen tipler (ör. yemek kartı) incelemeye düşer.</li>
          <li>Aynı şube ve gün için defterde başka kaynaktan satış varsa ikinci kez yazılmaz; yalnız karşılaştırılır.</li>
          <li>Karar verilmiş güne Master’dan düzeltme gelirse defter kendiliğinden değişmez; kayıt incelemeye düşer, düzeltmeyi elle yapıp “Düzeltmeyi gördüm” ile kapatırsınız.</li>
          <li>Kasa sayım farkı Master’daki kör sayımdan gelir ve burada yalnız gösterilir.</li>
        </ul>
      </ProcedureNote>
      {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
      <div style={{ marginBottom: 'var(--dj-space-3)' }}>
        <Segmented label="Bölüm" value={tab} onChange={setTab} options={[{ value: 'ciro', label: 'Gün cirosu' }, { value: 'ayar', label: 'Bağlantı ve eşleme' }]} />
      </div>
      {tab === 'ciro' ? <Revenues onMessage={setMsg} /> : <SettingsView onMessage={setMsg} />}
    </>
  );
}

function Revenues({ onMessage }: { onMessage: (m: Msg) => void }) {
  const [filter, setFilter] = useState<'bekleyen' | 'tum'>('bekleyen');
  const { data, error, loading, reload } = useApi<ListView>(`/holy-cup-master/gun-cirolari${filter === 'bekleyen' ? '?bekleyen=1' : ''}`);
  const [open, setOpen] = useState<Row | null>(null);
  const done = async (m: Msg) => { setOpen(null); onMessage(m); await reload(); };
  return (
    <Card
      title="Şube gün cirosu"
      subtitle={data ? (filter === 'bekleyen' ? (data.items.length ? `${data.items.length} gün işlem bekliyor` : 'İşlem bekleyen gün yok') : 'Son 62 gün') : undefined}
      actions={<Segmented label="Filtre" value={filter} onChange={setFilter} options={[{ value: 'bekleyen', label: 'Bekleyenler' }, { value: 'tum', label: 'Son 62 gün' }]} />}
    >
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        !data.items.length ? (
          <EmptyState title={filter === 'bekleyen' ? 'İşlem bekleyen gün yok' : 'Son 62 günde gün cirosu gelmedi'} reason="Master'da Adisyon günü aktarıldıkça burada görünür. Bağlantı ayarlarında anahtar tanımlı olmalı." />
        ) : (
          <div className="dj-table-wrap">
            <table className="dj-table dj-table-stack">
              <caption className="sr-only">Holy Cup gün cirosu</caption>
              <thead>
                <tr><th scope="col">Şube ve gün</th><th scope="col" className="num">Ciro (KDV dahil)</th><th scope="col" className="num">KDV hariç</th><th scope="col" className="num">Sayım farkı</th><th scope="col">Durum</th><th scope="col"><span className="sr-only">Eylem</span></th></tr>
              </thead>
              <tbody>
                {data.items.map((r) => {
                  const act = data.canDecide && (r.status === 'PENDING' || !!r.correctionPending);
                  return (
                    <tr key={r.id}>
                      <td><div className="dj-stack-cell"><strong>{r.branch ?? r.externalBranchName}</strong><span className="muted dj-small">{date(r.date)} · Master: {r.externalBranch}{r.revision > 1 ? ` · ${r.revision}. sürüm` : ''}</span></div></td>
                      <td className="num" data-label="Ciro (KDV dahil)"><Money value={r.gross} /></td>
                      <td className="num" data-label="KDV hariç"><Money value={r.net} /></td>
                      <td className="num" data-label="Sayım farkı">{r.count.vardiya ? <Money value={r.count.fark} sign /> : <span className="muted dj-small">Sayım yok</span>}</td>
                      <td data-label="Durum">
                        <div className="dj-badges">
                          <StatusBadge tone={TONE[r.status]}>{r.statusLabel}</StatusBadge>
                          {!r.mapped && r.status === 'PENDING' ? <StatusBadge tone="critical">Şube eşlenmedi</StatusBadge> : null}
                          {r.status === 'PENDING' && r.payments.some((p) => !p.mapping) ? <StatusBadge tone="warning">Eşlenmemiş ödeme tipi</StatusBadge> : null}
                          {!r.tillClosed ? <StatusBadge tone="warning">Kasada kapanmadan aktarıldı</StatusBadge> : null}
                          {r.correctionPending ? <StatusBadge tone="critical">Düzeltme geldi</StatusBadge> : null}
                        </div>
                      </td>
                      <td><Button size="sm" variant={act ? 'primary' : undefined} onClick={() => setOpen(r)}>{act ? 'İncele' : 'Ayrıntı'}</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : null}
      <Dialog open={!!open} onClose={() => setOpen(null)} title="Gün cirosu ayrıntısı">
        {open && data ? <Detail r={open} activities={data.activities} canDecide={data.canDecide} onDone={done} /> : null}
      </Dialog>
    </Card>
  );
}

function Detail({ r, activities, canDecide, onDone }: { r: Row; activities: ListView['activities']; canDecide: boolean; onDone: (m: Msg) => Promise<void> }) {
  const [deciding, setDeciding] = useState(false);
  const missing = r.payments.filter((p) => !p.mapping);
  return (
    <div className="stack">
      <p style={{ margin: 0 }}><strong>{r.branch ?? r.externalBranchName}</strong> · {date(r.date)} · <StatusBadge tone={TONE[r.status]}>{r.statusLabel}</StatusBadge> · Son gelen {dateTime(r.receivedAt)}{r.revision > 1 ? ` (${r.revision}. sürüm)` : ''}</p>
      {!r.mapped && r.status === 'PENDING' ? <Alert tone="critical" title="Şube eşlenmedi">Master şube kodu {r.externalBranch} ({r.externalBranchName}) Finans’ta bir şubeyle eşlenmemiş ya da şube bu tarihte bir işletmeye bağlı değil. “Bağlantı ve eşleme” bölümünden eşleyin.</Alert> : null}
      {r.correctionPending ? <Alert tone="critical" title={`Master ${r.correctionPending.revision}. sürümü gönderdi`}>Yeni ciro <Money value={r.correctionPending.gross} />. Bu gün için karar verilmişti; defter kendiliğinden değişmedi. Farkı elle düzelttikten sonra kapatın.</Alert> : null}

      <section aria-label="Ciro">
        <h3 className="dj-subhead">Ciro</h3>
        <div className="dj-table-wrap">
          <table className="dj-table">
            <caption className="sr-only">KDV oranına göre ciro</caption>
            <thead><tr><th scope="col">KDV oranı</th><th scope="col" className="num">KDV dahil</th><th scope="col" className="num">KDV hariç</th><th scope="col" className="num">KDV</th></tr></thead>
            <tbody>
              {r.vatLines.map((k) => <tr key={k.rate}><td>%{k.rate}</td><td className="num"><Money value={k.gross} /></td><td className="num"><Money value={k.net} /></td><td className="num"><Money value={k.vat} /></td></tr>)}
              <tr><th scope="row">Toplam</th><td className="num"><strong><Money value={r.gross} /></strong></td><td className="num"><Money value={r.net} /></td><td className="num"><Money value={r.vat} /></td></tr>
            </tbody>
          </table>
        </div>
        <p className="dj-small muted">Satış {r.sales.adet} kayıt (<Money value={r.sales.brut} />) − iptal {r.voids.adet} (<Money value={r.voids.brut} />) − iade {r.refunds.adet} (<Money value={r.refunds.brut} />). Satış dışı (ikram, personel, hatalı hazırlama) {r.nonSales.adet} kayıt, menü değeri <Money value={r.nonSales.menuDegeri} />; ciroya girmez.</p>
      </section>

      <section aria-label="Ödeme tipleri">
        <h3 className="dj-subhead">Ödeme tipleri</h3>
        <ul className="dj-plain-list">
          {r.payments.map((p) => (
            <li key={p.code}><strong>{p.name}</strong> <Money value={p.amount} /> · {p.mapping === 'ACCOUNT' ? <StatusBadge tone="good">Hesaba yazılır</StatusBadge> : p.mapping === 'REVIEW' ? <StatusBadge tone="info">İncelemeye düşer</StatusBadge> : <StatusBadge tone="warning">Eşlenmedi</StatusBadge>}</li>
          ))}
        </ul>
      </section>

      <section aria-label="Kasa sayımı">
        <h3 className="dj-subhead">Kasa sayımı (Master kör sayım)</h3>
        <p style={{ margin: 0 }}>{r.count.vardiya ? <>{r.count.vardiya} vardiya · toplam fark <Money value={r.count.fark} sign />{r.count.tipler.length ? ` (${r.count.tipler.map((t) => `${t.kod}: ${t.fark}`).join(', ')})` : ''}</> : 'Bu gün için vardiya sayımı yok.'}</p>
      </section>

      {r.recordedElsewhere ? <Alert tone="warning" title="Defterde başka kaynaktan satış var">Bu şube ve gün için <Money value={r.recordedElsewhere} /> satış kayıtlı. Aynı satışsa “karşılaştır” seçin.</Alert> : null}
      {r.decision ? <p className="dj-small muted">{r.decision.label} · {r.decision.by}{r.decision.at ? ` · ${dateTime(r.decision.at)}` : ''}{r.decision.note ? ` · ${r.decision.note}` : ''}{r.decision.verify ? ` · Karşılaştırma: ${r.decision.verify.status === 'MATCH' ? 'aynı' : `fark ${r.decision.verify.difference}`}` : ''}</p> : null}

      {canDecide && r.status === 'PENDING' ? (
        deciding ? <DecideForm r={r} activities={activities} onDone={onDone} onCancel={() => setDeciding(false)} /> : (
          <div className="dj-form-actions">
            <Button variant="primary" onClick={() => setDeciding(true)}>Satış kararı ver</Button>
            {missing.length ? <span className="dj-small muted">Eşlenmemiş: {missing.map((p) => p.name).join(', ')}</span> : null}
          </div>
        )
      ) : null}
      {canDecide && r.correctionPending ? <AckForm id={r.id} onDone={onDone} /> : null}
      {!canDecide && r.status === 'PENDING' ? <Alert tone="info" title="Onay izniniz yok">Satış kararı “Onay” izni gerektirir.</Alert> : null}
    </div>
  );
}

function DecideForm({ r, activities, onDone, onCancel }: { r: Row; activities: ListView['activities']; onDone: (m: Msg) => Promise<void>; onCancel: () => void }) {
  const hasOther = !!r.recordedElsewhere;
  const [action, setAction] = useState<'post' | 'verify' | 'skip'>(hasOther ? 'verify' : 'post');
  const [activityId, setActivity] = useState('');
  const [note, setNote] = useState('');
  const save = useSubmit(async () => {
    const res = await api<{ verify: null | { status: string } }>(`/holy-cup-master/gun-cirolari/${r.id}/karar`, { method: 'POST', json: { action, ...(action === 'post' && activityId ? { activityId } : {}), ...(note.trim() ? { note: note.trim() } : {}) } });
    const title = action === 'post' ? 'Satış deftere yazıldı' : action === 'verify' ? (res.verify?.status === 'MATCH' ? 'Ciro başka kaynakla aynı, ikinci kez yazılmadı' : 'Ciro farkı incelemeye düştü') : 'Yazılmadan kapatıldı';
    await onDone({ tone: action === 'verify' && res.verify?.status !== 'MATCH' ? 'warning' : 'good', title, text: action === 'post' && r.payments.some((p) => p.mapping === 'REVIEW') ? '“Yalnız inceleme” seçilen ödeme tipleri inceleme listesine eklendi.' : undefined });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <fieldset className="dj-fieldset">
        <legend>Satış kararı</legend>
        <label className="dj-check-inline"><input type="radio" name="hact" checked={action === 'post'} disabled={hasOther} onChange={() => setAction('post')} /> Satışı deftere yaz (her ödeme tipi eşlendiği hesaba)</label>
        <label className="dj-check-inline"><input type="radio" name="hact" checked={action === 'verify'} onChange={() => setAction('verify')} /> Başka kaynaktan girildi, yalnız karşılaştır</label>
        <label className="dj-check-inline"><input type="radio" name="hact" checked={action === 'skip'} onChange={() => setAction('skip')} /> Yazmadan kapat (gerekçeyle)</label>
      </fieldset>
      {action === 'post' ? <Field label="Faaliyet" optional hint="Seçilmezse faaliyete atanmamış gelir olur">{(fid) => <select id={fid} value={activityId} onChange={(e) => setActivity(e.target.value)}><SelectOptions items={activities} placeholder="Faaliyet seçin" /></select>}</Field> : null}
      <Field label={action === 'skip' ? 'Gerekçe' : 'Not'} optional={action !== 'skip'}>{(fid) => <input id={fid} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={action === 'skip'} />}</Field>
      {save.error ? <Alert tone="critical" title="Karar kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={action === 'skip' && note.trim().length < 3}>{action === 'post' ? 'Satışı yaz' : action === 'verify' ? 'Karşılaştır ve kapat' : 'Yazmadan kapat'}</Button><Button onClick={onCancel} disabled={save.busy}>Vazgeç</Button></div>
    </form>
  );
}

function AckForm({ id, onDone }: { id: string; onDone: (m: Msg) => Promise<void> }) {
  const [note, setNote] = useState('');
  const save = useSubmit(async () => {
    await api(`/holy-cup-master/gun-cirolari/${id}/duzeltme-goruldu`, { method: 'POST', json: { note: note.trim() } });
    await onDone({ tone: 'good', title: 'Düzeltme kapatıldı' });
  });
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Düzeltmeyi nasıl işlediniz?" hint="İşlem kaydına yazılır">{(fid) => <input id={fid} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required minLength={3} />}</Field>
      {save.error ? <Alert tone="critical" title="Kapatılamadı">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button type="submit" busy={save.busy} disabled={note.trim().length < 3}>Düzeltmeyi gördüm</Button></div>
    </form>
  );
}

function SettingsView({ onMessage }: { onMessage: (m: Msg) => void }) {
  const { data, error, loading, reload } = useApi<Settings>('/holy-cup-master/ayarlar');
  const [newKey, setNewKey] = useState<string | null>(null);
  const rotate = useSubmit(async () => {
    const r = await api<{ key: string }>('/holy-cup-master/anahtar', { method: 'POST', json: {} });
    setNewKey(r.key);
    await reload();
  });
  const revoke = useSubmit(async () => {
    await api('/holy-cup-master/anahtar/iptal', { method: 'POST', json: {} });
    onMessage({ tone: 'info', title: 'Anahtar iptal edildi', text: 'Master yeni anahtar girilene kadar gün cirosu gönderemez; gönderemediği kayıtlar Master kuyruğunda bekler.' });
    await reload();
  });
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return null;
  return (
    <div className="stack">
      <Card title="Bağlantı anahtarı" subtitle={data.key ? `Etkin: ${data.key.prefix}… · ${dateTime(data.key.createdAt)}${data.key.lastUsedAt ? ` · son kullanım ${dateTime(data.key.lastUsedAt)}` : ' · henüz kullanılmadı'}` : 'Anahtar yok: Master gönderemez'}>
        <p className="dj-small muted" style={{ marginTop: 0 }}>Anahtar yalnız bir kez gösterilir; Finans yalnız özetini saklar. Master sunucusunun ortam ayarına (FINANS_KEY) yönetici girer. Yeni anahtar üretilince eskisi hemen geçersiz olur.</p>
        {newKey ? <Alert tone="warning" title="Anahtarı şimdi kopyalayın"><code style={{ wordBreak: 'break-all' }}>{newKey}</code><br />Bu pencere kapanınca anahtar bir daha gösterilmez.</Alert> : null}
        {rotate.error ? <Alert tone="critical" title="Anahtar üretilemedi">{rotate.error.message}</Alert> : null}
        {data.canEdit ? (
          <div className="dj-form-actions">
            <Button variant={data.key ? undefined : 'primary'} busy={rotate.busy} onClick={() => { if (!data.key || window.confirm('Eski anahtar hemen geçersiz olur. Yeni anahtar üretilsin mi?')) void rotate.run(); }}>{data.key ? 'Yeni anahtar üret' : 'Anahtar üret'}</Button>
            {data.key ? <Button busy={revoke.busy} onClick={() => { if (window.confirm('Anahtar iptal edilsin mi? Master gönderemez.')) void revoke.run(); }}>Anahtarı iptal et</Button> : null}
          </div>
        ) : <p className="dj-small muted">Anahtarı merkez yöneticisi yönetir.</p>}
      </Card>

      <Card title="Şube eşlemesi" subtitle="Master şube kodu → Finans şubesi">
        {!data.branchCodes.length ? <EmptyState title="Henüz Master şubesi görünmedi" reason="İlk gün cirosu gelince şube kodu burada listelenir." /> : (
          <ul className="dj-plain-list">
            {data.branchCodes.map((b) => <BranchRow key={b.externalCode} b={b} branches={data.branches} canEdit={data.canEdit} onSaved={reload} />)}
          </ul>
        )}
      </Card>

      <Card title="Ödeme tipi eşlemesi" subtitle="Master ödeme tipi → Finans hesabı ya da yalnız inceleme. Şubeye özel eşleme genel eşlemenin önüne geçer.">
        {!data.paymentCodes.length ? <EmptyState title="Henüz ödeme tipi görünmedi" reason="İlk gün cirosu gelince ödeme tipleri burada listelenir." /> : (
          <ul className="dj-plain-list">
            {data.paymentCodes.map((p) => <PaymentRow key={p.externalCode} p={p} s={data} onSaved={reload} />)}
          </ul>
        )}
      </Card>
    </div>
  );
}

function BranchRow({ b, branches, canEdit, onSaved }: { b: Settings['branchCodes'][number]; branches: Settings['branches']; canEdit: boolean; onSaved: () => Promise<void> | void }) {
  const [branchId, setBranch] = useState(b.branchId ?? '');
  const save = useSubmit(async () => {
    await api('/holy-cup-master/sube-eslemesi', { method: 'PUT', json: { externalCode: b.externalCode, branchId: branchId || null } });
    await onSaved();
  });
  return (
    <li>
      <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
        <Field label={`${b.name} (${b.externalCode})`}>{(fid) => <select id={fid} value={branchId} disabled={!canEdit} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={branches.map((x) => ({ id: x.id, name: `${x.name} (${x.code})` }))} placeholder="Eşlenmedi" /></select>}</Field>
        {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
        {canEdit ? <div className="dj-form-actions"><Button size="sm" type="submit" busy={save.busy} disabled={branchId === (b.branchId ?? '')}>Kaydet</Button></div> : null}
      </form>
    </li>
  );
}

function PaymentRow({ p, s, onSaved }: { p: Settings['paymentCodes'][number]; s: Settings; onSaved: () => Promise<void> | void }) {
  const [branchId, setBranch] = useState('');
  const cur = p.maps.find((m) => (m.branchId ?? '') === branchId);
  const [choice, setChoice] = useState<string>(cur ? (cur.mode === 'REVIEW' ? 'REVIEW' : (cur.moneyAccountId ?? '')) : '');
  const pickBranch = (v: string) => {
    setBranch(v);
    const m = p.maps.find((x) => (x.branchId ?? '') === v);
    setChoice(m ? (m.mode === 'REVIEW' ? 'REVIEW' : (m.moneyAccountId ?? '')) : '');
  };
  const save = useSubmit(async () => {
    const body = choice === 'REVIEW' ? { mode: 'REVIEW', moneyAccountId: null } : choice ? { mode: 'ACCOUNT', moneyAccountId: choice } : { mode: null };
    await api('/holy-cup-master/odeme-eslemesi', { method: 'PUT', json: { externalCode: p.externalCode, branchId: branchId || null, ...body } });
    await onSaved();
  });
  const accounts = s.accounts.filter((a) => !branchId || !a.branchId || a.branchId === branchId);
  const label = (m: Settings['paymentCodes'][number]['maps'][number]) => `${m.branchId ? (s.branches.find((x) => x.id === m.branchId)?.name ?? 'Şube') : 'Bütün şubeler'}: ${m.mode === 'REVIEW' ? 'yalnız inceleme' : (s.accounts.find((a) => a.id === m.moneyAccountId)?.name ?? 'hesap')}`;
  return (
    <li>
      <p style={{ margin: '0 0 var(--dj-space-2)' }}><strong>{p.name}</strong> ({p.externalCode}) · {p.maps.length ? p.maps.map(label).join(' · ') : <StatusBadge tone="warning">Eşlenmedi</StatusBadge>}</p>
      {s.canEdit ? (
        <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
          <Field label="Kapsam">{(fid) => <select id={fid} value={branchId} onChange={(e) => pickBranch(e.target.value)}><option value="">Bütün şubeler</option>{s.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
          <Field label="Nereye yazılsın">{(fid) => (
            <select id={fid} value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">Eşleme yok</option>
              <option value="REVIEW">Yalnız inceleme (deftere yazılmaz)</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({KIND_LABEL[a.kind]})</option>)}
            </select>
          )}</Field>
          {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
          <div className="dj-form-actions"><Button size="sm" type="submit" busy={save.busy}>Kaydet</Button></div>
        </form>
      ) : null}
    </li>
  );
}
