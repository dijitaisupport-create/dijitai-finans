'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, monthName, tl } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SearchSelect, SelectOptions, StatusBadge, Tone, useConfirm } from '@/components/ui';
import { DocumentsCard } from '@/components/documents';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

type RStatus = 'NOT_ACCRUED' | 'NOT_ACCRUED_LATE' | 'UNPAID' | 'UNPAID_LATE' | 'PARTIAL' | 'PARTIAL_LATE' | 'PAID';
interface Received {
  leaseId: string; businessId: string; property: string; lesseeName: string; counterpartyId: string | null; monthlyRent: string; dueDate: string; status: RStatus; active: boolean; endDate: string | null;
  accrual: { journalId: string; amount: string; remaining: string } | null; collectedThisMonth: string; outstanding: string; overdue: string; oldestOverdueDays: number | null;
}
interface Paid { cardId: string; name: string; businessId: string; branchId: string | null; counterparty: string | null; amount: string | null; amountMode: 'FIXED' | 'ESTIMATED'; dueDate: string; endMonth: string | null; status: 'RECORDED' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING'; recorded: { journalId: string; amount: string } | null }
interface Overview { month: string; today: string; received: Received[]; paid: Paid[]; totals: { expected: string; accrued: string; notAccrued: number; collectedThisMonth: string; outstanding: string; overdue: string; paidExpected: string; paidRecorded: string; paidOpen: number } }
interface Lease { id: string; businessId: string; activityId: string; property: string; lesseeName: string; counterpartyId: string | null; counterparty: string | null; monthlyRent: string; dueDay: number; startDate: string; endDate: string | null; active: boolean; note: string | null; outstanding: string }

const R_STATUS: Record<RStatus, { tone: Tone; label: string }> = {
  NOT_ACCRUED: { tone: 'neutral', label: 'Tahakkuk edilmedi' },
  NOT_ACCRUED_LATE: { tone: 'warning', label: 'Tahakkuk edilmedi, vade geçti' },
  UNPAID: { tone: 'neutral', label: 'Tahsilat bekleniyor' },
  UNPAID_LATE: { tone: 'critical', label: 'Ödenmedi, gecikmede' },
  PARTIAL: { tone: 'warning', label: 'Kısmi ödendi' },
  PARTIAL_LATE: { tone: 'critical', label: 'Kısmi ödendi, gecikmede' },
  PAID: { tone: 'good', label: 'Tahsil edildi' },
};
const P_STATUS: Record<Paid['status'], { tone: Tone; label: string }> = {
  RECORDED: { tone: 'good', label: 'Kaydedildi' },
  OVERDUE: { tone: 'critical', label: 'Vadesi geçti' },
  DUE_SOON: { tone: 'warning', label: '7 gün içinde' },
  UPCOMING: { tone: 'neutral', label: 'İleride' },
};
const shiftMonth = (m: string, d: number) => {
  const [y, mm] = m.split('-').map(Number);
  const i = y * 12 + mm - 1 + d;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};

export default function LeasesPage() {
  const meta = useMeta();
  const [month, setMonth] = useState('');
  const [businessId, setBusiness] = useState('');
  const qs = new URLSearchParams();
  if (month) qs.set('month', month);
  if (businessId) qs.set('businessId', businessId);
  const ov = useApi<Overview>(`/kiralar${qs.size ? `?${qs}` : ''}`);
  const leases = useApi<Lease[]>('/kira-sozlesmeleri');
  const [collecting, setCollecting] = useState<Received | null>(null);
  const [editing, setEditing] = useState<Lease | 'new' | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const isAdmin = meta.role === 'CENTER_ADMIN';
  const reloadAll = async () => { await Promise.all([ov.reload(), leases.reload()]); };
  const accrue = useSubmit(async (r: Received) => {
    await api(`/kiralar/${r.leaseId}/tahakkuk`, { method: 'POST', json: { period: ov.data!.month, idempotencyKey: newKey() } });
    await reloadAll();
  });
  const bulk = useSubmit(async () => {
    await api('/kiralar/toplu-tahakkuk', { method: 'POST', json: { period: ov.data!.month, businessId: businessId || undefined, idempotencyKey: newKey() } });
    await reloadAll();
  });
  const m = ov.data?.month ?? month;
  const visibleLeases = (leases.data ?? []).filter((l) => !businessId || l.businessId === businessId);
  return (
    <>
      <PageHeader title="Kiralar" description="Kiraya verdiğiniz yerlerden alınan kiralar ve şubeler için ödediğiniz işyeri kiraları. Her ay hangi kiranın tahakkuk ettiği, tahsil edildiği veya geciktiği burada görünür." actions={isAdmin ? <Button variant="primary" onClick={() => setEditing('new')}>Kira sözleşmesi ekle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li><strong>Tahakkuk</strong> ayın kira gelirini ve kiracının borcunu yazar; para girmese de gelir o aya aittir. Ay başında “Bu ayın kiralarını tahakkuk ettir” ile hepsini birden yazabilirsiniz. Aynı ay ikinci kez yazılmaz.</li>
          <li><strong>Tahsilat</strong> bankaya veya kasaya giren parayı yazar ve kiracının borcunu kapatır; ikinci gelir oluşturmaz. Kısmi ödeme girilebilir, en eski açık kira önce kapanır.</li>
          <li>Ödediğiniz işyeri kiraları masraf kartlarından gelir. Kart eklemek ve ödemeyi kaydetmek için <Link href="/masraf-kartlari">Masraf kartları</Link> ekranını kullanın.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki ay" onClick={() => m && setMonth(shiftMonth(m, -1))}>‹</Button>
            <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} style={{ maxWidth: 180 }} />
            <Button size="sm" type="button" aria-label="Sonraki ay" onClick={() => m && setMonth(shiftMonth(m, 1))}>›</Button>
          </div>
        )}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      <ErrorState error={ov.error} onRetry={ov.reload} />
      {ov.loading && !ov.data ? <Loading /> : null}
      {ov.data ? (
        <div className="stack">
          <div className="grid-kpi">
            <div className="dj-kpi"><div className="dj-kpi-label">{monthName(ov.data.month)} kira geliri (tahakkuk)</div><div className="dj-kpi-value"><Money value={ov.data.totals.accrued} /></div><div className="muted" style={{ fontSize: 12 }}>Sözleşmelere göre beklenen {tl(ov.data.totals.expected)}{ov.data.totals.notAccrued ? ` · ${ov.data.totals.notAccrued} sözleşme tahakkuk bekliyor` : ''}</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Bu ay tahsil edilen</div><div className="dj-kpi-value"><Money value={ov.data.totals.collectedThisMonth} /></div><div className="muted" style={{ fontSize: 12 }}>Kasaya/bankaya giren kira</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Kiracılardan açık alacak</div><div className="dj-kpi-value"><Money value={ov.data.totals.outstanding} /></div><div className="muted" style={{ fontSize: 12 }}>Anlık bakiye · gecikmede {tl(ov.data.totals.overdue)}</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Ödediğimiz kiralar</div><div className="dj-kpi-value"><Money value={ov.data.totals.paidRecorded} /></div><div className="muted" style={{ fontSize: 12 }}>{ov.data.totals.paidOpen ? `${ov.data.totals.paidOpen} kira henüz kaydedilmedi` : 'Bu ayın tümü kaydedildi'}</div></div>
          </div>

          <Card
            title={`Aldığımız kiralar · ${monthName(ov.data.month)}`}
            actions={ov.data.totals.notAccrued ? <Button variant="primary" busy={bulk.busy} onClick={async () => {
              if (await confirm({ title: 'Ayın kiralarını tahakkuk ettir', confirmLabel: `${ov.data!.totals.notAccrued} kirayı tahakkuk ettir`, message: <p style={{ margin: 0 }}>{monthName(ov.data!.month)} için tahakkuk edilmemiş {ov.data!.totals.notAccrued} sözleşmenin kirası sözleşme tutarıyla gelir ve kiracı alacağı olarak yazılır. Zaten yazılmış olanlar atlanır.</p>, undo: 'Yanlış tutar olursa kaydı ters çevirip doğru tutarla yeniden girebilirsiniz.' })) void bulk.run();
            }}>Bu ayın kiralarını tahakkuk ettir ({ov.data.totals.notAccrued})</Button> : undefined}
          >
            <ErrorState error={bulk.error ?? accrue.error} />
            {!ov.data.received.length ? (
              <EmptyState title="Bu ay geçerli kira sözleşmesi yok" reason={leases.data?.length ? 'Sözleşmelerin başlangıç/bitiş tarihleri bu aya denk gelmiyor ya da sözleşmeler pasif.' : 'Kiraya verdiğiniz dükkân, ofis veya alanlar için sözleşme ekleyin; her ayın kirası burada izlenir.'} action={isAdmin ? <Button variant="primary" onClick={() => setEditing('new')}>Kira sözleşmesi ekle</Button> : undefined} />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Kiracı / taşınmaz</th><th>Vade</th><th>Durum</th><th className="num">Bu ayın kirası</th><th className="num">Bu ay tahsil</th><th className="num">Toplam açık</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {ov.data.received.map((r) => (
                      <tr key={r.leaseId}>
                        <td><strong>{r.lesseeName}</strong><div className="muted" style={{ fontSize: 12 }}>{r.property} · {bizName(meta, r.businessId)}</div></td>
                        <td>{date(r.dueDate)}</td>
                        <td><StatusBadge tone={R_STATUS[r.status].tone}>{R_STATUS[r.status].label}</StatusBadge></td>
                        <td className="num">{r.accrual ? <Link href={`/hareketler/${r.accrual.journalId}`}><Money value={r.accrual.amount} /></Link> : <span className="muted">{tl(r.monthlyRent)} (sözleşme)</span>}</td>
                        <td className="num"><Money value={r.collectedThisMonth} /></td>
                        <td className="num"><Money value={r.outstanding} />{Number(r.overdue) > 0 ? <div style={{ fontSize: 12 }}><StatusBadge tone="critical">{tl(r.overdue)} gecikmede{r.oldestOverdueDays ? ` · ${r.oldestOverdueDays} gün` : ''}</StatusBadge></div> : null}</td>
                        <td><div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          {!r.accrual && r.active ? <Button size="sm" busy={accrue.busy} onClick={() => void accrue.run(r)}>Tahakkuk ettir</Button> : null}
                          {Number(r.outstanding) > 0 ? <Button size="sm" variant={r.status.endsWith('LATE') ? 'primary' : 'secondary'} onClick={() => setCollecting(r)}>Tahsilat gir</Button> : null}
                        </div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`Ödediğimiz kiralar · ${monthName(ov.data.month)}`} subtitle="“İşyeri kirası (ödenen)” kalemindeki masraf kartları" actions={<Link className="dj-btn" href="/masraf-kartlari">Masraf kartlarına git</Link>}>
            {!ov.data.paid.length ? (
              <EmptyState title="Bu ay ödenecek işyeri kirası kartı yok" reason="Şubelerin ödediği kiralar için “İşyeri kirası (ödenen)” kalemiyle sabit tutarlı masraf kartı ekleyin." action={<Link className="dj-btn" data-variant="primary" href="/masraf-kartlari">Masraf kartı ekle</Link>} />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Kart</th><th>Vade</th><th>Durum</th><th className="num">Sözleşme tutarı</th><th className="num">Kaydedilen</th></tr></thead>
                  <tbody>
                    {ov.data.paid.map((p) => (
                      <tr key={p.cardId}>
                        <td><strong>{p.name}</strong><div className="muted" style={{ fontSize: 12 }}>{bizName(meta, p.businessId)}{p.branchId ? ` · ${branchName(meta, p.branchId)}` : ''}{p.counterparty ? ` · ${p.counterparty}` : ''}{p.endMonth ? ` · bitiş ${p.endMonth}` : ''}</div></td>
                        <td>{date(p.dueDate)}</td>
                        <td><StatusBadge tone={P_STATUS[p.status].tone}>{P_STATUS[p.status].label}</StatusBadge></td>
                        <td className="num">{p.amount ? <Money value={p.amount} /> : <span className="muted">Değişken</span>}</td>
                        <td className="num">{p.recorded ? <Link href={`/hareketler/${p.recorded.journalId}`}><Money value={p.recorded.amount} /></Link> : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}

      <Card title="Kira sözleşmeleri" subtitle="Sözleşme silinmez; biten sözleşmeye bitiş tarihi girin veya pasife alın. Kira değişikliği yalnız sonraki tahakkukları etkiler.">
        <ErrorState error={leases.error} onRetry={leases.reload} />
        {leases.data && !visibleLeases.length ? <EmptyState title="Henüz kira sözleşmesi yok" reason="Kiraya verdiğiniz bir yer varsa sözleşmesini ekleyin." /> : null}
        {visibleLeases.length ? (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Kiracı / taşınmaz</th><th>Süre</th><th className="num">Aylık kira</th><th className="num">Açık alacak</th><th><span className="sr-only">İşlem</span></th></tr></thead>
              <tbody>
                {visibleLeases.map((l) => (
                  <tr key={l.id}>
                    <td><strong>{l.lesseeName}</strong> {!l.active ? <StatusBadge tone="neutral">Pasif</StatusBadge> : null}<div className="muted" style={{ fontSize: 12 }}>{l.property} · {bizName(meta, l.businessId)}{l.counterparty ? ` · cari: ${l.counterparty}` : ' · cari bağlı değil'}</div></td>
                    <td>{date(l.startDate)} – {l.endDate ? date(l.endDate) : 'süresiz'}<div className="muted" style={{ fontSize: 12 }}>Her ayın {l.dueDay}&apos;i</div></td>
                    <td className="num"><Money value={l.monthlyRent} /></td>
                    <td className="num"><Money value={l.outstanding} /></td>
                    <td>{isAdmin ? <Button size="sm" onClick={() => setEditing(l)}>Sözleşmeyi düzenle</Button> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>

      <Dialog open={!!collecting} onClose={() => setCollecting(null)} title={collecting ? `Kira tahsilatı · ${collecting.lesseeName}` : ''}>
        {collecting ? <CollectForm row={collecting} today={ov.data?.today ?? ''} onDone={async () => { setCollecting(null); await reloadAll(); }} /> : null}
      </Dialog>
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Kira sözleşmesi ekle' : 'Kira sözleşmesini düzenle'}>
        {editing ? <LeaseForm lease={editing === 'new' ? null : editing} onDone={async () => { setEditing(null); await reloadAll(); }} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

function CollectForm({ row, today, onDone }: { row: Received; today: string; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [key] = useState(newKey());
  const [amount, setAmount] = useState(row.outstanding.replace('.', ','));
  const [d, setDate] = useState(today);
  const [accountId, setAccount] = useState('');
  const [memo, setMemo] = useState('');
  const accounts = meta.accounts.filter((a) => a.businessId === row.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const save = useSubmit(async () => {
    await api(`/kiralar/${row.leaseId}/tahsilat`, { method: 'POST', json: { date: d, amount: normalizeAmount(amount), accountId, idempotencyKey: key, memo: memo || undefined } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{row.property} · açık alacak {tl(row.outstanding)}. Kısmi ödeme girebilirsiniz; en eski açık kira önce kapanır.</p>
      <Field label="Tahsil edilen tutar">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Tahsilat tarihi">{(id) => <input id={id} type="date" value={d} onChange={(e) => setDate(e.target.value)} required />}</Field>
      <Field label="Giren hesap">{(id) => <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field>
      <Field label="Açıklama" optional>{(id) => <input id={id} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} placeholder="ör. dekont no" />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount || !accountId || !d}>Tahsilatı kaydet</Button></div>
    </form>
  );
}

function LeaseForm({ lease, onDone }: { lease: Lease | null; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const cps = useApi<{ items: { id: string; name: string; kind: string; active: boolean }[] }>('/cariler');
  const rental = meta.activities.find((a) => a.code === 'RENTAL') ?? meta.activities[0];
  const [f, setF] = useState({
    businessId: lease?.businessId ?? meta.businesses[0]?.id ?? '', propertyName: lease?.property ?? '', lesseeName: lease?.lesseeName ?? '', counterpartyId: lease?.counterpartyId ?? '',
    activityId: lease?.activityId ?? rental?.id ?? '', monthlyRent: lease ? lease.monthlyRent.replace('.', ',') : '', dueDay: String(lease?.dueDay ?? 5),
    startDate: lease?.startDate ?? '', endDate: lease?.endDate ?? '', note: lease?.note ?? '', active: lease?.active ?? true,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useSubmit(async () => {
    if (lease) {
      await api(`/kira-sozlesmeleri/${lease.id}`, { method: 'PUT', json: { propertyName: f.propertyName, lesseeName: f.lesseeName, monthlyRent: normalizeAmount(f.monthlyRent), dueDay: Number(f.dueDay), endDate: f.endDate || null, counterpartyId: f.counterpartyId || null, note: f.note || null, active: f.active } });
    } else {
      await api('/kira-sozlesmeleri', { method: 'POST', json: { businessId: f.businessId, propertyName: f.propertyName, lesseeName: f.lesseeName, activityId: f.activityId, monthlyRent: normalizeAmount(f.monthlyRent), dueDay: Number(f.dueDay), startDate: f.startDate, endDate: f.endDate || undefined, counterpartyId: f.counterpartyId || undefined, note: f.note || undefined } });
    }
    await onDone();
  });
  return (
    <>
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      {!lease ? <Field label="İşletme" hint="Kiraya veren işletme">{(id) => <select id={id} value={f.businessId} onChange={(e) => set('businessId', e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} /></select>}</Field> : null}
      <Field label="Taşınmaz" hint="ör. Çarşı üst kat dükkân">{(id) => <input id={id} value={f.propertyName} onChange={(e) => set('propertyName', e.target.value)} required minLength={2} maxLength={120} />}</Field>
      <Field label="Kiracı">{(id) => <input id={id} value={f.lesseeName} onChange={(e) => set('lesseeName', e.target.value)} required minLength={2} maxLength={120} />}</Field>
      <Field label="Kiracı carisi" optional hint={lease ? 'Kiracının borcu bu cariye yazılır' : 'Boşsa kiracı adıyla müşteri carisi açılır veya aynı adlı cari bağlanır'}>{(id) => <SearchSelect id={id} label="Cari" value={f.counterpartyId} onChange={(v) => set('counterpartyId', v)} placeholder={lease ? 'Bağlı değil' : 'Kendiliğinden'} options={(cps.data?.items ?? []).filter((c) => c.active && c.kind !== 'SUPPLIER').map((c) => ({ id: c.id, name: c.name }))} />}</Field>
      {!lease ? <Field label="Faaliyet">{(id) => <select id={id} value={f.activityId} onChange={(e) => set('activityId', e.target.value)}><SelectOptions items={meta.activities.map((a) => ({ id: a.id, name: a.name }))} /></select>}</Field> : null}
      <Field label="Aylık kira (KDV hariç)" hint={lease ? 'Değişiklik yalnız sonraki aylara uygulanır' : undefined}>{(id) => <MoneyInput id={id} value={f.monthlyRent} onChange={(v) => set('monthlyRent', v)} required />}</Field>
      <Field label="Ödeme günü" hint="1–28">{(id) => <input id={id} inputMode="numeric" value={f.dueDay} onChange={(e) => set('dueDay', e.target.value.replace(/\D/g, '').slice(0, 2))} required />}</Field>
      {!lease ? <Field label="Başlangıç tarihi">{(id) => <input id={id} type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} required />}</Field> : null}
      <Field label="Bitiş tarihi" optional hint="Boşsa süresiz">{(id) => <input id={id} type="date" min={f.startDate || undefined} value={f.endDate} onChange={(e) => set('endDate', e.target.value)} />}</Field>
      <Field label="Not" optional>{(id) => <input id={id} value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={300} placeholder="ör. artış dönemi, depozito" />}</Field>
      {lease ? <label style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Sözleşme etkin (pasif sözleşmeye yeni tahakkuk girilmez)</label> : null}
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Sözleşme kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!f.propertyName.trim() || !f.lesseeName.trim() || !f.monthlyRent || !f.dueDay || (!lease && !f.startDate)}>{lease ? 'Değişiklikleri kaydet' : 'Sözleşmeyi kaydet'}</Button></div>
    </form>
    {lease ? <div style={{ marginTop: 16 }}><DocumentsCard target={{ leaseId: lease.id }} defaultKind="CONTRACT" /></div> : null}
    </>
  );
}
