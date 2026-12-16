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
  activity?: { month: string; previousMonth: string; purchased: Pair; paid: Pair; sold: Pair; collected: Pair };
  invoices?: { id: string; number: string; direction: 'IN' | 'OUT'; issueDate: string; dueDate: string | null; businessId: string; taxExclusive: string; payable: string; status: string; journalId: string | null; lines: string[] }[];
  statement: { journalId: string; date: string; dueDate: string | null; type: string; memo: string | null; documentNo?: string | null; waybillNo?: string | null; side: 'RECEIVABLE' | 'PAYABLE'; businessId: string; increase: string | null; decrease: string | null; balance: string; reversed: boolean; isReversal: boolean }[];
}

type Pair = { current: string; previous: string };
const INV_STATUS: Record<string, { tone: 'good' | 'warning' | 'neutral'; label: string }> = { RECORDED: { tone: 'good', label: 'Kaydedildi' }, PENDING: { tone: 'warning', label: 'Onay bekliyor' }, IGNORED: { tone: 'neutral', label: 'Yok sayıldı' } };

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
        actions={<div className="row"><Link className="dj-btn" href="/cariler">← Cariler</Link><Link className="dj-btn" data-variant="primary" href="/hareketler/yeni">Hareket kaydet</Link></div>}
      />
      <div className="stack">
        <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
          <Field label="İşletme">{(fid) => <select id={fid} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        </form>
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
        {c.activity ? (
          <div className="dj-info-band" aria-label="Bu ay ve geçen ay">
            {[{ t: `${monthName(c.activity.month)}`, k: 'current' as const }, { t: `${monthName(c.activity.previousMonth)}`, k: 'previous' as const }].map((x) => (
              <div className="dj-info-block" key={x.k}>
                <h2 className="dj-info-title">{x.t}</h2>
                <dl>
                  {showPay ? <><div><dt>Alınan (borç doğan)</dt><dd><Money value={c.activity!.purchased[x.k]} /></dd></div><div><dt>Ödenen</dt><dd><Money value={c.activity!.paid[x.k]} /></dd></div></> : null}
                  {showRec ? <><div><dt>Satılan (alacak doğan)</dt><dd><Money value={c.activity!.sold[x.k]} /></dd></div><div><dt>Tahsil edilen</dt><dd><Money value={c.activity!.collected[x.k]} /></dd></div></> : null}
                </dl>
              </div>
            ))}
          </div>
        ) : null}
        <Card title="Faturalar" subtitle="Bu cariye bağlı e-Faturalar. Vade ve ödeme durumu cari ekstresinde ve borç yaşlandırmasında izlenir.">
          {!c.invoices?.length ? <EmptyState title="Bu cariye bağlı e-Fatura yok" reason="e-Fatura ekranından yüklenen ve bu cariyle eşleşen faturalar burada listelenir. Elle girilen alışlarda fatura numarası ekstrede görünür." action={<Link className="dj-btn" href="/e-fatura">e-Fatura</Link>} /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 420 }}>
              <table className="dj-table">
                <thead><tr><th>Fatura no</th><th>Tarih</th><th>Vade</th><th>Yön</th><th>İçerik</th><th className="num">KDV hariç</th><th className="num">Ödenecek</th><th>Durum</th></tr></thead>
                <tbody>
                  {c.invoices.map((iv) => (
                    <tr key={iv.id}>
                      <td>{iv.journalId ? <Link href={`/hareketler/${iv.journalId}`}>{iv.number}</Link> : iv.number}<div className="muted" style={{ fontSize: 12 }}>{bizName(meta, iv.businessId)}</div></td>
                      <td>{date(iv.issueDate)}</td>
                      <td>{date(iv.dueDate)}</td>
                      <td>{iv.direction === 'IN' ? 'Alış' : 'Satış'}</td>
                      <td>{iv.lines.length ? iv.lines.join(', ') : <span className="muted">—</span>}</td>
                      <td className="num"><Money value={iv.taxExclusive} /></td>
                      <td className="num"><Money value={iv.payable} /></td>
                      <td><StatusBadge tone={INV_STATUS[iv.status]?.tone ?? 'neutral'}>{INV_STATUS[iv.status]?.label ?? iv.status}</StatusBadge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Cari ekstresi" subtitle="Ödemeler en eski açık kaleme mahsup edilir (FIFO). Yaşlandırma vade tarihine, vade yoksa kayıt tarihine göredir.">
          {!c.statement.length ? <EmptyState title="Bu cariye bağlı hareket yok" reason="Vadeli satış, vadeli gider, tahsilat veya borç ödemesi kaydederken bu cariyi seçin." action={<Link className="dj-btn" href="/hareketler/yeni">Hareket kaydet</Link>} /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 520 }}>
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>İşlem</th><th>Taraf</th><th>İşletme</th><th>Vade</th><th className="num">Artış</th><th className="num">Azalış</th><th className="num">Bakiye</th></tr></thead>
                <tbody>
                  {c.statement.map((r, i) => (
                    <tr key={`${r.journalId}-${i}`}>
                      <td>{date(r.date)}</td>
                      <td><Link href={`/hareketler/${r.journalId}`}>{TYPE_LABEL[r.type] ?? r.type}</Link>{r.reversed ? <> <StatusBadge tone="neutral">Ters çevrildi</StatusBadge></> : null}{r.isReversal ? <> <StatusBadge tone="neutral">Ters kayıt</StatusBadge></> : null}{r.memo ? <div className="muted" style={{ fontSize: 12 }}>{r.memo}</div> : null}{r.documentNo || r.waybillNo ? <div className="muted" style={{ fontSize: 12 }}>{[r.documentNo ? `Fatura ${r.documentNo}` : null, r.waybillNo ? `İrsaliye ${r.waybillNo}` : null].filter(Boolean).join(' · ')}</div> : null}</td>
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
