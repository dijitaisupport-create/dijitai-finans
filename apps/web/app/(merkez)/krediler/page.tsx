'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SearchSelect, SelectOptions, Segmented, StatusBadge } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface LoanRow {
  id: string; businessId: string; name: string; lender: string; principal: string; startDate: string; active: boolean; note: string | null;
  installmentCount: number; paidCount: number; remainingPrincipal: string; remainingInterest: string; paidInterest: string;
  next: { no: number; dueDate: string; total: string } | null; overdue: { count: number; amount: string };
}
interface List { today: string; items: LoanRow[]; totals: { remainingPrincipal: string; remainingInterest: string; overdueCount: number } }
interface Inst { id: string; no: number; dueDate: string; principal: string; interest: string; total: string; status: 'PAID' | 'OVERDUE' | 'DUE'; journalId: string | null; paidDate: string | null }
interface Detail extends Omit<LoanRow, 'installmentCount' | 'paidCount' | 'remainingPrincipal' | 'remainingInterest' | 'paidInterest' | 'next' | 'overdue'> { disbursementJournalId: string | null; installments: Inst[] }

const STATUS: Record<Inst['status'], { tone: 'good' | 'critical' | 'neutral'; label: string }> = { PAID: { tone: 'good', label: 'Ödendi' }, OVERDUE: { tone: 'critical', label: 'Gecikmede' }, DUE: { tone: 'neutral', label: 'Bekliyor' } };

