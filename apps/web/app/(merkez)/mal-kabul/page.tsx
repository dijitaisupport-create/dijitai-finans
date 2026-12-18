'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SearchSelect, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { RECEIPT_STATUS, ReceiptStatus } from '@/components/receipt-status';
import { bizName, useMeta } from '@/components/shell/meta';

interface Row { id: string; businessId: string; warehouse: string | null; counterpartyId: string; counterparty: string; waybillNo: string; waybillDate: string; receivedDate: string; source: 'MANUAL' | 'DEPO_OPERASYON'; status: ReceiptStatus; lineCount: number; openLines: number; waitingDays: number | null; estimatedOpenValue: string | null }
interface List { today: string; items: Row[]; totals: { awaiting: number; partial: number; overdue: number; all: number } }
interface Warehouse { id: string; name: string; businessId: string; branchId: string | null }
interface StockRow { warehouseId: string; warehouse: string; itemId: string; item: string; unit: string; quantity: string; lastDate: string | null }

const qtyText = (q: string, unit?: string | null) => `${Number(q).toLocaleString('tr-TR', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`;

export default function GoodsReceiptsPage() {
  const meta = useMeta();
  const [durum, setDurum] = useState<'acik' | 'tumu'>('acik');
  const [businessId, setBusiness] = useState('');
  const [adding, setAdding] = useState(false);
  const [section, setSection] = useState<'kabuller' | 'beklenen' | 'stok'>('kabuller');
  const qs = new URLSearchParams({ durum });
  if (businessId) qs.set('businessId', businessId);
  const list = useApi<List>(`/mal-kabul?${qs}`);
  const canImport = meta.permissions.includes('import');
  return (
    <>
      <PageHeader
        title="Mal kabulü"
        description="Tedarikçiden gelen malın irsaliyesiyle kaydı. Faturası gelince e-Fatura ekranında irsaliyeyle eşleştirilir; miktar ve fiyat farkı orada görünür."
        actions={canImport ? <Button variant="primary" onClick={() => setAdding(true)}>Mal kabulü gir</Button> : undefined}
      />
      <ProcedureNote>
        <ul>
          <li>Mal kabulü <strong>para hareketi oluşturmaz</strong>. Gider ve tedarikçi borcu faturadan gelir; böylece aynı alım iki kez gider yazılmaz.</li>
          <li>Bir fatura birden fazla irsaliyeyi kapatabilir, bir irsaliye birkaç faturaya bölünebilir. Faturalanmayan miktar açık kalır.</li>
          <li>Teslimden 7 gün sonra faturası gelmeyen kabuller bildirim merkezine “beklenen fatura” olarak düşer.</li>
          <li>Depo seçerseniz ürünler o depoya stok olarak girer. Depo Operasyon programı kullanılıyorsa kabuller oradan otomatik gelir.</li>
        </ul>
      </ProcedureNote>
      <div style={{ marginBottom: 'var(--dj-space-4)' }}><Segmented label="Bölüm" value={section} onChange={setSection} options={[{ value: 'kabuller', label: 'Kabuller' }, { value: 'beklenen', label: 'Beklenen teslimatlar' }, { value: 'stok', label: 'Depo ve stok' }]} /></div>
      {section === 'kabuller' ? (
        <div className="stack">
          <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
            <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><option value="">Tüm işletmeler</option>{meta.businesses.filter((b) => !b.standalone).map((b) => <option key={b.id} value={b.id}>{b.shortName}</option>)}</select>}</Field>
            <Field label="Durum">{(id) => <select id={id} value={durum} onChange={(e) => setDurum(e.target.value as 'acik' | 'tumu')}><option value="acik">Faturası beklenenler</option><option value="tumu">Tümü</option></select>}</Field>
          </form>
          {list.data && list.data.totals.overdue > 0 ? <Alert tone="warning" title={`${list.data.totals.overdue} kabulün faturası 7 günden uzun süredir bekleniyor`}>Tedarikçiden faturayı isteyin veya fatura geldiyse e-Fatura ekranında yükleyip irsaliyeyle eşleştirin.</Alert> : null}
          <Card title={durum === 'acik' ? 'Faturası beklenen kabuller' : 'Tüm kabuller'}>
            {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Loading /> : !list.data.items.length ? (
              <EmptyState
                title={durum === 'acik' ? 'Faturası beklenen kabul yok' : 'Henüz mal kabulü girilmedi'}
                reason={durum === 'acik' ? 'Tüm teslim alınan mallar faturalandı veya henüz kabul girilmedi.' : 'Tedarikçiden mal geldiğinde irsaliyesiyle buraya girin.'}
                action={canImport ? <Button onClick={() => setAdding(true)}>Mal kabulü gir</Button> : undefined}
              />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>İrsaliye</th><th>Tedarikçi</th><th>İşletme</th><th>Teslim</th><th>Durum</th><th className="num">Açık değer (tahmini)</th></tr></thead>
                  <tbody>
                    {list.data.items.map((r) => (
                      <tr key={r.id}>
                        <td><Link href={`/mal-kabul/${r.id}`}>{r.waybillNo}</Link><div className="muted" style={{ fontSize: 12 }}>{r.lineCount} satır{r.openLines ? `, ${r.openLines} açık` : ''}{r.source === 'DEPO_OPERASYON' ? ' · Depo Operasyon' : ''}</div></td>
                        <td><Link href={`/cariler/${r.counterpartyId}`}>{r.counterparty}</Link></td>
                        <td>{bizName(meta, r.businessId)}{r.warehouse ? <div className="muted" style={{ fontSize: 12 }}>{r.warehouse}</div> : null}</td>
                        <td>{date(r.receivedDate)}{r.waitingDays !== null ? <div className="muted" style={{ fontSize: 12 }}>{r.waitingDays} gündür bekliyor</div> : null}</td>
                        <td><StatusBadge tone={r.waitingDays !== null && r.waitingDays > 7 ? 'critical' : RECEIPT_STATUS[r.status].tone}>{RECEIPT_STATUS[r.status].label}</StatusBadge></td>
                        <td className="num">{r.estimatedOpenValue === null ? <span className="muted">Fiyat girilmedi</span> : <Money value={r.estimatedOpenValue} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : section === 'beklenen' ? <ExpectedSection canImport={canImport} /> : <StockSection canImport={canImport} />}
      <Dialog open={adding} onClose={() => setAdding(false)} title="Mal kabulü gir">
        {adding ? <ReceiptForm onClose={() => setAdding(false)} /> : null}
      </Dialog>
    </>
  );
}

interface LineState { name: string; unit: string; quantity: string; unitPrice: string }
const emptyLine = (): LineState => ({ name: '', unit: 'adet', quantity: '', unitPrice: '' });

function ReceiptForm({ onClose, expected, onSaved }: { onClose: () => void; expected?: boolean; onSaved?: () => Promise<void> }) {
  const meta = useMeta();
  const router = useRouter();
  const cps = useApi<{ items: { id: string; name: string; kind: string; active: boolean }[] }>('/cariler');
  const whs = useApi<Warehouse[]>('/mal-kabul/depolar');
  const businesses = meta.businesses.filter((b) => !b.standalone);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const [businessId, setBusiness] = useState(businesses.length === 1 ? businesses[0].id : '');
  const [branchId, setBranch] = useState('');
  const [warehouseId, setWarehouse] = useState('');
  const [counterpartyId, setCp] = useState('');
  const [waybillNo, setWaybillNo] = useState('');
  const [waybillDate, setWaybillDate] = useState(today);
  const [receivedDate, setReceivedDate] = useState(today);
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<LineState[]>([emptyLine()]);
  const suppliers = useMemo(() => (cps.data?.items ?? []).filter((c) => c.active && c.kind !== 'CUSTOMER').map((c) => ({ id: c.id, name: c.name })), [cps.data]);
  const branchOpts = meta.branches.filter((b) => b.businessId === businessId).map((b) => ({ id: b.id, name: b.name }));
  const whOpts = (whs.data ?? []).filter((w) => w.businessId === businessId).map((w) => ({ id: w.id, name: w.name }));
  const setLine = (i: number, p: Partial<LineState>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const valid = lines.filter((l) => l.name.trim() && l.quantity.trim());
  const save = useSubmit(async () => {
    // Ara paket 09.29: beklenen teslimat aynı formla girilir; şubedeki sorumlu gelen miktarla kaydeder
    if (expected) {
      await api('/mal-kabul/beklenen', { method: 'POST', json: { businessId, branchId, warehouseId: warehouseId || null, counterpartyId, waybillNo: waybillNo.trim(), waybillDate, expectedDate: receivedDate, lines: valid.map((l) => ({ name: l.name.trim(), unit: l.unit.trim() || null, quantity: l.quantity.trim() })) } });
      await onSaved?.();
      onClose();
      return;
    }
    const r = await api<{ id: string }>('/mal-kabul', {
      method: 'POST',
      json: {
        businessId, branchId: branchId || null, warehouseId: warehouseId || null, counterpartyId, waybillNo: waybillNo.trim(), waybillDate, receivedDate, note: note.trim() || undefined,
        lines: valid.map((l) => ({ name: l.name.trim(), unit: l.unit.trim() || null, quantity: l.quantity.trim(), unitPrice: l.unitPrice.trim() ? l.unitPrice.trim().replace(/\./g, '').replace(',', '.') : null })),
      },
    });
    onClose();
    router.push(`/mal-kabul/${r.id}`);
  });
  const ready = businessId && counterpartyId && waybillNo.trim() && waybillDate && receivedDate && valid.length > 0 && (!expected || branchId);
  return (
    <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <div className="dj-form">
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => { setBusiness(e.target.value); setBranch(''); setWarehouse(''); }} required><SelectOptions items={businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="İşletme seçin" /></select>}</Field>
        <Field label="Tedarikçi" hint={cps.data && !suppliers.length ? 'Önce Cari hesaplar ekranında tedarikçi açın' : undefined}>{(id) => <SearchSelect id={id} label="Tedarikçi" value={counterpartyId} onChange={setCp} placeholder="Tedarikçi seçin" options={suppliers} />}</Field>
        <Field label="İrsaliye no">{(id) => <input id={id} value={waybillNo} onChange={(e) => setWaybillNo(e.target.value)} maxLength={60} required autoComplete="off" />}</Field>
        <Field label="İrsaliye tarihi">{(id) => <input id={id} type="date" value={waybillDate} max={today} onChange={(e) => setWaybillDate(e.target.value)} required />}</Field>
        <Field label={expected ? 'Beklenen teslim tarihi' : 'Teslim tarihi'}>{(id) => <input id={id} type="date" value={receivedDate} max={expected ? undefined : today} min={expected ? today : undefined} onChange={(e) => setReceivedDate(e.target.value)} required />}</Field>
        <Field label="Şube" optional={!expected} required={expected} hint={expected ? 'Malı teslim alacak şube' : 'Malın geldiği şube'}>{(id) => <SearchSelect id={id} label="Şube" value={branchId} onChange={setBranch} placeholder={businessId ? 'Şubesiz (merkez)' : 'Önce işletme'} options={branchOpts} />}</Field>
        <Field label="Depo" optional hint={businessId && whs.data && !whOpts.length ? 'Bu işletmede depo yok; “Depo ve stok” bölümünden ekleyebilirsiniz' : 'Seçilirse stoğa girer'}>{(id) => <select id={id} value={warehouseId} onChange={(e) => setWarehouse(e.target.value)} disabled={!whOpts.length}><option value="">Stok tutulmasın</option>{whOpts.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}</Field>
        <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}</Field>
      </div>
      <fieldset className="dj-lines">
        <legend>İrsaliye satırları</legend>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{expected ? 'Şube personeli fiyat görmez; yalnız ürün ve miktar.' : 'Birim fiyat isteğe bağlıdır (KDV hariç, TL). Girilirse fatura geldiğinde fiyat farkı kontrol edilir.'}</p>
        {lines.map((l, i) => (
          <div className="dj-line-row" key={i}>
            <Field label={`Ürün ${i + 1}`}>{(id) => <input id={id} value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} maxLength={200} placeholder="ör. Süt 1 L" />}</Field>
            <Field label="Miktar">{(id) => <input id={id} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} placeholder="0" />}</Field>
            <Field label="Birim">{(id) => <input id={id} value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} maxLength={20} list="dj-units" />}</Field>
            {expected ? null : <Field label="Birim fiyat">{(id) => <input id={id} inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} placeholder="—" />}</Field>}
            {lines.length > 1 ? <Button type="button" size="sm" aria-label={`Ürün ${i + 1} satırını kaldır`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Kaldır</Button> : null}
          </div>
        ))}
        <datalist id="dj-units"><option value="adet" /><option value="kg" /><option value="g" /><option value="lt" /><option value="ml" /><option value="koli" /><option value="paket" /></datalist>
        <div><Button type="button" size="sm" onClick={() => setLines((ls) => [...ls, emptyLine()])}>Satır ekle</Button></div>
      </fieldset>
      <p className="muted" style={{ margin: 0 }}>{expected ? `Kaydedilecek: ${valid.length} satır beklenen teslimat. Mal kabulü şubede gelen miktarla kaydedilince oluşur.` : `Kaydedilecek: ${valid.length} satır mal kabulü. Para hareketi oluşmaz; gider faturayla yazılır.`}</p>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button type="button" onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" busy={save.busy} disabled={!ready}>{expected ? 'Beklenen teslimatı kaydet' : 'Mal kabulünü kaydet'}</Button></div>
    </form>
  );
}

function StockSection({ canImport }: { canImport: boolean }) {
  const meta = useMeta();
  const whs = useApi<Warehouse[]>('/mal-kabul/depolar');
  const [warehouseId, setWarehouse] = useState('');
  const stock = useApi<{ items: StockRow[] }>(`/mal-kabul/stok${warehouseId ? `?warehouseId=${warehouseId}` : ''}`);
  const businesses = meta.businesses.filter((b) => !b.standalone);
  const [businessId, setBusiness] = useState(businesses.length === 1 ? businesses[0].id : '');
  const [name, setName] = useState('');
  const add = useSubmit(async () => {
    await api('/mal-kabul/depolar', { method: 'POST', json: { businessId, name: name.trim() } });
    setName('');
    await Promise.all([whs.reload(), stock.reload()]);
  });
  return (
    <div className="stack">
      <Card title="Stok" subtitle="Mal kabulü ve iadelerden oluşan temel stok. Satış ve tüketim düşümü Depo Operasyon veya ileride reçete ile yapılır.">
        <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
          <Field label="Depo">{(id) => <select id={id} value={warehouseId} onChange={(e) => setWarehouse(e.target.value)}><option value="">Tüm depolar</option>{(whs.data ?? []).map((w) => <option key={w.id} value={w.id}>{w.name} · {bizName(meta, w.businessId)}</option>)}</select>}</Field>
        </form>
        {stock.error ? <ErrorState error={stock.error} onRetry={stock.reload} /> : !stock.data ? <Loading /> : !stock.data.items.length ? (
          <EmptyState title="Stok kaydı yok" reason={whs.data?.length ? 'Depo seçilerek girilmiş mal kabulü yok.' : 'Henüz depo tanımlanmadı. Aşağıdan depo ekleyip mal kabulünde seçin.'} />
        ) : (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Ürün</th><th>Depo</th><th className="num">Miktar</th><th>Son hareket</th></tr></thead>
              <tbody>{stock.data.items.map((s) => <tr key={`${s.warehouseId}-${s.itemId}`}><td>{s.item}</td><td>{s.warehouse}</td><td className="num">{qtyText(s.quantity, s.unit)}</td><td>{date(s.lastDate)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </Card>
      {canImport ? (
        <Card title="Depo ekle" subtitle="Malın girdiği yer. Şubeye ait depo da tanımlayabilirsiniz.">
          <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void add.run(); }}>
            <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)} required><SelectOptions items={businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="İşletme seçin" /></select>}</Field>
            <Field label="Depo adı">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} placeholder="ör. Merkez depo" required />}</Field>
            {add.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Eklenemedi">{add.error.message}</Alert></div> : null}
            <div className="dj-form-actions"><Button variant="primary" type="submit" busy={add.busy} disabled={!businessId || name.trim().length < 2}>Depoyu ekle</Button></div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}

interface Expected { id: string; status: 'EXPECTED' | 'RECEIVED' | 'CANCELLED'; statusLabel: string; supplier: string; branchName: string; waybillNo: string; expectedDate: string | null; receiptId: string | null; lines: { name: string; unit: string; expected: string; received: string | null }[] }
const qtyTr = (v: string) => Number(v).toLocaleString('tr-TR', { maximumFractionDigits: 3 });

/**
 * Ara paket 09.29 — Beklenen teslimatlar: merkez irsaliye satırlarını önceden girer; şubede mal kabulü sorumlusuna
 * görev düşer. Şube gelen miktarı kaydedince mevcut mal kabulü oluşur (stok bir kez), fark incelemeye gider.
 */
function ExpectedSection({ canImport }: { canImport: boolean }) {
  const r = useApi<Expected[]>('/mal-kabul/beklenen');
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const cancel = async (id: string) => { setErr(null); try { await api(`/mal-kabul/beklenen/${id}/iptal`, { method: 'POST', json: {} }); await r.reload(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'İptal edilemedi'); } };
  return (
    <Card title="Beklenen teslimatlar" subtitle="Şubedeki mal kabulü sorumlusu gelen miktarı telefonundan kaydeder. Eksik veya fazla miktar inceleme kuyruğuna düşer." actions={canImport ? <Button variant="primary" size="sm" onClick={() => setAdding(true)}>Beklenen teslimat gir</Button> : undefined}>
      {err ? <Alert tone="critical" title={err} /> : null}
      {r.data.length ? (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead><tr><th>Tedarikçi / irsaliye</th><th>Şube</th><th>Beklenen</th><th>Kalemler (beklenen → gelen)</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
            <tbody>
              {r.data.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.supplier}</strong><br /><span className="dj-small muted">{d.waybillNo}</span></td>
                  <td>{d.branchName}</td>
                  <td>{d.expectedDate ? date(d.expectedDate) : '—'}</td>
                  <td className="dj-small">{d.lines.map((l) => `${l.name}: ${qtyTr(l.expected)}${l.received != null ? ` → ${qtyTr(l.received)}` : ''} ${l.unit}`).join(' · ')}</td>
                  <td><StatusBadge tone={d.status === 'RECEIVED' ? (d.lines.some((l) => l.received != null && Number(l.received) !== Number(l.expected)) ? 'warning' : 'good') : d.status === 'EXPECTED' ? 'info' : 'neutral'}>{d.status === 'RECEIVED' && d.lines.some((l) => l.received != null && Number(l.received) !== Number(l.expected)) ? 'Teslim alındı · fark var' : d.statusLabel}</StatusBadge></td>
                  <td>{d.receiptId ? <Link className="dj-btn" data-size="sm" href={`/mal-kabul/${d.receiptId}`}>Kabulü aç</Link> : d.status === 'EXPECTED' && canImport ? <Button size="sm" variant="ghost" onClick={() => void cancel(d.id)}>İptal et</Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="Beklenen teslimat yok" reason="Tedarikçiden mal gelecekse irsaliye satırlarını girin; şubede sorumluya görev düşer." action={canImport ? <Button onClick={() => setAdding(true)}>Beklenen teslimat gir</Button> : undefined} />}
      <Dialog open={adding} onClose={() => setAdding(false)} title="Beklenen teslimat gir">
        {adding ? <ReceiptForm expected onClose={() => setAdding(false)} onSaved={r.reload} /> : null}
      </Dialog>
    </Card>
  );
}
