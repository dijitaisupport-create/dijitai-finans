'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, monthName, tl } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SearchSelect, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface Employee {
  id: string; businessId: string; branchId: string | null; fullName: string; title: string; active: boolean; startDate: string | null; endDate: string | null; note: string | null;
  monthlySalary?: string; paidThisMonth?: string | null; lastPayment?: { date: string; amount: string } | null;
}
interface List {
  month: string; canSeePayroll: boolean; items: Employee[];
  byBusiness: { businessId: string; headcount: number; monthlyPayroll?: string; unpaid?: number }[];
  totals: { headcount: number; monthlyPayroll?: string; unpaid?: number };
}

export default function EmployeesPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [month, setMonth] = useState('');
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const qs = new URLSearchParams();
  if (businessId) qs.set('businessId', businessId);
  if (month) qs.set('month', month);
  const list = useApi<List>(`/personel${qs.size ? `?${qs}` : ''}`);
  const [editing, setEditing] = useState<Employee | 'new' | null>(null);
  const [paying, setPaying] = useState<Employee | null>(null);
  const payroll = list.data?.canSeePayroll ?? meta.permissions.includes('payroll');
  const m = list.data?.month ?? month;
  const needle = q.trim().toLocaleLowerCase('tr-TR');
  const shown = (list.data?.items ?? []).filter((e) => (showInactive || e.active) && (!needle || `${e.fullName} ${e.title}`.toLocaleLowerCase('tr-TR').includes(needle)));
  return (
    <>
      <PageHeader title="Personel" description="İşletme ve şubelere göre personel kartları ve aylık maaş ödemeleri. Personel kartı kullanıcı hesabı açmaz." actions={payroll ? <Button variant="primary" onClick={() => setEditing('new')}>Personel ekle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li>Her işletme yalnız kendi personelinin maaşını öder. Başka işletmeye geçen personel için çıkış tarihi girip yeni işletmede kart açın.</li>
          <li>Maaş tutarları ve ödemeler yalnız bordro izni olan kullanıcılara görünür. Patron özetinde kişi bazında bilgi yer almaz.</li>
          <li>Bir personelin bir ayın maaşı bir kez kaydedilir. Yanlış kaydı ters çevirip yeniden girin. Avans ve kesintiler sonraki pakette eklenecek.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        {payroll ? <Field label="Maaş ayı">{(id) => <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} style={{ maxWidth: 180 }} />}</Field> : null}
        <Field label="Ara">{(id) => <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ad veya unvan" />}</Field>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', alignSelf: 'end', minHeight: 44 }}><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Ayrılanları da göster</label>
      </form>
      <ErrorState error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Loading /> : null}
      {list.data ? (
        <div className="stack">
          <div className="grid-kpi">
            <div className="dj-kpi"><div className="dj-kpi-label">Aktif personel</div><div className="dj-kpi-value">{list.data.totals.headcount}</div><div className="muted" style={{ fontSize: 12 }}>{list.data.byBusiness.length} işletmede</div></div>
            {payroll ? <>
              <div className="dj-kpi"><div className="dj-kpi-label">Aylık maaş toplamı</div><div className="dj-kpi-value"><Money value={list.data.totals.monthlyPayroll ?? '0'} /></div><div className="muted" style={{ fontSize: 12 }}>Kartlardaki net maaşlar</div></div>
              <div className="dj-kpi"><div className="dj-kpi-label">{monthName(list.data.month)} maaşı ödenmeyen</div><div className="dj-kpi-value">{list.data.totals.unpaid ?? 0}</div><div className="muted" style={{ fontSize: 12 }}>Aktif personel</div></div>
            </> : null}
          </div>
          {list.data.byBusiness.length > 1 ? (
            <Card title="İşletmelere göre">
              <div className="dj-table-wrap"><table className="dj-table">
                <thead><tr><th>İşletme</th><th className="num">Personel</th>{payroll ? <><th className="num">Aylık maaş</th><th className="num">Ödenmeyen</th></> : null}</tr></thead>
                <tbody>{list.data.byBusiness.map((b) => <tr key={b.businessId}><td>{bizName(meta, b.businessId)}</td><td className="num">{b.headcount}</td>{payroll ? <><td className="num"><Money value={b.monthlyPayroll ?? '0'} /></td><td className="num">{b.unpaid}</td></> : null}</tr>)}</tbody>
              </table></div>
            </Card>
          ) : null}
          <Card title="Personel listesi">
            {!shown.length ? (
              <EmptyState title={list.data.items.length ? 'Aramaya uyan personel yok' : 'Henüz personel kartı yok'} reason={list.data.items.length ? 'Aramayı veya filtreleri değiştirin.' : payroll ? 'İlk personel kartını ekleyin: ad soyad, unvan, işletme, şube ve aylık maaş.' : 'Personel kartlarını bordro izni olan kullanıcı ekler.'} action={payroll && !list.data.items.length ? <Button variant="primary" onClick={() => setEditing('new')}>Personel ekle</Button> : undefined} />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Personel</th><th>İşletme / şube</th><th>Giriş</th>{payroll ? <><th className="num">Aylık maaş</th><th>{monthName(list.data.month)}</th></> : null}<th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {shown.map((e) => (
                      <tr key={e.id}>
                        <td><strong>{e.fullName}</strong> {!e.active ? <StatusBadge tone="neutral">Ayrıldı{e.endDate ? ` · ${date(e.endDate)}` : ''}</StatusBadge> : null}<div className="muted" style={{ fontSize: 12 }}>{e.title}</div></td>
                        <td>{bizName(meta, e.businessId)}<div className="muted" style={{ fontSize: 12 }}>{e.branchId ? branchName(meta, e.branchId) : 'Merkez / şubesiz'}</div></td>
                        <td>{e.startDate ? date(e.startDate) : <span className="muted">—</span>}</td>
                        {payroll ? <>
                          <td className="num"><Money value={e.monthlySalary ?? '0'} /></td>
                          <td>{e.paidThisMonth ? <StatusBadge tone="good">Ödendi · {tl(e.paidThisMonth)}</StatusBadge> : e.active ? <StatusBadge tone="warning">Ödenmedi</StatusBadge> : <span className="muted">—</span>}{e.lastPayment ? <div className="muted" style={{ fontSize: 12 }}>Son ödeme {date(e.lastPayment.date)}</div> : null}</td>
                        </> : null}
                        <td>{payroll ? <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          {e.active && !e.paidThisMonth ? <Button size="sm" variant="primary" onClick={() => setPaying(e)}>Maaşı kaydet</Button> : null}
                          <Button size="sm" onClick={() => setEditing(e)}>Kartı düzenle</Button>
                        </div> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          {!payroll ? <Alert tone="info" title="Maaş bilgileri gizli">Maaş tutarlarını ve ödemeleri görmek için merkez yöneticisinden bordro izni isteyin.</Alert> : null}
        </div>
      ) : null}
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Personel ekle' : 'Personel kartını düzenle'}>
        {editing ? <EmployeeForm employee={editing === 'new' ? null : editing} onDone={async () => { setEditing(null); await list.reload(); }} /> : null}
      </Dialog>
      <Dialog open={!!paying} onClose={() => setPaying(null)} title={paying ? `Maaş · ${paying.fullName}` : ''}>
        {paying && list.data ? <PayForm e={paying} period={list.data.month} onDone={async () => { setPaying(null); await list.reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function EmployeeForm({ employee, onDone }: { employee: Employee | null; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [f, setF] = useState({
    businessId: employee?.businessId ?? meta.businesses[0]?.id ?? '', branchId: employee?.branchId ?? '', fullName: employee?.fullName ?? '', title: employee?.title ?? '',
    monthlySalary: employee?.monthlySalary ? employee.monthlySalary.replace('.', ',') : '', startDate: employee?.startDate ?? '', endDate: employee?.endDate ?? '', note: employee?.note ?? '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useSubmit(async () => {
    if (employee) {
      await api(`/personel/${employee.id}`, { method: 'PUT', json: { branchId: f.branchId || null, fullName: f.fullName, title: f.title, monthlySalary: normalizeAmount(f.monthlySalary), startDate: f.startDate || null, endDate: f.endDate || null, note: f.note || null, ...(f.endDate ? {} : employee.active ? {} : { active: true }) } });
    } else {
      await api('/personel', { method: 'POST', json: { businessId: f.businessId, branchId: f.branchId || null, fullName: f.fullName, title: f.title, monthlySalary: normalizeAmount(f.monthlySalary), startDate: f.startDate || undefined, note: f.note || undefined } });
    }
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Ad soyad">{(id) => <input id={id} value={f.fullName} onChange={(e) => set('fullName', e.target.value)} required minLength={3} maxLength={120} autoComplete="off" />}</Field>
      <Field label="Unvan" hint="ör. Barista, Otopark görevlisi">{(id) => <input id={id} value={f.title} onChange={(e) => set('title', e.target.value)} required minLength={2} maxLength={60} />}</Field>
      {!employee ? <Field label="İşletme" hint="Maaşı bu işletme öder">{(id) => <select id={id} value={f.businessId} onChange={(e) => setF((x) => ({ ...x, businessId: e.target.value, branchId: '' }))}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} /></select>}</Field> : <p className="muted" style={{ margin: 0 }}>İşletme: {bizName(meta, employee.businessId)} (değiştirilemez)</p>}
      <Field label="Şube" optional hint="Boşsa merkez / şubesiz">{(id) => <SearchSelect id={id} label="Şube" value={f.branchId} onChange={(v) => set('branchId', v)} placeholder="Şubesiz" options={meta.branches.filter((b) => b.businessId === f.businessId).map((b) => ({ id: b.id, name: b.name }))} />}</Field>
      <Field label="Aylık net maaş">{(id) => <MoneyInput id={id} value={f.monthlySalary} onChange={(v) => set('monthlySalary', v)} required />}</Field>
      <Field label="İşe giriş tarihi" optional>{(id) => <input id={id} type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} />}</Field>
      {employee ? <Field label="Çıkış tarihi" optional hint="Girilirse personel pasife alınır">{(id) => <input id={id} type="date" min={f.startDate || undefined} value={f.endDate} onChange={(e) => set('endDate', e.target.value)} />}</Field> : null}
      <Field label="Not" optional>{(id) => <input id={id} value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={300} />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={f.fullName.trim().length < 3 || f.title.trim().length < 2 || !f.monthlySalary}>{employee ? 'Değişiklikleri kaydet' : 'Personeli kaydet'}</Button></div>
    </form>
  );
}

function PayForm({ e, period, onDone }: { e: Employee; period: string; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [key] = useState(newKey());
  const [amount, setAmount] = useState((e.monthlySalary ?? '').replace('.', ','));
  const [d, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [accountId, setAccount] = useState('');
  const accounts = meta.accounts.filter((a) => a.businessId === e.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const save = useSubmit(async () => {
    await api(`/personel/${e.id}/maas`, { method: 'POST', json: { period, date: d, amount: normalizeAmount(amount), accountId, idempotencyKey: key } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(ev: FormEvent) => { ev.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{monthName(period)} maaşı · {bizName(meta, e.businessId)}{e.branchId ? ` · ${branchName(meta, e.branchId)}` : ''}. Gider “Personel maaşı” kalemine ve personelin şubesine yazılır.</p>
      <Field label="Ödenen tutar">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Ödeme tarihi">{(id) => <input id={id} type="date" value={d} onChange={(ev) => setDate(ev.target.value)} required />}</Field>
      <Field label="Ödenen hesap" hint="Yalnız personelin işletmesinin hesapları">{(id) => <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount || !accountId || !d}>Maaşı kaydet</Button></div>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 12 }}>Kayıt sonrası <Link href="/hareketler">Gelir ve gider</Link> listesinde görünür.</p>
    </form>
  );
}