export default function LoansPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const list = useApi<List>(`/krediler${businessId ? `?businessId=${businessId}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const isAdmin = meta.role === 'CENTER_ADMIN';
  return (
    <>
      <PageHeader title="Krediler" description="Banka kredileri, taksit planı ve ödemeler. Anapara ödemesi gider değildir; yalnız faiz gider olarak yazılır." actions={isAdmin ? <Button variant="primary" onClick={() => setCreating(true)}>Kredi ekle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li>Kredi eklerken bankanın ödeme planındaki taksitleri girin. Taksitlerin anapara toplamı kredi tutarına eşit olmalı.</li>
          <li><strong>Yeni kredi:</strong> para seçtiğiniz hesaba girer, gelir yazılmaz. <strong>Devam eden kredi:</strong> yalnız kalan anapara ve kalan taksitler açılış olarak girilir; nakit hareketi oluşmaz.</li>
          <li>Taksit ödendiğinde anapara kredi borcundan düşer, faiz “Kredi faizi” gideri olur. Ödenmemiş taksitler nakit tahminine kesin çıkış olarak girer.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      {list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data ? (
        <div className="stack">
          <div className="dj-forecast-grid">
            <div className="dj-kpi"><span className="dj-kpi-label">Kalan anapara</span><span className="dj-kpi-value"><Money value={list.data.totals.remainingPrincipal} /></span><span className="dj-kpi-meta">Anlık bakiye, etkin krediler</span></div>
            <div className="dj-kpi"><span className="dj-kpi-label">Ödenecek faiz (plana göre)</span><span className="dj-kpi-value"><Money value={list.data.totals.remainingInterest} /></span><span className="dj-kpi-meta">Ödenmemiş taksitlerin faizi</span></div>
            <div className="dj-kpi" data-status={list.data.totals.overdueCount ? 'provisional' : undefined}><span className="dj-kpi-label">Geciken taksit</span><span className="dj-kpi-value">{list.data.totals.overdueCount.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">Vadesi geçmiş, ödemesi girilmemiş</span></div>
          </div>
          <Card title="Krediler">
            {list.data.items.length === 0 ? <EmptyState title="Henüz kredi yok" reason="Kredi eklendiğinde kalan anapara, sıradaki taksit ve gecikmeler burada görünür." action={isAdmin ? <Button variant="primary" onClick={() => setCreating(true)}>Kredi ekle</Button> : undefined} /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Kredi</th><th>İşletme</th><th className="num">Kalan anapara</th><th>Sıradaki taksit</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {list.data.items.map((l) => (
                      <tr key={l.id}>
                        <td><strong>{l.name}</strong><div className="muted" style={{ fontSize: 12 }}>{l.lender} · <Money value={l.principal} /> · {l.paidCount}/{l.installmentCount} taksit</div></td>
                        <td>{bizName(meta, l.businessId)}</td>
                        <td className="num"><Money value={l.remainingPrincipal} /></td>
                        <td>{l.next ? <>{date(l.next.dueDate)} · <Money value={l.next.total} /></> : <span className="muted">Tümü ödendi</span>}</td>
                        <td>{l.overdue.count ? <StatusBadge tone="critical">{l.overdue.count} taksit gecikmede</StatusBadge> : l.next ? <StatusBadge tone="good">Güncel</StatusBadge> : <StatusBadge tone="neutral">Kapandı</StatusBadge>}</td>
                        <td><Button size="sm" onClick={() => setOpen(l.id)}>Taksitleri aç</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
      <Dialog open={!!open} onClose={() => setOpen(null)} title="Taksit planı">
        {open ? <LoanDetail id={open} onChanged={list.reload} /> : null}
      </Dialog>
      <Dialog open={creating} onClose={() => setCreating(false)} title="Kredi ekle">
        {creating ? <LoanForm onDone={async () => { setCreating(false); await list.reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function LoanDetail({ id, onChanged }: { id: string; onChanged: () => Promise<void> | void }) {
  const meta = useMeta();
  const d = useApi<Detail>(`/krediler/${id}`);
  const [paying, setPaying] = useState<Inst | null>(null);
  const [key, setKey] = useState(newKey());
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [accountId, setAccount] = useState('');
  const pay = useSubmit(async () => {
    await api(`/krediler/${id}/taksit/${paying!.no}/ode`, { method: 'POST', json: { date: payDate, accountId, idempotencyKey: key } });
    setPaying(null);
    setKey(newKey());
    await d.reload();
    await onChanged();
  });
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data) return null;
  const l = d.data;
  const accounts = meta.accounts.filter((a) => a.businessId === l.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  return (
    <div className="stack">
      <p className="muted" style={{ margin: 0 }}>{l.name} · {l.lender} · {bizName(meta, l.businessId)} · <Money value={l.principal} /> · başlangıç {date(l.startDate)}{l.disbursementJournalId ? <> · <Link href={`/hareketler/${l.disbursementJournalId}`}>Açılış kaydı</Link></> : null}</p>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <thead><tr><th className="num">No</th><th>Vade</th><th className="num">Anapara</th><th className="num">Faiz</th><th className="num">Toplam</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
          <tbody>
            {l.installments.map((i) => (
              <tr key={i.id}>
                <td className="num">{i.no}</td>
                <td>{date(i.dueDate)}</td>
                <td className="num"><Money value={i.principal} /></td>
                <td className="num"><Money value={i.interest} /></td>
                <td className="num"><Money value={i.total} /></td>
                <td><StatusBadge tone={STATUS[i.status].tone}>{STATUS[i.status].label}{i.paidDate ? ` · ${date(i.paidDate)}` : ''}</StatusBadge></td>
                <td>{i.status === 'PAID' ? (i.journalId ? <Link href={`/hareketler/${i.journalId}`}>Kayıt</Link> : null) : <Button size="sm" variant={i.status === 'OVERDUE' ? 'primary' : 'secondary'} onClick={() => { setPaying(i); setAccount(''); }} aria-label={`${i.no}. taksiti öde`}>Öde</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {paying ? (
        <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void pay.run(); }}>
          <p style={{ gridColumn: '1 / -1', margin: 0 }}><strong>{paying.no}. taksit:</strong> anapara <Money value={paying.principal} /> + faiz <Money value={paying.interest} /> = <strong><Money value={paying.total} /></strong></p>
          <Field label="Ödeme tarihi">{(fid) => <input id={fid} type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required />}</Field>
          <Field label="Ödenen hesap" hint="Krediyi kullanan işletmenin hesapları">{(fid) => <SearchSelect id={fid} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field>
          {pay.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Ödeme kaydedilemedi">{pay.error.message}</Alert></div> : null}
          <div className="dj-form-actions"><Button variant="primary" type="submit" busy={pay.busy} disabled={!accountId || !payDate}>Taksit ödemesini kaydet</Button><Button type="button" onClick={() => setPaying(null)}>Vazgeç</Button></div>
        </form>
      ) : null}
    </div>
  );
}

interface PlanRow { dueDate: string; principal: string; interest: string }
const addMonths = (d: string, n: number) => {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(dd, last)).padStart(2, '0')}`;
};
const cents = (v: string) => Math.round(Number(normalizeAmount(v) || 0) * 100);

function LoanForm({ onDone }: { onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [f, setF] = useState({ businessId: '', name: '', lender: '', principal: '', startDate: new Date().toISOString().slice(0, 10), mode: 'NEW' as 'NEW' | 'EXISTING', accountId: '', note: '' });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const [gen, setGen] = useState({ count: '12', firstDue: '', interest: '' });
  const [rows, setRows] = useState<PlanRow[]>([]);
  const accounts = meta.accounts.filter((a) => a.businessId === f.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const planPrincipal = rows.reduce((s, r) => s + cents(r.principal), 0);
  const diff = cents(f.principal) - planPrincipal;
  const generate = () => {
    const n = Math.max(1, Math.min(360, parseInt(gen.count, 10) || 0));
    const total = cents(f.principal);
    const each = Math.floor(total / n);
    const first = gen.firstDue || addMonths(f.startDate, 1);
    setRows(Array.from({ length: n }, (_, i) => ({
      dueDate: addMonths(first, i),
      principal: ((i === n - 1 ? total - each * (n - 1) : each) / 100).toFixed(2).replace('.', ','),
      interest: gen.interest,
    })));
  };
  const setRow = (i: number, k: keyof PlanRow, v: string) => setRows((rs) => rs.map((r, n) => (n === i ? { ...r, [k]: v } : r)));
  const save = useSubmit(async () => {
    await api('/krediler', { method: 'POST', json: {
      businessId: f.businessId, name: f.name.trim(), lender: f.lender.trim(), principal: normalizeAmount(f.principal), startDate: f.startDate, mode: f.mode,
      accountId: f.mode === 'NEW' ? f.accountId : undefined, note: f.note.trim() || undefined,
      installments: rows.map((r) => ({ dueDate: r.dueDate, principal: normalizeAmount(r.principal) || '0', interest: normalizeAmount(r.interest) || '0' })),
    } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <div style={{ gridColumn: '1 / -1' }}>
        <Segmented label="Kredi türü" value={f.mode} onChange={(v) => set('mode', v)} options={[{ value: 'NEW', label: 'Yeni kredi (para hesaba girdi)' }, { value: 'EXISTING', label: 'Devam eden kredi' }]} />
      </div>
      <Field label="İşletme" hint="Krediyi kullanan ve taksitleri ödeyen işletme">{(id) => <select id={id} value={f.businessId} onChange={(e) => setF((x) => ({ ...x, businessId: e.target.value, accountId: '' }))} required><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="İşletme seçin" /></select>}</Field>
      <Field label="Kredi adı">{(id) => <input id={id} value={f.name} onChange={(e) => set('name', e.target.value)} maxLength={80} placeholder="ör. İşletme kredisi 2026" required />}</Field>
      <Field label="Banka / kredi veren">{(id) => <input id={id} value={f.lender} onChange={(e) => set('lender', e.target.value)} maxLength={80} required />}</Field>
      <Field label={f.mode === 'NEW' ? 'Kredi tutarı (anapara)' : 'Kalan anapara'}>{(id) => <MoneyInput id={id} value={f.principal} onChange={(v) => set('principal', v)} required />}</Field>
      <Field label={f.mode === 'NEW' ? 'Kullanım tarihi' : 'Sisteme giriş tarihi'}>{(id) => <input id={id} type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} required />}</Field>
      {f.mode === 'NEW' ? <Field label="Paranın girdiği hesap">{(id) => <SearchSelect id={id} label="Hesap" value={f.accountId} onChange={(v) => set('accountId', v)} placeholder={f.businessId ? 'Banka / kasa seçin' : 'Önce işletme seçin'} options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field> : null}

      <fieldset style={{ gridColumn: '1 / -1', border: '1px solid var(--dj-border)', borderRadius: 8, padding: 12 }}>
        <legend>Taksit planı</legend>
        <p className="muted" style={{ marginTop: 0 }}>Bankanın ödeme planını girin. Hızlı başlamak için eşit taksit oluşturup satırları düzeltebilirsiniz.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label="Taksit sayısı">{(id) => <input id={id} inputMode="numeric" value={gen.count} onChange={(e) => setGen((g) => ({ ...g, count: e.target.value.replace(/\D/g, '') }))} style={{ maxWidth: 90 }} />}</Field>
          <Field label="İlk vade" optional>{(id) => <input id={id} type="date" value={gen.firstDue} onChange={(e) => setGen((g) => ({ ...g, firstDue: e.target.value }))} />}</Field>
          <Field label="Taksit başına faiz" optional>{(id) => <MoneyInput id={id} value={gen.interest} onChange={(v) => setGen((g) => ({ ...g, interest: v }))} />}</Field>
          <Button type="button" onClick={generate} disabled={!f.principal}>Eşit taksit oluştur</Button>
        </div>
        {rows.length ? (
          <div className="dj-table-wrap" style={{ marginTop: 12, maxHeight: 320, overflowY: 'auto' }}>
            <table className="dj-table">
              <thead><tr><th className="num">No</th><th>Vade</th><th className="num">Anapara</th><th className="num">Faiz</th><th><span className="sr-only">Sil</span></th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="num">{i + 1}</td>
                    <td><input aria-label={`${i + 1}. taksit vadesi`} type="date" value={r.dueDate} onChange={(e) => setRow(i, 'dueDate', e.target.value)} /></td>
                    <td className="num"><MoneyInput id={`p${i}`} label={`${i + 1}. taksit anapara`} value={r.principal} onChange={(v) => setRow(i, 'principal', v)} /></td>
                    <td className="num"><MoneyInput id={`i${i}`} label={`${i + 1}. taksit faiz`} value={r.interest} onChange={(v) => setRow(i, 'interest', v)} /></td>
                    <td><Button size="sm" type="button" aria-label={`${i + 1}. taksiti sil`} onClick={() => setRows((rs) => rs.filter((_, n) => n !== i))}>Sil</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <Button size="sm" type="button" onClick={() => setRows((rs) => [...rs, { dueDate: rs.length ? addMonths(rs[rs.length - 1].dueDate, 1) : addMonths(f.startDate, 1), principal: '', interest: '' }])}>Taksit ekle</Button>
          {rows.length ? (diff === 0 ? <StatusBadge tone="good">Anapara toplamı tutuyor</StatusBadge> : <StatusBadge tone="warning">Anapara farkı <Money value={(diff / 100).toFixed(2)} /></StatusBadge>) : null}
        </div>
      </fieldset>
      <Field label="Not" optional>{(id) => <input id={id} value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={300} />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kredi kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!f.businessId || !f.name.trim() || !f.lender.trim() || !f.principal || !rows.length || diff !== 0 || (f.mode === 'NEW' && !f.accountId)}>Krediyi kaydet</Button></div>
    </form>
  );
}
