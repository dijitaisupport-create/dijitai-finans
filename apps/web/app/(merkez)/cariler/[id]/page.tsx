'use client';
import Link from 'next/link';
import { FormEvent, use, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, monthName, TYPE_LABEL } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, SearchSelect, Segmented, SelectOptions, StatusBadge, useConfirm } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';
import { Aging, AgingBar, AgingTable, CP_KIND_LABEL } from '@/components/aging';
import { CounterpartyPeriods, CounterpartyTransactions } from './islemler';

interface Detail {
  id: string; name: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH'; partyClass: PartyClass; partyClassLabel: string; taxId: string | null; note: string | null; active: boolean; asOf: string;
  receivable: Aging; payable: Aging;
  statement: { journalId: string; date: string; dueDate: string | null; type: string; memo: string | null; documentNo: string | null; waybillNo: string | null; side: 'RECEIVABLE' | 'PAYABLE'; businessId: string; increase: string | null; decrease: string | null; balance: string; reversed: boolean; isReversal: boolean }[];
  months: { current: string; previous: string };
  flows: Record<'payable' | 'receivable', Record<'current' | 'previous', Flow>>;
  nextDue: Record<'payable' | 'receivable', { dueDate: string; amount: string; openItems: number } | null>;
  invoices: { id: string; businessId: string; direction: 'IN' | 'OUT'; number: string; issueDate: string; dueDate: string | null; taxExclusive: string; payable: string; status: 'PENDING' | 'POSTED' | 'IGNORED'; journalId: string | null; waybillNo: string | null; waybillDate: string | null; items: { name: string; quantity: string | null; unit: string | null; amount: string }[]; itemCount: number; priceAlert: boolean }[];
  byBusiness: { businessId: string; payable: string; payableOverdue: string; receivable: string; receivableOverdue: string }[];
  manualInvoices: { journalId: string; businessId: string; date: string; dueDate: string | null; type: string; documentNo: string | null; waybillNo: string | null; category: string | null; amount: string; reversed: boolean; paid: boolean }[];
  payments: { journalId: string; date: string; type: string; businessId: string; amount: string; memo: string | null; reversed: boolean }[];
  products: { name: string; unit: string | null; quantity: string | null; amount: string; invoices: number; lastDate: string | null; lastUnitPrice: string | null; previousUnitPrice: string | null; changePct: string | null; history: { date: string; unitPrice: string | null; quantity: string | null; amount: string; invoiceId: string; number: string; businessId: string }[] }[];
  waybills: { waybillNo: string; date: string; businessId: string; invoiceNo: string | null; source: 'E_INVOICE' | 'MANUAL'; ref: string }[];
  documents: { id: string; kind: string; fileName: string; size: number; createdAt: string; journalId: string | null; eInvoiceId: string | null; businessId: string }[] | null;
}
type PartyClass = 'TRADE' | 'BANK' | 'PUBLIC' | 'OTHER';
type Section = 'genel' | 'islemler' | 'donemler' | 'ekstre' | 'urunler' | 'faturalar' | 'irsaliyeler' | 'odemeler' | 'fiyat' | 'belgeler';
const SECTIONS: { value: Section; label: string }[] = [
  { value: 'genel', label: 'Genel bakış' }, { value: 'islemler', label: 'İşlemler ve ödeme durumu' }, { value: 'donemler', label: 'Aylık ve yıllık' }, { value: 'ekstre', label: 'Ekstre' }, { value: 'urunler', label: 'Alınan ürünler' }, { value: 'faturalar', label: 'Faturalar' },
  { value: 'irsaliyeler', label: 'İrsaliyeler' }, { value: 'odemeler', label: 'Ödemeler' }, { value: 'fiyat', label: 'Fiyat geçmişi' }, { value: 'belgeler', label: 'Belgeler' },
];
interface Flow { increase: string; decrease: string; net: string }
const INV_STATUS = { PENDING: { tone: 'warning', label: 'Onay bekliyor' }, POSTED: { tone: 'good', label: 'Kaydedildi' }, IGNORED: { tone: 'neutral', label: 'Yok sayıldı' } } as const;

