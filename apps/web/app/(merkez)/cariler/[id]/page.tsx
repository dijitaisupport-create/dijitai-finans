'use client';
import Link from 'next/link';
import { FormEvent, use, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, monthName, TYPE_LABEL } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, SelectOptions, StatusBadge, useConfirm } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';
import { Aging, AgingBar, AgingTable, CP_KIND_LABEL } from '@/components/aging';

interface Detail {
  id: string; name: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH'; taxId: string | null; note: string | null; active: boolean; asOf: string;
  receivable: Aging; payable: Aging;
  statement: { journalId: string; date: string; dueDate: string | null; type: string; memo: string | null; documentNo: string | null; waybillNo: string | null; side: 'RECEIVABLE' | 'PAYABLE'; businessId: string; increase: string | null; decrease: string | null; balance: string; reversed: boolean; isReversal: boolean }[];
  months: { current: string; previous: string };
  flows: Record<'payable' | 'receivable', Record<'current' | 'previous', Flow>>;
  nextDue: Record<'payable' | 'receivable', { dueDate: string; amount: string; openItems: number } | null>;
  invoices: { id: string; businessId: string; direction: 'IN' | 'OUT'; number: string; issueDate: string; dueDate: string | null; taxExclusive: string; payable: string; status: 'PENDING' | 'POSTED' | 'IGNORED'; journalId: string | null; waybillNo: string | null; waybillDate: string | null; items: { name: string; quantity: string | null; unit: string | null; amount: string }[]; itemCount: number; priceAlert: boolean }[];
}
interface Flow { increase: string; decrease: string; net: string }
const INV_STATUS = { PENDING: { tone: 'warning', label: 'Onay bekliyor' }, POSTED: { tone: 'good', label: 'Kaydedildi' }, IGNORED: { tone: 'neutral', label: 'Yok sayıldı' } } as const;

