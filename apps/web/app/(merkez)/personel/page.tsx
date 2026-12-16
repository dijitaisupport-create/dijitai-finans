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
  monthlySalary?: string; officialSalary?: string | null; cashSalary?: string | null; sgkMonthly?: string | null; paidSplit?: { official: string; cash: string; other: string } | null;
  paidThisMonth?: string | null; lastPayment?: { date: string; amount: string } | null; advanceBalance?: string;
}
interface BranchRow { businessId: string; branchId: string | null; headcount: number; monthlyPayroll?: string; official?: string; cash?: string; unsplit?: string; splitMissing?: number; sgk?: string; sgkMissing?: number; totalCost?: string; paidThisMonth?: string; unpaid?: number }
interface List {
  month: string; canSeePayroll: boolean; items: Employee[];
  byBusiness: { businessId: string; headcount: number; monthlyPayroll?: string; unpaid?: number }[];
  byBranch: BranchRow[];
  totals: { headcount: number; monthlyPayroll?: string; official?: string; cash?: string; unsplit?: string; splitMissing?: number; sgk?: string; sgkMissing?: number; totalCost?: string; paidThisMonth?: string; unpaid?: number };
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
  const [advancing, setAdvancing] = useState<{ e: Employee; mode: 'ADVANCE' | 'REPAY' } | null>(null);
  const payroll = list.data?.canSeePayroll ?? meta.permissions.includes('payroll');
  const m = list.data?.month ?? month;
  const needle = q.trim().toLocaleLowerCase('tr-TR');
  const shown = (list.data?.items ?? []).filter((e) => (showInactive || e.active) && (!needle || `${e.fullName} ${e.title}`.toLocaleLowerCase('tr-TR').includes(needle)));
  return (
    <>
      <PageHeader title="Personel" description="Hangi şubede kaç personel var, aylık maaş (resmi ve elden), SGK maliyeti ve bu ay ödenenler. Personel kartı kullanıcı hesabı açmaz." actions={payroll ? <Button variant="primary" onClick={() => setEditing('new')}>Personel ekle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li>Her işletme yalnız kendi personelinin maaşını öder. Başka işletmeye geçen personel için çıkış tarihi girip yeni işletmede kart açın.</li>
          <li>Maaş tutarları ve ödemeler yalnız bordro izni olan kullanıcılara görünür. Patron özetinde kişi bazında bilgi yer almaz.</li>
          <li>Bir personelin bir ayın maaşı bir kez kaydedilir. Yanlış kaydı ters çevirip yeniden girin.</li>
          <li><strong>Resmi ve elden:</strong> kartta maaşın resmi (bordrolu) kısmını girin; kalanı elden sayılır. Maaşı kaydederken resmi kısmı bankadan, elden kısmı kasadan ödenmiş olarak ayırabilirsiniz. Gider toplamı değişmez.</li>
          <li><strong>SGK maliyeti:</strong> bordrodaki aylık işveren SGK tutarını kartta girin; sistem SGK hesaplamaz. Gerçek SGK ödemesi “SGK işveren primi” kalemiyle (masraf kartı) girilir ve Gider başlıklarında SGK başlığında görünür.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        {payroll ? <Field label="Maaş ayı">{(id) => <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} />}</Field> : null}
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
          {list.data.byBranch.length ? (
            <Card title="Şubelere göre personel ve maliyet" subtitle={payroll ? 'Aylık tutarlar personel kartlarından (anlık); "bu ay ödenen" kaydedilen maaşlardır. Toplam maliyet = maaş + SGK (tahmini, kartlardan).' : 'Maaş tutarları bordro izni ister.'}>
              <div className="dj-table-wrap"><table className="dj-table">
                <thead><tr><th>İşletme / şube</th><th className="num">Personel</th>{payroll ? <><th className="num">Aylık maaş</th><th className="num">Resmi</th><th className="num">Elden</th><th className="num">SGK (aylık)</th><th className="num">Toplam maliyet</th><th className="num">{monthName(list.data.month)} ödenen</th></> : null}</tr></thead>
                <tbody>
                  {list.data.byBranch.map((b) => (
                    <tr key={`${b.businessId}-${b.branchId ?? ''}`}>
                      <td>{bizName(meta, b.businessId)}<div className="muted" style={{ fontSize: 12 }}>{b.branchId ? branchName(meta, b.branchId) : 'Merkez / şubesiz'}</div></td>
                      <td className="num">{b.headcount}</td>
                      {payroll ? <>
                        <td className="num"><Money value={b.monthlyPayroll} /></td>
                        {b.splitMissing === b.headcount ? (
                          <td className="num" colSpan={2}><span className="muted">Resmi/elden girilmedi</span></td>
                        ) : <>
                          <td className="num"><Money value={b.official} />{b.splitMissing ? <div className="muted" style={{ fontSize: 12 }}>{b.splitMissing} kişide ayrım yok</div> : null}</td>
                          <td className="num"><Money value={b.cash} /></td>
                        </>}
                        <td className="num">{b.sgkMissing === b.headcount ? <span className="muted">Girilmedi</span> : <><Money value={b.sgk} />{b.sgkMissing ? <div className="muted" style={{ fontSize: 12 }}>{b.sgkMissing} kişide girilmedi</div> : null}</>}</td>
                        <td className="num"><strong><Money value={b.totalCost} /></strong></td>
                        <td className="num"><Money value={b.paidThisMonth} />{b.unpaid ? <div style={{ fontSize: 12 }}><StatusBadge tone="warning">{b.unpaid} kişi ödenmedi</StatusBadge></div> : null}</td>
                      </> : null}
                    </tr>
                  ))}
                  {list.data.byBranch.length > 1 ? (
                    <tr className="dj-row-total">
                      <td>Toplam</td><td className="num">{list.data.totals.headcount}</td>
                      {payroll ? <>
                        <td className="num"><Money value={list.data.totals.monthlyPayroll} /></td>
                        <td className="num"><Money value={list.data.totals.official} /></td>
                        <td className="num"><Money value={list.data.totals.cash} /></td>
                        <td className="num"><Money value={list.data.totals.sgk} /></td>
                        <td className="num"><Money value={list.data.totals.totalCost} /></td>
                        <td className="num"><Money value={list.data.totals.paidThisMonth} /></td>
                      </> : null}
                    </tr>
                  ) : null}
                </tbody>
              </table></div>
              {payroll && (list.data.totals.splitMissing || list.data.totals.sgkMissing) ? (
                <p className="muted" style={{ fontSize: 12, margin: 'var(--dj-space-2) 0 0' }}>
                  {list.data.totals.splitMissing ? `${list.data.totals.splitMissing} personelin kartında resmi/elden ayrımı girilmedi (toplam ${tl(list.data.totals.unsplit ?? '0')}, resmi veya elden sütununa yazılmadı). ` : ''}
                  {list.data.totals.sgkMissing ? `${list.data.totals.sgkMissing} personelin SGK maliyeti girilmedi; toplam maliyet eksik olabilir.` : ''}
                </p>
              ) : null}
              <p style={{ margin: 'var(--dj-space-2) 0 0', fontSize: 'var(--dj-text-sm)' }}><Link href="/gider-basliklari">Ödenen SGK ve maaşları başlıklara göre görün</Link></p>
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
                          <td className="num"><Money value={e.monthlySalary ?? '0'} />{e.officialSalary ? <div className="muted" style={{ fontSize: 12 }}>resmi {tl(e.officialSalary)} · elden {tl(e.cashSalary ?? '0')}</div> : null}{e.sgkMonthly ? <div className="muted" style={{ fontSize: 12 }}>SGK {tl(e.sgkMonthly)}</div> : null}{Number(e.advanceBalance ?? 0) > 0 ? <div className="muted" style={{ fontSize: 12 }}>Açık avans <Money value={e.advanceBalance!} /></div> : null}</td>
                          <td>{e.paidThisMonth ? <><StatusBadge tone="good">Ödendi · {tl(e.paidThisMonth)}</StatusBadge>{e.paidSplit && Number(e.paidSplit.cash) > 0 ? <div className="muted" style={{ fontSize: 12 }}>resmi {tl(e.paidSplit.official)} · elden {tl(e.paidSplit.cash)}</div> : null}</> : e.active ? <StatusBadge tone="warning">Ödenmedi</StatusBadge> : <span className="muted">—</span>}{e.lastPayment ? <div className="muted" style={{ fontSize: 12 }}>Son ödeme {date(e.lastPayment.date)}</div> : null}</td>
                        </> : null}
                        <td>{payroll ? <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          {e.active && !e.paidThisMonth ? <Button size="sm" variant="primary" onClick={() => setPaying(e)}>Maaşı kaydet</Button> : null}
                          {e.active ? <Button size="sm" onClick={() => setAdvancing({ e, mode: 'ADVANCE' })}>Avans ver</Button> : null}
                          {Number(e.advanceBalance ?? 0) > 0 ? <Button size="sm" onClick={() => setAdvancing({ e, mode: 'REPAY' })}>Avans iadesi</Button> : null}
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
      <Dialog open={!!advancing} onClose={() => setAdvancing(null)} title={advancing ? `${advancing.mode === 'ADVANCE' ? 'Avans' : 'Avans iadesi'} · ${advancing.e.fullName}` : ''}>
        {advancing ? <AdvanceForm e={advancing.e} mode={advancing.mode} onDone={async () => { setAdvancing(null); await list.reload(); }} /> : null}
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
    monthlySalary: employee?.monthlySalary ? employee.monthlySalary.replace('.', ',') : '',
    officialSalary: employee?.officialSalary ? employee.officialSalary.replace('.', ',') : '', sgkMonthly: employee?.sgkMonthly ? employee.sgkMonthly.replace('.', ',') : '', startDate: employee?.startDate ?? '', endDate: employee?.endDate ?? '', note: employee?.note ?? '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useSubmit(async () => {
    if (employee) {
      await api(`/personel/${employee.id}`, { method: 'PUT', json: { branchId: f.branchId || null, fullName: f.fullName, title: f.title, monthlySalary: normalizeAmount(f.monthlySalary), officialSalary: f.officialSalary ? normalizeAmount(f.officialSalary) : null, sgkMonthly: f.sgkMonthly ? normalizeAmount(f.sgkMonthly) : null, startDate: f.startDate || null, endDate: f.endDate || null, note: f.note || null, ...(f.endDate ? {} : employee.active ? {} : { active: true }) } });
    } else {
      await api('/personel', { method: 'POST', json: { businessId: f.businessId, branchId: f.branchId || null, fullName: f.fullName, title: f.title, monthlySalary: normalizeAmount(f.monthlySalary), officialSalary: f.officialSalary ? normalizeAmount(f.officialSalary) : null, sgkMonthly: f.sgkMonthly ? normalizeAmount(f.sgkMonthly) : null, startDate: f.startDate || undefined, note: f.note || undefined } });
    }
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Ad soyad">{(id) => <input id={id} value={f.fullName} onChange={(e) => set('fullName', e.target.value)} required minLength={3} maxLength={120} autoComplete="off" />}</Field>
      <Field label="Unvan" hint="ör. Barista, Otopark görevlisi">{(id) => <input id={id} value={f.title} onChange={(e) => set('title', e.target.value)} required minLength={2} maxLength={60} />}</Field>
      {!employee ? <Field label="İşletme" hint="Maaşı bu işletme öder">{(id) => <select id={id} value={f.businessId} onChange={(e) => setF((x) => ({ ...x, businessId: e.target.value, branchId: '' }))}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} /></select>}</Field> : <p className="muted" style={{ margin: 0 }}>İşletme: {bizName(meta, employee.businessId)} (değiştirilemez)</p>}
      <Field label="Şube" optional hint="Boşsa merkez / şubesiz">{(id) => <SearchSelect id={id} label="Şube" value={f.branchId} onChange={(v) => set('branchId', v)} placeholder="Şubesiz" options={meta.branches.filter((b) => b.businessId === f.businessId).map((b) => ({ id: b.id, name: b.name }))} />}</Field>
      <Field label="Aylık net maaş" hint="Personele ödenen toplam (resmi + elden)">{(id) => <MoneyInput id={id} value={f.monthlySalary} onChange={(v) => set('monthlySalary', v)} required />}</Field>
      <Field label="Resmi (bordrolu) kısım" optional hint={f.officialSalary && f.monthlySalary ? `Elden: ${tl(Math.max(0, Number(normalizeAmount(f.monthlySalary)) - Number(normalizeAmount(f.officialSalary))).toFixed(2))}` : 'Boşsa ayrım yapılmaz'}>{(id) => <MoneyInput id={id} value={f.officialSalary} onChange={(v) => set('officialSalary', v)} />}</Field>
      <Field label="Aylık SGK işveren maliyeti" optional hint="Bordrodan; sistem hesaplamaz">{(id) => <MoneyInput id={id} value={f.sgkMonthly} onChange={(v) => set('sgkMonthly', v)} />}</Field>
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
  const [deduction, setDeduction] = useState('');
  const accounts = meta.accounts.filter((a) => a.businessId === e.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const [accountId, setAccount] = useState(accounts.length === 1 ? accounts[0].id : (accounts.find((a) => a.kind === 'BANK')?.id ?? ''));
  const [cashAmount, setCashAmount] = useState(e.cashSalary && Number(e.cashSalary) > 0 ? e.cashSalary.replace('.', ',') : '');
  const [cashAccountId, setCashAccount] = useState(accounts.find((a) => a.kind === 'CASH')?.id ?? '');
  const open = Number(e.advanceBalance ?? 0);
  const net = Number(normalizeAmount(amount) || 0) - Number(normalizeAmount(deduction) || 0);
  const cashNum = Number(normalizeAmount(cashAmount) || 0);
  const official = net - cashNum;
  const save = useSubmit(async () => {
    await api(`/personel/${e.id}/maas`, { method: 'POST', json: { period, date: d, amount: normalizeAmount(amount), deduction: deduction ? normalizeAmount(deduction) : undefined, accountId, cashAmount: cashNum > 0 ? normalizeAmount(cashAmount) : undefined, cashAccountId: cashNum > 0 ? cashAccountId : undefined, idempotencyKey: key } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(ev: FormEvent) => { ev.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{monthName(period)} maaşı · {bizName(meta, e.businessId)}{e.branchId ? ` · ${branchName(meta, e.branchId)}` : ''}. Gider “Personel maaşı” kalemine ve personelin şubesine yazılır.</p>
      <Field label="Maaş tutarı" hint="Gidere bu tutar yazılır">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      {open > 0 ? (
        <Field label="Avans kesintisi" optional hint={`Açık avans ${tl(e.advanceBalance!)}. Kesinti gideri değiştirmez, ödenen tutarı azaltır.`}>{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <MoneyInput id={id} value={deduction} onChange={setDeduction} />
            <Button size="sm" type="button" onClick={() => setDeduction(String(Math.min(open, Number(normalizeAmount(amount) || 0))).replace('.', ','))}>Tamamını kes</Button>
          </div>
        )}</Field>
      ) : null}
      <Field label="Ödeme tarihi">{(id) => <input id={id} type="date" value={d} onChange={(ev) => setDate(ev.target.value)} required />}</Field>
      <Field label="Elden ödenen" optional hint={e.cashSalary ? `Kartta elden ${tl(e.cashSalary)}` : 'Boşsa tamamı resmi ödenir'}>{(id) => <MoneyInput id={id} value={cashAmount} onChange={setCashAmount} />}</Field>
      {cashNum > 0 ? <Field label="Elden ödenen hangi kasadan">{(id) => <SearchSelect id={id} label="Kasa" value={cashAccountId} onChange={setCashAccount} placeholder="Kasa seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field> : null}
      {official > 0 ? <Field label={cashNum > 0 ? 'Resmi kısmın ödendiği hesap' : 'Ödenen hesap'} hint="Yalnız personelin işletmesinin hesapları">{(id) => <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field> : null}
      <p style={{ gridColumn: '1 / -1', margin: 0 }}>
        Ödenecek net <strong><Money value={net.toFixed(2)} /></strong>{cashNum > 0 ? <> · resmi <Money value={Math.max(0, official).toFixed(2)} /> · elden <Money value={cashNum.toFixed(2)} /></> : null}
      </p>
      {official < 0 ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Elden kısım fazla">Elden ödenen tutar net maaştan büyük olamaz.</Alert></div> : null}
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount || !d || official < 0 || (official > 0 && !accountId) || (cashNum > 0 && !cashAccountId)}>Maaşı kaydet</Button></div>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 12 }}>Kayıt sonrası <Link href="/hareketler">Gelir ve gider</Link> listesinde görünür.</p>
    </form>
  );
}

function AdvanceForm({ e, mode, onDone }: { e: Employee; mode: 'ADVANCE' | 'REPAY'; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [key] = useState(newKey());
  const [amount, setAmount] = useState(mode === 'REPAY' ? (e.advanceBalance ?? '').replace('.', ',') : '');
  const [d, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [accountId, setAccount] = useState('');
  const [memo, setMemo] = useState('');
  const accounts = meta.accounts.filter((a) => a.businessId === e.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const save = useSubmit(async () => {
    await api(`/personel/${e.id}/${mode === 'ADVANCE' ? 'avans' : 'avans-iade'}`, { method: 'POST', json: { date: d, amount: normalizeAmount(amount), accountId, memo: memo || undefined, idempotencyKey: key } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(ev: FormEvent) => { ev.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>
        {mode === 'ADVANCE'
          ? 'Avans gider değildir; personelden alacak olarak izlenir ve sonraki maaştan kesilebilir.'
          : `Personelin nakit olarak geri ödediği avans. Gelir yazılmaz. Açık avans ${tl(e.advanceBalance ?? '0')}.`}
      </p>
      <Field label={mode === 'ADVANCE' ? 'Avans tutarı' : 'İade tutarı'}>{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Tarih">{(id) => <input id={id} type="date" value={d} onChange={(ev) => setDate(ev.target.value)} required />}</Field>
      <Field label={mode === 'ADVANCE' ? 'Ödenen hesap' : 'Giren hesap'} hint="Yalnız personelin işletmesinin hesapları">{(id) => <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={memo} maxLength={200} onChange={(ev) => setMemo(ev.target.value)} />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount || !accountId || !d}>{mode === 'ADVANCE' ? 'Avansı kaydet' : 'İadeyi kaydet'}</Button></div>
    </form>
  );
}
