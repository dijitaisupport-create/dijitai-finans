'use client';
import Link from 'next/link';
import { FormEvent, Fragment, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, monthName, todayTr } from '@/lib/format';
import { Alert, Button, Card, Combobox, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

type Flow = 'OUT_DIRECT' | 'OUT_THIRD_PARTY' | 'IN' | 'NONE';
interface Partner { id: string; businessId: string; name: string; sharePct: string | null; note: string | null; active: boolean; capital: string; deposits: string; withdrawals: string; distributions: string; current: string; receivable: string; payable: string }
interface MoveType { id: string; label: string; needsAccount: boolean; flow: Flow; flowLabel: string }
interface List { items: Partner[]; totals: { capital: string; receivableFromPartners: string; payableToPartners: string; net: string; distributions: string }; moveTypes: MoveType[] }
interface Move { journalId: string; date: string; type: string; label: string; flow: Flow; flowLabel: string; amount: string; counterparty: string | null; expenseCategory: string | null; reversed: boolean; isReversal: boolean }
interface Detail extends Partner { moves: Move[]; byType: { type: string; label: string; flow: Flow; count: number; total: string }[] }
interface Flows { toPartnerDirect: string; onBehalfThirdParty: string; totalOut: string; fromPartner: string; netCashOut: string; expenseRecognized: string }
interface Report { from: string; to: string; grain: Grain; totals: Flows; rows: (Flows & { partnerId: string; name: string; businessId: string; business: string | null; currentBalance: string; series: (Flows & { period: string })[] })[] }
interface Cat { id: string; name: string; kind: 'OPEX' | 'COGS'; active: boolean }
type Grain = 'day' | 'month' | 'year';

/** Tür açıklamaları: kullanıcı neyin nakit, neyin cari, neyin gider olduğunu seçmeden önce görür */
const HINT: Record<string, string> = {
  PARTNER_CAPITAL: 'Taahhüt edilen sermayenin işletmeye ödenmesi. Gelir değildir.',
  PARTNER_DEPOSIT: 'Ortağın şirkete verdiği para; ortağa borç doğar. Gelir değildir.',
  PARTNER_WITHDRAWAL: 'Şirketten ortağa ödenen para; ortağı borçlandırır veya ortağa borcu azaltır. Gider değildir.',
  PROFIT_DISTRIBUTION: 'Alınmış kâr dağıtım kararı: ortağa borç doğar, para çıkmaz. Ödeme “Kâr payı ödemesi” ile girilir.',
  PARTNER_DEBT_REPAYMENT: 'Ortağın daha önce şirkete verdiği borcun geri ödenmesi. Gider değildir.',
  PAID_FOR_PARTNER: 'Ortağın kişisel bir borcu şirketten üçüncü kişiye ödendi; ortak borçlanır. Şirket gideri değildir.',
  PARTNER_PAID_FOR_COMPANY: 'Ortak, şirketin gider veya tedarikçi borcunu kendi parasıyla ödedi. Şirket kasası değişmez; ortağa borç doğar.',
  EXPENSE_REIMBURSEMENT: 'Ortağın daha önce şirket adına yaptığı harcamanın kendisine geri ödenmesi. Gider, ilk harcama kaydında tanınır.',
  PARTNER_ADVANCE: 'Ortağa verilen ve geri alınacak avans; ortaktan alacak doğar.',
  DIVIDEND_PAYMENT: 'Alınmış kâr dağıtım kararının ortağa ödenmesi. Gider değildir.',
};
const FLOW_ORDER: Flow[] = ['OUT_DIRECT', 'OUT_THIRD_PARTY', 'IN', 'NONE'];
const FLOW_GROUP: Record<Flow, string> = { OUT_DIRECT: 'Ortağa doğrudan ödeme', OUT_THIRD_PARTY: 'Ortak adına üçüncü kişiye ödeme', IN: 'Ortaktan şirkete gelen', NONE: 'Nakit hareketi olmayan' };
const FLOW_TONE: Record<Flow, 'critical' | 'warning' | 'good' | 'neutral'> = { OUT_DIRECT: 'critical', OUT_THIRD_PARTY: 'warning', IN: 'good', NONE: 'neutral' };

function monthStart(d: string) { return `${d.slice(0, 7)}-01`; }
function periodLabel(p: string, g: Grain) { return g === 'day' ? date(p) : g === 'month' ? monthName(p) : p; }

export default function PartnersPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [view, setView] = useState<'kartlar' | 'rapor'>('kartlar');
  const list = useApi<List>(`/ortaklar${businessId ? `?businessId=${businessId}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const isAdmin = meta.role === 'CENTER_ADMIN';
  if (list.error?.status === 403) return (<><PageHeader title="Ortaklar ve sermaye" /><Alert tone="info" title="Bu bölüm ayrı izin ister">Ortak kartları ve ortak para hareketleri hassas finansal veridir ve “Ortaklar ve sermaye” izniyle görülür. İzin için merkez yöneticisine başvurun.</Alert></>);
  return (
    <>
      <PageHeader title="Ortaklar ve sermaye" description="Ortak hesap kartları, şirketten ortaklara çıkan ve ortaklardan gelen para." actions={isAdmin ? <Button variant="primary" onClick={() => setCreating(true)}>Ortak ekle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li>Ortak hareketleri faaliyet geliri veya gideri <strong>değildir</strong>; kâr/zarara girmez, nakitte ve ortak carisinde görünür. Tek istisna: ortağın şirket adına ödediği bir gider, şirketin gerçek gideri olarak gider kalemine yazılır.</li>
          <li>Ortağa doğrudan ödeme ile ortak adına üçüncü kişiye yapılan ödeme ayrı izlenir. Yanlış kayıt silinmez, Gelir ve gider ekranından ters kayıtla düzeltilir.</li>
          <li>Pay oranı ve ortak bilgisi resmî kayıt yerine geçmez; hukuki ortaklık yapısı ayrıca doğrulanmalıdır.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <div className="dj-seg-scroll"><Segmented label="Görünüm" value={view} onChange={setView} options={[{ value: 'kartlar', label: 'Ortak kartları' }, { value: 'rapor', label: 'Para çıkışı raporu' }]} /></div>
      </form>
      {view === 'rapor' ? <PartnerReport businessId={businessId} partners={list.data?.items ?? []} /> : list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data ? (
        <div className="stack">
          <div className="dj-plan-grid">
            <div className="dj-plan-cell"><span className="dj-plan-label">Ödenmiş sermaye</span><span className="dj-plan-value"><Money value={list.data.totals.capital} /></span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Ortaklara borç</span><span className="dj-plan-value"><Money value={list.data.totals.payableToPartners} /></span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Ortaklardan alacak</span><span className="dj-plan-value"><Money value={list.data.totals.receivableFromPartners} /></span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Dağıtılan kâr</span><span className="dj-plan-value"><Money value={list.data.totals.distributions} /></span></div>
          </div>
          <Card title="Ortaklar">
            {list.data.items.length === 0 ? <EmptyState title="Ortak kartı yok" reason="Ortak hareketlerini izlemek için önce ortak kartı açın." action={isAdmin ? <Button variant="primary" onClick={() => setCreating(true)}>Ortak ekle</Button> : undefined} /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Ortak</th><th>İşletme</th><th className="num">Pay</th><th className="num">Sermaye</th><th className="num">Ortağa borç</th><th className="num">Ortaktan alacak</th><th></th></tr></thead>
                  <tbody>
                    {list.data.items.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}{p.active ? null : <> <StatusBadge tone="neutral">Pasif</StatusBadge></>}</td>
                        <td>{bizName(meta, p.businessId)}</td>
                        <td className="num">{p.sharePct ? `%${Number(p.sharePct).toLocaleString('tr-TR')}` : '—'}</td>
                        <td className="num"><Money value={p.capital} /></td>
                        <td className="num"><Money value={p.payable} /></td>
                        <td className="num"><Money value={p.receivable} /></td>
                        <td><button type="button" className="dj-linklike" onClick={() => setOpen(p.id)}>Hareketler</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
      {creating ? <CreateDialog onClose={() => setCreating(false)} onDone={() => { setCreating(false); list.reload(); }} /> : null}
      {open && list.data ? <PartnerDialog id={open} types={list.data.moveTypes} onClose={() => setOpen(null)} onChanged={list.reload} /> : null}
    </>
  );
}

/** Hangi şirketten hangi ortağa ne kadar para çıktı: günlük, aylık, yıllık veya özel tarih aralığı */
function PartnerReport({ businessId, partners }: { businessId: string; partners: Partner[] }) {
  const today = todayTr();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [grain, setGrain] = useState<Grain>('month');
  const [partnerId, setPartner] = useState('');
  const [openRow, setOpenRow] = useState<string | null>(null);
  const valid = from && to && from <= to;
  const q = new URLSearchParams({ from, to, grain });
  if (businessId) q.set('businessId', businessId);
  if (partnerId) q.set('partnerId', partnerId);
  const r = useApi<Report>(valid ? `/ortaklar/rapor?${q}` : null);
  const preset = (f: string, g: Grain) => { setFrom(f); setTo(today); setGrain(g); };
  return (
    <div className="stack">
      <Card title="Dönem">
        <div className="dj-filters">
          <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="Bitiş">{(id) => <input id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
          <Field label="Ortak">{(id) => <select id={id} value={partnerId} onChange={(e) => setPartner(e.target.value)}><SelectOptions items={partners.map((p) => ({ id: p.id, name: p.name }))} placeholder="Tüm ortaklar" /></select>}</Field>
          <div className="dj-seg-scroll"><Segmented label="Kırılım" value={grain} onChange={setGrain} options={[{ value: 'day', label: 'Günlük' }, { value: 'month', label: 'Aylık' }, { value: 'year', label: 'Yıllık' }]} /></div>
        </div>
        <div className="dj-form-actions" style={{ justifyContent: 'flex-start' }}>
          <Button type="button" onClick={() => preset(today, 'day')}>Bugün</Button>
          <Button type="button" onClick={() => preset(monthStart(today), 'day')}>Bu ay</Button>
          <Button type="button" onClick={() => preset(`${today.slice(0, 4)}-01-01`, 'month')}>Bu yıl</Button>
        </div>
      </Card>
      {!valid ? <Alert tone="warning" title="Tarih aralığını düzeltin">Başlangıç tarihi bitiş tarihinden sonra olamaz.</Alert>
        : r.loading && !r.data ? <Loading /> : r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : r.data ? (
          <>
            <div className="dj-plan-grid" aria-label="Dönem toplamları">
              <div className="dj-plan-cell"><span className="dj-plan-label">Ortaklara doğrudan ödeme</span><span className="dj-plan-value"><Money value={r.data.totals.toPartnerDirect} /></span></div>
              <div className="dj-plan-cell"><span className="dj-plan-label">Ortak adına üçüncü kişilere</span><span className="dj-plan-value"><Money value={r.data.totals.onBehalfThirdParty} /></span></div>
              <div className="dj-plan-cell"><span className="dj-plan-label">Toplam nakit çıkışı</span><span className="dj-plan-value"><Money value={r.data.totals.totalOut} /></span></div>
              <div className="dj-plan-cell"><span className="dj-plan-label">Ortaklardan gelen</span><span className="dj-plan-value"><Money value={r.data.totals.fromPartner} /></span></div>
              <div className="dj-plan-cell"><span className="dj-plan-label">Net nakit çıkışı</span><span className="dj-plan-value"><Money value={r.data.totals.netCashOut} /></span></div>
              <div className="dj-plan-cell"><span className="dj-plan-label">Ortağın ödediği şirket gideri</span><span className="dj-plan-value"><Money value={r.data.totals.expenseRecognized} /></span></div>
            </div>
            <Card title="Ortak ve işletme bazında">
              {r.data.rows.length === 0 ? <EmptyState title="Bu dönemde ortak hareketi yok" reason="Seçilen tarih aralığında ortaklara ödeme veya ortaklardan para girişi kaydedilmedi." /> : (
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th>Ortak</th><th>İşletme</th><th className="num">Doğrudan</th><th className="num">Ortak adına</th><th className="num">Gelen</th><th className="num">Net çıkış</th><th className="num">Güncel bakiye</th><th></th></tr></thead>
                    <tbody>
                      {r.data.rows.map((row) => (
                        <Fragment key={row.partnerId}>
                          <tr>
                            <td>{row.name}</td>
                            <td>{row.business ?? '—'}</td>
                            <td className="num"><Money value={row.toPartnerDirect} /></td>
                            <td className="num"><Money value={row.onBehalfThirdParty} /></td>
                            <td className="num"><Money value={row.fromPartner} /></td>
                            <td className="num"><Money value={row.netCashOut} /></td>
                            <td className="num">{Number(row.currentBalance) < 0 ? <>Ortağa borç <Money value={row.currentBalance.replace('-', '')} /></> : Number(row.currentBalance) > 0 ? <>Ortaktan alacak <Money value={row.currentBalance} /></> : 'Bakiye yok'}</td>
                            <td>{row.series.length ? <button type="button" className="dj-linklike" aria-expanded={openRow === row.partnerId} onClick={() => setOpenRow(openRow === row.partnerId ? null : row.partnerId)}>{openRow === row.partnerId ? 'Dönemleri gizle' : 'Dönemler'}</button> : null}</td>
                          </tr>
                          {openRow === row.partnerId ? row.series.map((s) => (
                            <tr key={`${row.partnerId}-${s.period}`}>
                              <td colSpan={2}>{periodLabel(s.period, r.data!.grain)}</td>
                              <td className="num"><Money value={s.toPartnerDirect} /></td>
                              <td className="num"><Money value={s.onBehalfThirdParty} /></td>
                              <td className="num"><Money value={s.fromPartner} /></td>
                              <td className="num"><Money value={s.netCashOut} /></td>
                              <td colSpan={2}></td>
                            </tr>
                          )) : null}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </>
        ) : null}
    </div>
  );
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const meta = useMeta();
  const [businessId, setBusiness] = useState(meta.businesses[0]?.id ?? '');
  const [name, setName] = useState('');
  const [share, setShare] = useState('');
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api('/ortaklar', { method: 'POST', json: { businessId, name, sharePct: share.trim() ? share.replace(',', '.') : null } });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title="Ortak ekle">
      <form className="dj-form" onSubmit={(e) => void save.run(e)}>
        <Field label="İşletme">{(id) => <select id={id} required value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} /></select>}</Field>
        <Field label="Ortak adı">{(id) => <input id={id} required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Pay oranı (%)" optional hint="Doğrulanmamışsa boş bırakın">{(id) => <input id={id} inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} />}</Field>
        {save.error ? <ErrorState error={save.error} /> : null}
        <div className="dj-form-actions"><Button type="button" onClick={onClose}>Vazgeç</Button><Button type="submit" variant="primary" busy={save.busy}>Ortağı kaydet</Button></div>
      </form>
    </Dialog>
  );
}

function PartnerDialog({ id, types, onClose, onChanged }: { id: string; types: MoveType[]; onClose: () => void; onChanged: () => void }) {
  const meta = useMeta();
  const d = useApi<Detail>(`/ortaklar/${id}`);
  const [type, setType] = useState(types[0]?.id ?? 'PARTNER_CAPITAL');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(todayTr());
  const [accountId, setAccount] = useState('');
  const [target, setTarget] = useState<'EXPENSE' | 'COST' | 'PAYABLE'>('EXPENSE');
  const [category, setCategory] = useState('');
  const [branchId, setBranch] = useState('');
  const [counterpartyId, setCounterparty] = useState('');
  const [key, setKey] = useState(newKey());
  const t = types.find((x) => x.id === type);
  const needs = t?.needsAccount ?? true;
  const forCompany = type === 'PARTNER_PAID_FOR_COMPANY';
  const thirdParty = type === 'PAID_FOR_PARTNER';
  const needsCp = thirdParty || (forCompany && target === 'PAYABLE');
  const needsCat = forCompany && target !== 'PAYABLE';
  const cps = useApi<{ items: { id: string; name: string }[] }>(needsCp ? '/cariler?active=true' : null);
  const cats = useApi<{ items: Cat[] }>(needsCat ? '/gider-kalemleri' : null);
  const catOptions = (cats.data?.items ?? []).filter((c) => c.active && c.kind === (target === 'COST' ? 'COGS' : 'OPEX')).map((c) => ({ id: c.name, name: c.name }));
  const accounts = meta.accounts.filter((a) => a.businessId === d.data?.businessId && (a.kind === 'BANK' || a.kind === 'CASH') && !a.informal);
  const branches = meta.branches.filter((b) => b.businessId === d.data?.businessId);
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api(`/ortaklar/${id}/hareket`, {
      method: 'POST',
      json: {
        type, amount: normalizeAmount(amount), date: day, idempotencyKey: key,
        accountId: needs ? accountId : undefined,
        counterpartyId: needsCp && counterpartyId ? counterpartyId : undefined,
        ...(forCompany ? { target, category: needsCat ? category : undefined, branchId: needsCat && branchId ? branchId : undefined } : {}),
      },
    });
    setAmount(''); setCounterparty(''); setKey(newKey());
    d.reload(); onChanged();
  });
  return (
    <Dialog open onClose={onClose} title={d.data ? d.data.name : 'Ortak'}>
      {d.loading && !d.data ? <Loading /> : d.error ? <ErrorState error={d.error} onRetry={d.reload} /> : d.data ? (
        <div className="stack">
          <dl className="dj-dl">
            <dt>Sermaye</dt><dd><Money value={d.data.capital} /></dd>
            <dt>Ortak cari</dt><dd>{Number(d.data.current) < 0 ? <>Ortağa borç <Money value={d.data.payable} /></> : Number(d.data.current) > 0 ? <>Ortaktan alacak <Money value={d.data.receivable} /></> : 'Bakiye yok'}</dd>
          </dl>
          {d.data.byType.some((b) => b.count > 0) ? (
            <div className="dj-table-wrap"><table className="dj-table" aria-label="İşlem türüne göre toplamlar"><thead><tr><th>İşlem türü</th><th>Nakit etkisi</th><th className="num">Adet</th><th className="num">Toplam</th></tr></thead>
              <tbody>{d.data.byType.filter((b) => b.count > 0).map((b) => <tr key={b.type}><td>{b.label}</td><td><StatusBadge tone={FLOW_TONE[b.flow]}>{FLOW_GROUP[b.flow]}</StatusBadge></td><td className="num">{b.count}</td><td className="num"><Money value={b.total} /></td></tr>)}</tbody></table></div>
          ) : null}
          {d.data.active ? (
            <form className="dj-form" onSubmit={(e) => void save.run(e)}>
              <Field label="Hareket türü" hint={HINT[type]}>{(fid) => (
                <select id={fid} value={type} onChange={(e) => setType(e.target.value)}>
                  {FLOW_ORDER.map((f) => { const g = types.filter((x) => x.flow === f); return g.length ? <optgroup key={f} label={FLOW_GROUP[f]}>{g.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</optgroup> : null; })}
                </select>
              )}</Field>
              <Field label="Tarih">{(fid) => <input id={fid} type="date" required value={day} onChange={(e) => setDay(e.target.value)} />}</Field>
              <Field label="Tutar (₺)">{(fid) => <MoneyInput id={fid} required value={amount} onChange={setAmount} />}</Field>
              {needs ? <Field label="Kasa veya banka hesabı">{(fid) => <select id={fid} required value={accountId} onChange={(e) => setAccount(e.target.value)}><SelectOptions items={accounts.map((a) => ({ id: a.id, name: a.name }))} placeholder="Hesap seçin" /></select>}</Field> : null}
              {forCompany ? (
                <Field label="Ortak neyi ödedi?">{(fid) => (
                  <select id={fid} value={target} onChange={(e) => { setTarget(e.target.value as typeof target); setCategory(''); }}>
                    <option value="EXPENSE">Şirketin bir giderini</option>
                    <option value="COST">Şirketin bir maliyetini (ürün/hizmet)</option>
                    <option value="PAYABLE">Bir tedarikçiye olan borcu</option>
                  </select>
                )}</Field>
              ) : null}
              {needsCat ? (
                <>
                  <Field label={target === 'COST' ? 'Maliyet kalemi' : 'Gider kalemi'} hint="Şirketin gerçek gideri olarak bu kaleme yazılır.">{(fid) => cats.loading && !cats.data ? <Loading /> : <Combobox id={fid} value={category} onChange={setCategory} options={catOptions} placeholder="Kalem arayın" />}</Field>
                  {branches.length ? <Field label="Şube" optional>{(fid) => <select id={fid} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={branches.map((b) => ({ id: b.id, name: b.name }))} placeholder="Şubesiz (merkez)" /></select>}</Field> : null}
                </>
              ) : null}
              {needsCp ? (
                <Field label={thirdParty ? 'Ödeme yapılan kişi veya kurum' : 'Borcu kapatılan tedarikçi'} optional={thirdParty} hint={thirdParty ? 'Cari listesinde yoksa boş bırakabilirsiniz.' : undefined}>{(fid) => cps.loading && !cps.data ? <Loading /> : <Combobox id={fid} value={counterpartyId} onChange={setCounterparty} options={cps.data?.items.map((c) => ({ id: c.id, name: c.name })) ?? []} placeholder="Cari arayın" />}</Field>
              ) : null}
              {save.error ? <ErrorState error={save.error} /> : null}
              <div className="dj-form-actions"><Button type="submit" variant="primary" busy={save.busy} disabled={(needsCat && !category) || (forCompany && target === 'PAYABLE' && !counterpartyId)}>Hareketi kaydet</Button></div>
            </form>
          ) : <Alert tone="info" title="Pasif ortak">Pasif ortak için yeni hareket girilemez.</Alert>}
          {d.data.moves.length === 0 ? <EmptyState title="Hareket yok" reason="Bu ortak için henüz kayıt girilmedi." /> : (
            <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Tarih</th><th>Tür</th><th>Nakit etkisi</th><th className="num">Tutar</th><th></th></tr></thead>
              <tbody>{d.data.moves.map((m) => (
                <tr key={m.journalId}>
                  <td>{date(m.date)}</td>
                  <td>{m.label}{m.counterparty ? <span className="muted"> · {m.counterparty}</span> : null}{m.expenseCategory ? <span className="muted"> · {m.expenseCategory}</span> : null}{m.reversed ? <> <StatusBadge tone="neutral">Ters çevrildi</StatusBadge></> : null}</td>
                  <td><StatusBadge tone={FLOW_TONE[m.flow]}>{m.flowLabel}</StatusBadge></td>
                  <td className="num"><Money value={m.amount} /></td>
                  <td><Link href={`/hareketler/${m.journalId}`}>Kayıt</Link></td>
                </tr>
              ))}</tbody></table></div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