export default function CounterpartyDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const d = useApi<Detail>(`/cariler/${id}${businessId ? `?businessId=${businessId}` : ''}`);
  const [edit, setEdit] = useState<{ name: string; kind: Detail['kind']; taxId: string; note: string } | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async () => {
    await api(`/cariler/${id}`, { method: 'PUT', json: { name: edit!.name, kind: edit!.kind, taxId: edit!.taxId || null, note: edit!.note || null } });
    setEdit(null);
    await d.reload();
  });
  const toggle = useSubmit(async (active: boolean) => {
    await api(`/cariler/${id}`, { method: 'PUT', json: { active } });
    await d.reload();
  });
  if (d.loading && !d.data) return <Loading />;
  if (d.error && !d.data) return <ErrorState error={d.error} onRetry={d.reload} />;
  const c = d.data!;
  const showRec = c.kind !== 'SUPPLIER' || Number(c.receivable.open) > 0;
  const showPay = c.kind !== 'CUSTOMER' || Number(c.payable.open) > 0;
  return (
    <>
      <PageHeader
        title={c.name}
        description={<>{CP_KIND_LABEL[c.kind]}{c.taxId ? ` · Vergi no ${c.taxId}` : ''} · {date(c.asOf)} itibarıyla {!c.active ? <StatusBadge tone="neutral">Pasif</StatusBadge> : null}</>}
        actions={<div className="row" style={{ flexWrap: 'wrap' }}><Link className="dj-btn" href="/cariler">← Cariler</Link>{c.kind !== 'CUSTOMER' ? <Link className="dj-btn" href={`/hareketler/yeni?type=EXPENSE_ACCRUED&counterpartyId=${c.id}`}>Fatura / alım gir</Link> : null}<Link className="dj-btn" data-variant="primary" href={`/hareketler/yeni?type=${c.kind === 'CUSTOMER' ? 'COLLECTION' : 'PAYABLE_PAYMENT'}&counterpartyId=${c.id}`}>{c.kind === 'CUSTOMER' ? 'Tahsilat gir' : 'Ödeme gir'}</Link></div>}
      />
      <div className="stack">
        <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
          <Field label="İşletme">{(fid) => <select id={fid} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        </form>
        {showPay ? (
          <div className="grid-kpi">
            <div className="dj-kpi"><div className="dj-kpi-label">Güncel borcumuz</div><div className="dj-kpi-value"><Money value={c.payable.balance} /></div><div className="muted" style={{ fontSize: 12 }}>{Number(c.payable.overdue) > 0 ? <>vadesi geçen <Money value={c.payable.overdue} /></> : 'vadesi geçen yok'}</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Sıradaki vade</div><div className="dj-kpi-value">{c.nextDue.payable ? date(c.nextDue.payable.dueDate) : '—'}</div><div className="muted" style={{ fontSize: 12 }}>{c.nextDue.payable ? <><Money value={c.nextDue.payable.amount} /> · {c.nextDue.payable.openItems} açık kalem</> : 'Açık borç yok'}</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Alınan ({monthName(c.months.current)})</div><div className="dj-kpi-value"><Money value={c.flows.payable.current.increase} /></div><div className="muted" style={{ fontSize: 12 }}>Geçen ay <Money value={c.flows.payable.previous.increase} /> · fatura ve vadeli gider</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Ödenen ({monthName(c.months.current)})</div><div className="dj-kpi-value"><Money value={c.flows.payable.current.decrease} /></div><div className="muted" style={{ fontSize: 12 }}>Geçen ay <Money value={c.flows.payable.previous.decrease} /></div></div>
          </div>
        ) : null}
        {showRec && c.kind !== 'SUPPLIER' ? (
          <div className="grid-kpi">
            <div className="dj-kpi"><div className="dj-kpi-label">Güncel alacağımız</div><div className="dj-kpi-value"><Money value={c.receivable.balance} /></div><div className="muted" style={{ fontSize: 12 }}>{Number(c.receivable.overdue) > 0 ? <>vadesi geçen <Money value={c.receivable.overdue} /></> : 'vadesi geçen yok'}</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Sıradaki tahsilat vadesi</div><div className="dj-kpi-value">{c.nextDue.receivable ? date(c.nextDue.receivable.dueDate) : '—'}</div><div className="muted" style={{ fontSize: 12 }}>{c.nextDue.receivable ? <Money value={c.nextDue.receivable.amount} /> : 'Açık alacak yok'}</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Satılan ({monthName(c.months.current)})</div><div className="dj-kpi-value"><Money value={c.flows.receivable.current.increase} /></div><div className="muted" style={{ fontSize: 12 }}>Geçen ay <Money value={c.flows.receivable.previous.increase} /></div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Tahsil edilen ({monthName(c.months.current)})</div><div className="dj-kpi-value"><Money value={c.flows.receivable.current.decrease} /></div><div className="muted" style={{ fontSize: 12 }}>Geçen ay <Money value={c.flows.receivable.previous.decrease} /></div></div>
          </div>
        ) : null}
        <Card title="Faturalar" subtitle="Bu cariye bağlı e-Faturalar: ne alındı, irsaliye, tutar, vade ve durum. En yeni üstte." actions={<Link className="dj-btn" data-size="sm" href="/e-fatura">e-Fatura yükle</Link>}>
          {!c.invoices.length ? (
            <EmptyState title="Bu cariye bağlı e-Fatura yok" reason="e-Fatura ekranından XML yükleyip bu cariyle onaylayın. Elle girilen vadeli giderler aşağıdaki cari ekstresinde görünür." />
          ) : (
            <div className="dj-table-wrap" style={{ maxHeight: 420 }}>
              <table className="dj-table">
                <thead><tr><th>Fatura</th><th>Ne alındı / satıldı</th><th>Tarih / vade</th><th>İşletme</th><th className="num">Tutar (KDV dahil)</th><th>Durum</th></tr></thead>
                <tbody>
                  {c.invoices.map((r) => (
                    <tr key={r.id}>
                      <td><Link href={`/e-fatura?fatura=${r.id}`}>{r.number}</Link>{r.priceAlert ? <> <StatusBadge tone="warning">Fiyat farkı</StatusBadge></> : null}<div className="muted" style={{ fontSize: 12 }}>{r.direction === 'IN' ? 'Alış' : 'Satış'}{r.waybillNo ? ` · irsaliye ${r.waybillNo}${r.waybillDate ? ` (${date(r.waybillDate)})` : ''}` : ''}</div></td>
                      <td>{r.items.map((i) => i.name).filter(Boolean).join(', ') || <span className="muted">—</span>}{r.itemCount > r.items.length ? <span className="muted"> ve {r.itemCount - r.items.length} kalem daha</span> : null}</td>
                      <td>{date(r.issueDate)}<div className="muted" style={{ fontSize: 12 }}>{r.dueDate ? `vade ${date(r.dueDate)}` : 'vade yok'}</div></td>
                      <td>{bizName(meta, r.businessId)}</td>
                      <td className="num"><Money value={r.payable} /><div className="muted" style={{ fontSize: 12 }}>KDV hariç <Money value={r.taxExclusive} /></div></td>
                      <td><StatusBadge tone={INV_STATUS[r.status].tone}>{INV_STATUS[r.status].label}</StatusBadge>{r.journalId ? <div style={{ fontSize: 12 }}><Link href={`/hareketler/${r.journalId}`}>kaydı aç</Link></div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <div className="grid-2">
          {showRec ? (
            <Card title="Alacak (bu cariden alacağımız)" subtitle={Number(c.receivable.overdue) > 0 ? `Vadesi geçen: ${Number(c.receivable.overdue).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺${c.receivable.oldestOverdueDays ? ` · en eski ${c.receivable.oldestOverdueDays} gün` : ''}` : 'Vadesi geçen alacak yok'}>
              <AgingBar aging={c.receivable} label="Alacak yaşlandırması" />
              <AgingTable aging={c.receivable} />
            </Card>
          ) : null}
          {showPay ? (
            <Card title="Borç (bu cariye borcumuz)" subtitle={Number(c.payable.overdue) > 0 ? `Vadesi geçen: ${Number(c.payable.overdue).toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺${c.payable.oldestOverdueDays ? ` · en eski ${c.payable.oldestOverdueDays} gün` : ''}` : 'Vadesi geçen borç yok'}>
              <AgingBar aging={c.payable} label="Borç yaşlandırması" />
              <AgingTable aging={c.payable} />
            </Card>
          ) : null}
        </div>
        <Card title="Cari ekstresi" subtitle="Ödemeler en eski açık kaleme mahsup edilir (FIFO). Yaşlandırma vade tarihine, vade yoksa kayıt tarihine göredir.">
          {!c.statement.length ? <EmptyState title="Bu cariye bağlı hareket yok" reason="Vadeli satış, vadeli gider, tahsilat veya borç ödemesi kaydederken bu cariyi seçin." action={<Link className="dj-btn" href="/hareketler/yeni">Hareket kaydet</Link>} /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 520 }}>
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>İşlem</th><th>Taraf</th><th>İşletme</th><th>Vade</th><th className="num">Artış</th><th className="num">Azalış</th><th className="num">Bakiye</th></tr></thead>
                <tbody>
                  {c.statement.map((r, i) => (
                    <tr key={`${r.journalId}-${i}`}>
                      <td>{date(r.date)}</td>
                      <td><Link href={`/hareketler/${r.journalId}`}>{TYPE_LABEL[r.type] ?? r.type}</Link>{r.reversed ? <> <StatusBadge tone="neutral">Ters çevrildi</StatusBadge></> : null}{r.isReversal ? <> <StatusBadge tone="neutral">Ters kayıt</StatusBadge></> : null}{r.documentNo || r.waybillNo ? <div className="muted" style={{ fontSize: 12 }}>{[r.documentNo ? `Fatura ${r.documentNo}` : null, r.waybillNo ? `İrsaliye ${r.waybillNo}` : null].filter(Boolean).join(' · ')}</div> : null}{r.memo ? <div className="muted" style={{ fontSize: 12 }}>{r.memo}</div> : null}</td>
                      <td>{r.side === 'RECEIVABLE' ? 'Alacak' : 'Borç'}</td>
                      <td>{bizName(meta, r.businessId)}</td>
                      <td>{date(r.dueDate)}</td>
                      <td className="num">{r.increase ? <Money value={r.increase} /> : '—'}</td>
                      <td className="num">{r.decrease ? <Money value={r.decrease} /> : '—'}</td>
                      <td className="num"><Money value={r.balance} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted" style={{ fontSize: 12 }}>En yeni hareket üstte. Bakiye sütunu ilgili tarafın (alacak/borç) yürüyen bakiyesidir.</p>
        </Card>
        <Card title="Cari bilgileri">
          {edit ? (
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
              <Field label="Cari adı / unvanı">{(fid) => <input id={fid} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required minLength={2} maxLength={120} />}</Field>
              <Field label="Türü">{(fid) => <select id={fid} value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value as Detail['kind'] })}><option value="CUSTOMER">Müşteri (alacak)</option><option value="SUPPLIER">Tedarikçi (borç)</option><option value="BOTH">Müşteri ve tedarikçi</option></select>}</Field>
              <Field label="Vergi numarası" optional hint="10 hane, yalnız belgeden">{(fid) => <input id={fid} value={edit.taxId} onChange={(e) => setEdit({ ...edit, taxId: e.target.value.replace(/\D/g, '').slice(0, 10) })} inputMode="numeric" />}</Field>
              <Field label="Not" optional>{(fid) => <input id={fid} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} maxLength={300} />}</Field>
              {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Değişiklikleri kaydet</Button><Button variant="ghost" type="button" onClick={() => setEdit(null)}>Vazgeç</Button></div>
            </form>
          ) : (
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span>{c.note ?? <span className="muted">Not yok</span>}</span>
              <Button onClick={() => setEdit({ name: c.name, kind: c.kind, taxId: c.taxId ?? '', note: c.note ?? '' })}>Cariyi düzenle</Button>
              {c.active ? (
                <Button variant="ghost" busy={toggle.busy} onClick={async () => {
                  if (await confirm({ title: 'Cariyi pasife al', confirmLabel: 'Cariyi pasife al', message: <p style={{ margin: 0 }}><strong>{c.name}</strong> yeni kayıtlarda seçilemeyecek. Mevcut hareketler ve bakiye değişmez.</p>, undo: 'Aynı ekrandan “Cariyi yeniden etkinleştir” ile geri alabilirsiniz.' })) void toggle.run(false);
                }}>Cariyi pasife al</Button>
              ) : <Button busy={toggle.busy} onClick={() => void toggle.run(true)}>Cariyi yeniden etkinleştir</Button>}
            </div>
          )}
          {toggle.error ? <Alert tone="critical" title="İşlem yapılamadı">{toggle.error.message}</Alert> : null}
        </Card>
      </div>
      {confirmEl}
    </>
  );
}