export default function CounterpartyDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [section, setSection] = useState<Section>('genel');
  const [paying, setPaying] = useState(false);
  const d = useApi<Detail>(`/cariler/${id}${businessId ? `?businessId=${businessId}` : ''}`);
  const [edit, setEdit] = useState<{ name: string; kind: Detail['kind']; partyClass: PartyClass; taxId: string; note: string } | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async () => {
    await api(`/cariler/${id}`, { method: 'PUT', json: { name: edit!.name, kind: edit!.kind, partyClass: edit!.partyClass, taxId: edit!.taxId || null, note: edit!.note || null } });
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
        description={<>{CP_KIND_LABEL[c.kind]}{c.partyClass !== 'TRADE' ? ` · ${c.partyClassLabel}` : ''}{c.taxId ? ` · Vergi no ${c.taxId}` : ''} · {date(c.asOf)} itibarıyla {!c.active ? <StatusBadge tone="neutral">Pasif</StatusBadge> : null}</>}
        actions={<div className="row" style={{ flexWrap: 'wrap' }}><Link className="dj-btn" href="/cariler">← Cariler</Link>{c.kind !== 'CUSTOMER' ? <Link className="dj-btn" href={`/hareketler/yeni?type=EXPENSE_ACCRUED&counterpartyId=${c.id}`}>Fatura / alım gir</Link> : null}<Button variant="primary" onClick={() => setPaying(true)}>{c.kind === 'CUSTOMER' ? 'Tahsilat kaydet' : 'Ödeme kaydet'}</Button></div>}
      />
      <div className="stack">
        <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
          <Field label="İşletme">{(fid) => <select id={fid} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        </form>
        <div className="dj-seg-scroll"><Segmented label="Cari bölümleri" value={section} onChange={setSection} options={SECTIONS} /></div>
        {section === 'genel' ? (
          <>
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
        {c.byBusiness.length > 1 || (c.byBusiness.length === 1 && !businessId) ? (
          <Card title="İşletmelere göre bakiye" subtitle="Her işletmenin bu cariyle bakiyesi ayrı tutulur; bir işletmenin ödemesi diğerinin borcunu kapatmaz.">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>İşletme</th>{showPay ? <><th className="num">Borcumuz</th><th className="num">Vadesi geçen</th></> : null}{showRec ? <><th className="num">Alacağımız</th><th className="num">Vadesi geçen</th></> : null}</tr></thead>
                <tbody>
                  {c.byBusiness.map((r) => (
                    <tr key={r.businessId}>
                      <td>{bizName(meta, r.businessId)}</td>
                      {showPay ? <><td className="num"><Money value={r.payable} /></td><td className="num">{Number(r.payableOverdue) > 0 ? <span className="dj-neg"><Money value={r.payableOverdue} /></span> : '—'}</td></> : null}
                      {showRec ? <><td className="num"><Money value={r.receivable} /></td><td className="num">{Number(r.receivableOverdue) > 0 ? <span className="dj-neg"><Money value={r.receivableOverdue} /></span> : '—'}</td></> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : null}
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
        <Card title="Cari bilgileri">
          {edit ? (
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
              <Field label="Cari adı / unvanı">{(fid) => <input id={fid} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required minLength={2} maxLength={120} />}</Field>
              <Field label="Türü">{(fid) => <select id={fid} value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value as Detail['kind'] })}><option value="CUSTOMER">Müşteri (alacak)</option><option value="SUPPLIER">Tedarikçi (borç)</option><option value="BOTH">Müşteri ve tedarikçi</option></select>}</Field>
              <Field label="Kurum türü" hint="Personel, ortak ve grup şirketleri için cari açılmaz; kendi kartlarından izlenir">{(fid) => <select id={fid} value={edit.partyClass} onChange={(e) => setEdit({ ...edit, partyClass: e.target.value as PartyClass })}><option value="TRADE">Ticari (tedarikçi / müşteri)</option><option value="BANK">Banka</option><option value="PUBLIC">Kamu kurumu</option><option value="OTHER">Diğer kişi / kurum</option></select>}</Field>
              <Field label="Vergi numarası" optional hint="10 hane, yalnız belgeden">{(fid) => <input id={fid} value={edit.taxId} onChange={(e) => setEdit({ ...edit, taxId: e.target.value.replace(/\D/g, '').slice(0, 10) })} inputMode="numeric" />}</Field>
              <Field label="Not" optional>{(fid) => <input id={fid} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} maxLength={300} />}</Field>
              {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy}>Değişiklikleri kaydet</Button><Button variant="ghost" type="button" onClick={() => setEdit(null)}>Vazgeç</Button></div>
            </form>
          ) : (
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span>{c.note ?? <span className="muted">Not yok</span>}</span>
              <Button onClick={() => setEdit({ name: c.name, kind: c.kind, partyClass: c.partyClass ?? 'TRADE', taxId: c.taxId ?? '', note: c.note ?? '' })}>Cariyi düzenle</Button>
              {c.active ? (
                <Button variant="ghost" busy={toggle.busy} onClick={async () => {
                  if (await confirm({ title: 'Cariyi pasife al', confirmLabel: 'Cariyi pasife al', message: <p style={{ margin: 0 }}><strong>{c.name}</strong> yeni kayıtlarda seçilemeyecek. Mevcut hareketler ve bakiye değişmez.</p>, undo: 'Aynı ekrandan “Cariyi yeniden etkinleştir” ile geri alabilirsiniz.' })) void toggle.run(false);
                }}>Cariyi pasife al</Button>
              ) : <Button busy={toggle.busy} onClick={() => void toggle.run(true)}>Cariyi yeniden etkinleştir</Button>}
            </div>
          )}
          {toggle.error ? <Alert tone="critical" title="İşlem yapılamadı">{toggle.error.message}</Alert> : null}
        </Card>
          </>
        ) : null}
        {section === 'islemler' ? <CounterpartyTransactions id={c.id} businessId={businessId} kind={c.kind} /> : null}
        {section === 'donemler' ? <CounterpartyPeriods id={c.id} businessId={businessId} kind={c.kind} /> : null}
        {section === 'ekstre' ? (
          <>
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
          </>
        ) : null}
        {section === 'urunler' ? (
          <>
        <Card title="Alınan ürünler" subtitle="e-Fatura kalemlerinden: ne alındı, toplam miktar ve tutar, son birim fiyat. Elle girilen kayıtlarda ürün adı bulunmaz.">
          {!c.products.length ? <EmptyState title="Ürün bilgisi yok" reason="Bu cariden gelen e-Faturalar yüklendiğinde kalemler burada toplanır." action={<Link className="dj-btn" href="/e-fatura">e-Fatura yükle</Link>} /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 520 }}>
              <table className="dj-table">
                <thead><tr><th>Ürün</th><th className="num">Toplam miktar</th><th className="num">Toplam tutar (KDV hariç)</th><th className="num">Fatura</th><th>Son alım</th><th className="num">Son birim fiyat</th></tr></thead>
                <tbody>
                  {c.products.map((p) => (
                    <tr key={`${p.name}|${p.unit}`}>
                      <td>{p.name}</td>
                      <td className="num">{p.quantity ? `${Number(p.quantity).toLocaleString('tr-TR')} ${p.unit ?? ''}` : '—'}</td>
                      <td className="num"><Money value={p.amount} /></td>
                      <td className="num">{p.invoices}</td>
                      <td>{date(p.lastDate)}</td>
                      <td className="num">{p.lastUnitPrice ? <Money value={p.lastUnitPrice} /> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
          </>
        ) : null}
        {section === 'faturalar' ? (
          <>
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
        <Card title="Elle girilen faturalar ve alışlar" subtitle="Hareket kaydında bu cari seçilerek girilenler. Fatura no ile aynı fatura ikinci kez gider olamaz.">
          {!c.manualInvoices.length ? <EmptyState title="Elle girilmiş fatura yok" reason="Alış veya gider kaydederken cariyi ve fatura numarasını seçin." action={<Link className="dj-btn" href={`/hareketler/yeni?type=COST_ACCRUED&counterpartyId=${c.id}`}>Fatura / alım gir</Link>} /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 420 }}>
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>Fatura no</th><th>Kalem</th><th>İşletme</th><th>Ödeme</th><th className="num">Tutar (KDV hariç)</th></tr></thead>
                <tbody>
                  {c.manualInvoices.map((r) => (
                    <tr key={r.journalId}>
                      <td>{date(r.date)}</td>
                      <td><Link href={`/hareketler/${r.journalId}`}>{r.documentNo ?? 'numarasız'}</Link>{r.waybillNo ? <div className="muted" style={{ fontSize: 12 }}>irsaliye {r.waybillNo}</div> : null}{r.reversed ? <> <StatusBadge tone="neutral">Ters çevrildi</StatusBadge></> : null}</td>
                      <td>{r.category ?? '—'}</td>
                      <td>{bizName(meta, r.businessId)}</td>
                      <td>{r.paid ? 'Peşin ödendi' : r.dueDate ? `Vadeli · ${date(r.dueDate)}` : 'Vadeli'}</td>
                      <td className="num"><Money value={r.amount} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
          </>
        ) : null}
        {section === 'irsaliyeler' ? (
          <>
        <Card title="İrsaliyeler" subtitle="e-Faturada ve elle girişte kaydedilen irsaliye numaraları.">
          {!c.waybills.length ? <EmptyState title="İrsaliye kaydı yok" reason="Malzeme alımında fatura girerken irsaliye numarasını da yazın." /> : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>İrsaliye no</th><th>Tarih</th><th>Fatura</th><th>İşletme</th><th>Kaynak</th></tr></thead>
                <tbody>
                  {c.waybills.map((w, i) => (
                    <tr key={`${w.ref}-${i}`}><td>{w.waybillNo}</td><td>{date(w.date)}</td><td>{w.source === 'E_INVOICE' ? <Link href={`/e-fatura?fatura=${w.ref}`}>{w.invoiceNo}</Link> : <Link href={`/hareketler/${w.ref}`}>{w.invoiceNo ?? 'kaydı aç'}</Link>}</td><td>{bizName(meta, w.businessId)}</td><td>{w.source === 'E_INVOICE' ? 'e-Fatura' : 'Elle giriş'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
          </>
        ) : null}
        {section === 'odemeler' ? (
          <>
        <Card title="Ödemeler ve tahsilatlar" subtitle="Borç ödemeleri, tahsilatlar ve peşin ödenen alışlar. En yeni üstte." actions={<Button size="sm" onClick={() => setPaying(true)}>{c.kind === 'CUSTOMER' ? 'Tahsilat kaydet' : 'Ödeme kaydet'}</Button>}>
          {!c.payments.length ? <EmptyState title="Ödeme kaydı yok" reason="Bu cariye yapılan ödeme veya ondan alınan tahsilat henüz girilmedi." /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 520 }}>
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>İşlem</th><th>İşletme</th><th className="num">Tutar</th></tr></thead>
                <tbody>
                  {c.payments.map((r) => (
                    <tr key={r.journalId}><td>{date(r.date)}</td><td><Link href={`/hareketler/${r.journalId}`}>{TYPE_LABEL[r.type] ?? r.type}</Link>{r.reversed ? <> <StatusBadge tone="neutral">Ters çevrildi</StatusBadge></> : null}{r.memo ? <div className="muted" style={{ fontSize: 12 }}>{r.memo}</div> : null}</td><td>{bizName(meta, r.businessId)}</td><td className="num"><Money value={r.amount} /></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
          </>
        ) : null}
        {section === 'fiyat' ? (
          <>
        <Card title="Fiyat geçmişi" subtitle="Aynı ürünün (ad ve birim aynıysa) birim fiyatı fatura fatura. Değişim, bir önceki fiyata göredir.">
          {!c.products.some((p) => p.history.some((h) => h.unitPrice)) ? <EmptyState title="Fiyat geçmişi yok" reason="Birim fiyatlı e-Fatura kalemi bulunmuyor." /> : (
            <div className="stack">
              {c.products.filter((p) => p.history.some((h) => h.unitPrice)).slice(0, 30).map((p) => (
                <details key={`${p.name}|${p.unit}`} className="dj-procedure">
                  <summary>{p.name}{p.unit ? ` (${p.unit})` : ''} · son <Money value={p.lastUnitPrice} />{p.changePct ? <> · <span className={Number(p.changePct) > 0 ? 'dj-neg' : undefined}>{Number(p.changePct) > 0 ? '+' : ''}{p.changePct}%</span></> : null}</summary>
                  <div className="dj-table-wrap">
                    <table className="dj-table">
                      <thead><tr><th>Tarih</th><th>Fatura</th><th>İşletme</th><th className="num">Miktar</th><th className="num">Birim fiyat</th></tr></thead>
                      <tbody>
                        {p.history.map((h, i) => (
                          <tr key={`${h.invoiceId}-${i}`}><td>{date(h.date)}</td><td><Link href={`/e-fatura?fatura=${h.invoiceId}`}>{h.number}</Link></td><td>{bizName(meta, h.businessId)}</td><td className="num">{h.quantity ?? '—'}</td><td className="num">{h.unitPrice ? <Money value={h.unitPrice} /> : '—'}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ))}
            </div>
          )}
        </Card>
          </>
        ) : null}
        {section === 'belgeler' ? (
          <>
        <Card title="Belgeler" subtitle="Bu carinin kayıtlarına ve e-Faturalarına eklenen dekont ve fatura görselleri.">
          {c.documents === null ? <Alert tone="info" title="Belge izni gerekli">Belgeleri görmek için yöneticiden “Belgeler” izni isteyin.</Alert> : !c.documents.length ? <EmptyState title="Belge yok" reason="Kayıt ayrıntısında “Belge ekle” ile dekont veya fatura görseli ekleyebilirsiniz." /> : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Dosya</th><th>İşletme</th><th>Eklenme</th><th>Kayıt</th></tr></thead>
                <tbody>
                  {c.documents.map((d) => (
                    <tr key={d.id}><td><a href={`/api/belgeler/${d.id}/indir`} download>{d.fileName}</a><div className="muted" style={{ fontSize: 12 }}>{Math.max(1, Math.round(d.size / 1024))} KB</div></td><td>{bizName(meta, d.businessId)}</td><td>{date(d.createdAt.slice(0, 10))}</td><td>{d.journalId ? <Link href={`/hareketler/${d.journalId}`}>kaydı aç</Link> : d.eInvoiceId ? <Link href={`/e-fatura?fatura=${d.eInvoiceId}`}>faturayı aç</Link> : '—'}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
          </>
        ) : null}
      </div>
      <Dialog open={paying} onClose={() => setPaying(false)} title={c.kind === 'CUSTOMER' ? `${c.name} · tahsilat` : `${c.name} · ödeme`}>
        {paying ? <PayForm c={c} onDone={async () => { setPaying(false); await d.reload(); }} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

/** Cari kartından ödeme/tahsilat: işletme seçilir, o işletmenin açık bakiyesi önerilir, yalnız o işletmenin hesapları listelenir */
function PayForm({ c, onDone }: { c: Detail; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const collect = c.kind === 'CUSTOMER';
  const open = (r: Detail['byBusiness'][number]) => Number(collect ? r.receivable : r.payable);
  const candidates = c.byBusiness.filter((r) => open(r) > 0).sort((a, b) => open(b) - open(a));
  const [key] = useState(newKey());
  const [businessId, setBusiness] = useState(candidates[0]?.businessId ?? meta.businesses[0]?.id ?? '');
  const row = c.byBusiness.find((r) => r.businessId === businessId);
  const openAmt = row ? open(row) : 0;
  const [amount, setAmount] = useState(openAmt > 0 ? openAmt.toFixed(2).replace('.', ',') : '');
  const [accountId, setAccount] = useState('');
  const [d, setDate] = useState(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }));
  const [memo, setMemo] = useState('');
  const accounts = meta.accounts.filter((a) => a.businessId === businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const amt = Number(normalizeAmount(amount) || 0);
  const save = useSubmit(async () => {
    await api('/hareketler', { method: 'POST', json: { type: collect ? 'COLLECTION' : 'PAYABLE_PAYMENT', businessId, date: d, amount: normalizeAmount(amount), accountId, counterpartyId: c.id, memo: memo || undefined, idempotencyKey: key } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="İşletme" hint={row ? `Bu işletmenin ${collect ? 'alacağı' : 'borcu'}: ${openAmt.toLocaleString('tr-TR', { minimumFractionDigits: 2 })} ₺` : 'Bu işletmede açık bakiye yok'}>{(id) => (
        <select id={id} value={businessId} onChange={(e) => { setBusiness(e.target.value); setAccount(''); const r = c.byBusiness.find((x) => x.businessId === e.target.value); setAmount(r && open(r) > 0 ? open(r).toFixed(2).replace('.', ',') : ''); }} required>
          <SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="İşletme seçin" />
        </select>
      )}</Field>
      <Field label={collect ? 'Tahsil edilen hesap' : 'Ödenen hesap'}>{(id) => <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field>
      <Field label="Tutar">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Tarih">{(id) => <input id={id} type="date" value={d} onChange={(e) => setDate(e.target.value)} required />}</Field>
      <Field label="Açıklama" optional>{(id) => <input id={id} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} />}</Field>
      {amt > openAmt && openAmt >= 0 ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="warning" title="Tutar açık bakiyeden fazla">Fark {collect ? 'müşteriden alınan avans' : 'tedarikçiye verilen avans'} olarak görünür. Doğruysa devam edin.</Alert></div> : null}
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!businessId || !accountId || !amt}>{collect ? 'Tahsilatı kaydet' : 'Ödemeyi kaydet'}</Button></div>
    </form>
  );
}
