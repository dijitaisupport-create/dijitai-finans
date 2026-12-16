'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime, monthName, tl } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, SelectOptions, StatusBadge } from '@/components/ui';
import { DocumentsCard } from '@/components/documents';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

const CHANNEL: Record<string, string> = { BANK: 'Banka', CASH: 'Elden', MIXED: 'Banka + elden' };

interface HistoryRow { id: string; effectiveFrom: string; monthlySalary: string; officialSalary: string | null; grossSalary: string | null; bonusMonthly: string | null; mealAllowance: string | null; transportAllowance: string | null; sgkEmployee: string | null; sgkEmployer: string | null; payChannel: string | null; reason: string | null; changedBy: string | null; createdAt: string }

/** Maaş değişiklik geçmişi (yalnız bordro izni) */
export function PayHistory({ employeeId }: { employeeId: string }) {
  const h = useApi<{ items: HistoryRow[] }>(`/personel/${employeeId}/maas-gecmisi`);
  if (h.error) return <ErrorState error={h.error} onRetry={h.reload} />;
  if (!h.data) return <Loading />;
  if (!h.data.items.length) return <EmptyState title="Geçmiş yok" reason="Maaş alanlarında değişiklik yapıldığında burada listelenir." />;
  return (
    <div className="dj-table-wrap">
      <table className="dj-table">
        <caption className="sr-only">Maaş değişiklik geçmişi</caption>
        <thead><tr><th>Geçerli</th><th className="num">Net</th><th className="num">Brüt</th><th className="num">Ek ödemeler</th><th className="num">SGK işçi / işveren</th><th>Neden</th></tr></thead>
        <tbody>
          {h.data.items.map((r) => (
            <tr key={r.id}>
              <td>{date(r.effectiveFrom)}<div className="muted" style={{ fontSize: 12 }}>{r.changedBy ?? '—'} · {dateTime(r.createdAt)}</div></td>
              <td className="num"><Money value={r.monthlySalary} />{r.officialSalary ? <div className="muted" style={{ fontSize: 12 }}>resmi {tl(r.officialSalary)}</div> : null}</td>
              <td className="num">{r.grossSalary ? <Money value={r.grossSalary} /> : <span className="muted">—</span>}</td>
              <td className="num">{[r.bonusMonthly, r.mealAllowance, r.transportAllowance].some(Boolean) ? <Money value={(Number(r.bonusMonthly ?? 0) + Number(r.mealAllowance ?? 0) + Number(r.transportAllowance ?? 0)).toFixed(2)} /> : <span className="muted">—</span>}</td>
              <td className="num">{r.sgkEmployee || r.sgkEmployer ? `${tl(r.sgkEmployee ?? '0')} / ${tl(r.sgkEmployer ?? '0')}` : <span className="muted">—</span>}</td>
              <td>{r.reason ?? <span className="muted">—</span>}{r.payChannel ? <div className="muted" style={{ fontSize: 12 }}>{CHANNEL[r.payChannel]}</div> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface SgkPeriod { journalId: string; period: string; date: string; dueDate: string | null; employeeShare: string; employerShare: string; accrued: string; paid: string; remaining: string; overdue: boolean }
interface SgkRow { businessId: string; name: string; period: SgkPeriod | null; fromCards: { employee: string; employer: string; missing: number; headcount: number }; remainingTotal: string; history: SgkPeriod[] }
interface SgkData { month: string; counterpartyId: string | null; items: SgkRow[]; totals: { accrued: string; paid: string; remaining: string } }

/** SGK: dönem tahakkuku (işçi + işveren), kuruma ödenen ve kalan borç; işletme bazında ayrı */
export function SgkSection({ month }: { month: string }) {
  const d = useApi<SgkData>(`/personel/sgk?month=${month}`);
  const [form, setForm] = useState<SgkRow | null>(null);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  return (
    <Card title={`SGK · ${monthName(month)}`} subtitle="Tahakkuk bordrodaki işçi ve işveren paylarıdır (elle girilir, oran hesaplanmaz). Kuruma ödeme SGK carisinden kaydedilir; ödemeler en eski borçtan düşülür.">
      <div className="grid-kpi" style={{ marginBottom: 12 }}>
        <div className="dj-kpi"><div className="dj-kpi-label">Bu dönem tahakkuk</div><div className="dj-kpi-value"><Money value={d.data.totals.accrued} /></div></div>
        <div className="dj-kpi"><div className="dj-kpi-label">Bu döneme ödenen</div><div className="dj-kpi-value"><Money value={d.data.totals.paid} /></div></div>
        <div className="dj-kpi"><div className="dj-kpi-label">Toplam kalan SGK borcu</div><div className="dj-kpi-value"><Money value={d.data.totals.remaining} /></div><div className="muted" style={{ fontSize: 12 }}>Tüm dönemler</div></div>
      </div>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <caption className="sr-only">İşletmelere göre SGK tahakkuku, ödenen ve kalan</caption>
          <thead><tr><th>İşletme</th><th className="num">İşçi payı</th><th className="num">İşveren payı</th><th className="num">Tahakkuk</th><th className="num">Ödenen</th><th className="num">Kalan</th><th className="num">Kartlara göre</th><th><span className="sr-only">İşlem</span></th></tr></thead>
          <tbody>
            {d.data.items.map((r) => (
              <tr key={r.businessId}>
                <td>{r.name}{Number(r.remainingTotal) > 0 && (!r.period || r.remainingTotal !== r.period.remaining) ? <div className="muted" style={{ fontSize: 12 }}>Tüm dönemler kalan {tl(r.remainingTotal)}</div> : null}</td>
                {r.period ? <>
                  <td className="num"><Money value={r.period.employeeShare} /></td>
                  <td className="num"><Money value={r.period.employerShare} /></td>
                  <td className="num"><strong><Money value={r.period.accrued} /></strong></td>
                  <td className="num"><Money value={r.period.paid} /></td>
                  <td className="num"><Money value={r.period.remaining} />{r.period.dueDate ? <div style={{ fontSize: 12 }}>{r.period.overdue ? <StatusBadge tone="critical">Vade {date(r.period.dueDate)} geçti</StatusBadge> : <span className="muted">vade {date(r.period.dueDate)}</span>}</div> : null}</td>
                </> : <td colSpan={5}><span className="muted">Bu dönem tahakkuk girilmedi</span></td>}
                <td className="num">{r.fromCards.headcount ? <>{tl((Number(r.fromCards.employee) + Number(r.fromCards.employer)).toFixed(2))}{r.fromCards.missing ? <div className="muted" style={{ fontSize: 12 }}>{r.fromCards.missing}/{r.fromCards.headcount} kartta eksik</div> : null}</> : <span className="muted">—</span>}</td>
                <td>{!r.period ? <Button size="sm" variant="primary" onClick={() => setForm(r)}>Tahakkuk gir</Button> : Number(r.period.remaining) > 0 && d.data!.counterpartyId ? <Link className="dj-btn" data-size="sm" href={`/cariler/${d.data!.counterpartyId}`}>Kuruma ödeme kaydet</Link> : <StatusBadge tone="good">Ödendi</StatusBadge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Dialog open={!!form} onClose={() => setForm(null)} title={form ? `SGK tahakkuku · ${form.name}` : ''}>
        {form ? <SgkForm row={form} month={month} onDone={async () => { setForm(null); await d.reload(); }} /> : null}
      </Dialog>
    </Card>
  );
}

function SgkForm({ row, month, onDone }: { row: SgkRow; month: string; onDone: () => Promise<void> }) {
  const [key] = useState(newKey());
  const [y, m] = month.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const [emp, setEmp] = useState(Number(row.fromCards.employee) ? row.fromCards.employee.replace('.', ',') : '');
  const [er, setEr] = useState(Number(row.fromCards.employer) ? row.fromCards.employer.replace('.', ',') : '');
  const [dt, setDate] = useState(monthEnd);
  const [due, setDue] = useState('');
  const save = useSubmit(async () => {
    await api('/personel/sgk-tahakkuk', { method: 'POST', json: { businessId: row.businessId, period: month, employeeShare: normalizeAmount(emp || '0'), employerShare: normalizeAmount(er || '0'), date: dt, dueDate: due, idempotencyKey: key } });
    await onDone();
  });
  const total = Number(normalizeAmount(emp || '0')) + Number(normalizeAmount(er || '0'));
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{monthName(month)} bordrosundaki SGK tutarlarını girin. {Number(row.fromCards.employee) + Number(row.fromCards.employer) > 0 ? 'Tutarlar personel kartlarından önerildi; bordroyla kontrol edin.' : ''}</p>
      <Field label="İşçi payı" hint="Bordrodan">{(id) => <MoneyInput id={id} value={emp} onChange={setEmp} />}</Field>
      <Field label="İşveren payı" hint="Bordrodan">{(id) => <MoneyInput id={id} value={er} onChange={setEr} />}</Field>
      <Field label="Tahakkuk tarihi">{(id) => <input id={id} type="date" value={dt} onChange={(e) => setDate(e.target.value)} required />}</Field>
      <Field label="Son ödeme tarihi" hint="Tahakkuk fişindeki tarih">{(id) => <input id={id} type="date" min={dt} value={due} onChange={(e) => setDue(e.target.value)} required />}</Field>
      <p style={{ gridColumn: '1 / -1', margin: 0 }}>SGK&apos;ya borç: <strong><Money value={total.toFixed(2)} /></strong>. Gider “SGK işçi payı” ve “SGK işveren primi” kalemlerine bir kez yazılır.</p>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={total <= 0 || !due}>Tahakkuku kaydet</Button></div>
    </form>
  );
}

interface Handover { journalId: string; employeeId: string; fullName: string; businessId: string; branchId: string | null; date: string; amount: string; account: string; hasDocument: boolean; issues: string[]; review: { status: 'APPROVED' | 'NEEDS_FIX'; note: string; by: string; at: string } | null }
interface HandoverData { month: string; canReview: boolean; items: Handover[]; summary: { count: number; amount: string; withIssues: number; unreviewed: number } }

/** Elden maaş teslimleri: belge, tutar uyumu ve yetkili incelemesi */
export function CashHandoverSection({ month }: { month: string }) {
  const meta = useMeta();
  const d = useApi<HandoverData>(`/personel/elden-teslimler?month=${month}`);
  const [open, setOpen] = useState<Handover | null>(null);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  const s = d.data.summary;
  return (
    <Card title={`Elden maaş teslimleri · ${monthName(month)}`} subtitle="Elden ödenen maaş için imzalı teslim tutanağı veya dekont eklenmelidir. Kontroller kaydı değiştirmez; yetkili kişi açıklamayla onaylar veya düzeltme ister.">
      {!d.data.items.length ? <EmptyState title="Bu ay elden maaş ödemesi yok" reason="Maaş kaydederken elden ödenen kısım girildiğinde burada listelenir." /> : (
        <>
          <p style={{ marginTop: 0 }}>{s.count} teslim, toplam <strong>{tl(s.amount)}</strong>. {s.withIssues ? <StatusBadge tone="warning">{s.withIssues} kontrol gerektiriyor</StatusBadge> : <StatusBadge tone="good">Kontroller uygun</StatusBadge>} {s.unreviewed ? <span className="muted">{s.unreviewed} incelenmedi</span> : null}</p>
          <div className="dj-table-wrap">
            <table className="dj-table">
              <caption className="sr-only">Elden maaş teslimleri</caption>
              <thead><tr><th>Personel</th><th>Tarih</th><th className="num">Elden tutar</th><th>Kontrol</th><th>İnceleme</th><th><span className="sr-only">İşlem</span></th></tr></thead>
              <tbody>
                {d.data.items.map((r) => (
                  <tr key={r.journalId}>
                    <td><strong>{r.fullName}</strong><div className="muted" style={{ fontSize: 12 }}>{bizName(meta, r.businessId)}{r.branchId ? ` · ${branchName(meta, r.branchId)}` : ''}</div></td>
                    <td>{date(r.date)}<div className="muted" style={{ fontSize: 12 }}>{r.account}</div></td>
                    <td className="num"><Money value={r.amount} /></td>
                    <td>{r.issues.length ? r.issues.map((i) => <div key={i} style={{ fontSize: 13 }}><StatusBadge tone="warning">Kontrol</StatusBadge> {i}</div>) : <StatusBadge tone="good">Belge ve tutar uygun</StatusBadge>}</td>
                    <td>{r.review ? <><StatusBadge tone={r.review.status === 'APPROVED' ? 'good' : 'critical'}>{r.review.status === 'APPROVED' ? 'Onaylandı' : 'Düzeltme istendi'}</StatusBadge><div className="muted" style={{ fontSize: 12 }}>{r.review.note} · {r.review.by}</div></> : <span className="muted">İncelenmedi</span>}</td>
                    <td><Button size="sm" onClick={() => setOpen(r)}>{d.data!.canReview ? 'İncele' : 'Belge ekle'}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open ? `Elden teslim · ${open.fullName}` : ''}>
        {open ? <ReviewForm h={open} canReview={d.data.canReview} canDocs={meta.permissions.includes('documents')} onDone={async () => { setOpen(null); await d.reload(); }} /> : null}
      </Dialog>
    </Card>
  );
}

function ReviewForm({ h, canReview, canDocs, onDone }: { h: Handover; canReview: boolean; canDocs: boolean; onDone: () => Promise<void> }) {
  const [status, setStatus] = useState<'APPROVED' | 'NEEDS_FIX'>(h.issues.length ? 'NEEDS_FIX' : 'APPROVED');
  const [note, setNote] = useState(h.review?.note ?? '');
  const save = useSubmit(async () => {
    await api(`/personel/elden-teslimler/${h.journalId}/inceleme`, { method: 'POST', json: { status, note } });
    await onDone();
  });
  return (
    <div className="stack">
      <p style={{ margin: 0 }}>{date(h.date)} tarihinde <strong>{tl(h.amount)}</strong> elden ödendi ({h.account}).</p>
      {h.issues.length ? <Alert tone="warning" title="Kontrol gerektiren noktalar"><ul style={{ margin: 0 }}>{h.issues.map((i) => <li key={i}>{i}</li>)}</ul></Alert> : <Alert tone="good" title="Belge ve tutar uygun" />}
      {canDocs ? <DocumentsCard target={{ journalId: h.journalId }} defaultKind="RECEIPT" /> : <p className="muted" style={{ margin: 0 }}>Belge eklemek için belge izni gerekir.</p>}
      {canReview ? (
        <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
          <Field label="Karar">{(id) => <select id={id} value={status} onChange={(e) => setStatus(e.target.value as 'APPROVED' | 'NEEDS_FIX')}><SelectOptions items={[{ id: 'APPROVED', name: 'Onayla' }, { id: 'NEEDS_FIX', name: 'Düzeltme iste' }]} /></select>}</Field>
          <Field label="Açıklama" hint="Zorunlu; kayıtla birlikte saklanır">{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} minLength={3} maxLength={300} required />}</Field>
          {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
          <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={note.trim().length < 3}>İncelemeyi kaydet</Button></div>
        </form>
      ) : <p className="muted" style={{ margin: 0 }}>İnceleme kararı onay izni gerektirir.</p>}
    </div>
  );
}
