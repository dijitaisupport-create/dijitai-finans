'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { api, ApiError } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, dateTime } from '@/lib/format';
import { DeliveryStatus, DeliverySummary, ReceiveForm, qtyText as qtyFmt, receiveBody, type DeliveryLine, type DeliveryView, type ReceiveResult } from '@/components/delivery-receive';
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
  const [sender, setSender] = useState<'SUPPLIER' | 'WAREHOUSE'>('SUPPLIER');
  const [senderWh, setSenderWh] = useState('');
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
      const from = sender === 'SUPPLIER' ? { counterpartyId, warehouseId: warehouseId || null, waybillNo: waybillNo.trim() } : { senderWarehouseId: senderWh, waybillNo: waybillNo.trim() || null };
      await api('/mal-kabul/beklenen', { method: 'POST', json: { businessId, branchId, ...from, waybillDate, expectedDate: receivedDate, lines: valid.map((l) => ({ name: l.name.trim(), unit: l.unit.trim() || null, quantity: l.quantity.trim() })) } });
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
  const fromWh = expected && sender === 'WAREHOUSE';
  const ready = businessId && (fromWh ? senderWh : counterpartyId && waybillNo.trim()) && waybillDate && receivedDate && valid.length > 0 && (!expected || branchId);
  return (
    <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <div className="dj-form">
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => { setBusiness(e.target.value); setBranch(''); setWarehouse(''); }} required><SelectOptions items={businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="İşletme seçin" /></select>}</Field>
        {expected ? <Field label="Gönderen" hint={fromWh ? 'Depodan sevk: stok hareketi depo sisteminde (Holy Cup Master) kalır, burada yalnız teslim denetlenir' : 'Tedarikçiden gelen mal: teslimde mal kabulü ve stok bir kez işlenir'}>{(id) => <select id={id} value={sender} onChange={(e) => setSender(e.target.value as 'SUPPLIER' | 'WAREHOUSE')}><option value="SUPPLIER">Tedarikçi</option><option value="WAREHOUSE">Merkez depo</option></select>}</Field> : null}
        {fromWh ? (
          <Field label="Gönderen depo">{(id) => <select id={id} value={senderWh} onChange={(e) => setSenderWh(e.target.value)} required><option value="">Depo seçin</option>{whOpts.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}</Field>
        ) : (
          <Field label="Tedarikçi" hint={cps.data && !suppliers.length ? 'Önce Cari hesaplar ekranında tedarikçi açın' : undefined}>{(id) => <SearchSelect id={id} label="Tedarikçi" value={counterpartyId} onChange={setCp} placeholder="Tedarikçi seçin" options={suppliers} />}</Field>
        )}
        <Field label="İrsaliye no" optional={fromWh} hint={fromWh ? 'Boş bırakılırsa sevkiyat numarası kullanılır' : undefined}>{(id) => <input id={id} value={waybillNo} onChange={(e) => setWaybillNo(e.target.value)} maxLength={60} required={!fromWh} autoComplete="off" />}</Field>
        <Field label="İrsaliye tarihi">{(id) => <input id={id} type="date" value={waybillDate} max={today} onChange={(e) => setWaybillDate(e.target.value)} required />}</Field>
        <Field label={expected ? 'Beklenen teslim tarihi' : 'Teslim tarihi'}>{(id) => <input id={id} type="date" value={receivedDate} max={expected ? undefined : today} min={expected ? today : undefined} onChange={(e) => setReceivedDate(e.target.value)} required />}</Field>
        <Field label="Şube" optional={!expected} required={expected} hint={expected ? 'Malı teslim alacak şube' : 'Malın geldiği şube'}>{(id) => <SearchSelect id={id} label="Şube" value={branchId} onChange={setBranch} placeholder={businessId ? 'Şubesiz (merkez)' : 'Önce işletme'} options={branchOpts} />}</Field>
        {fromWh ? null : <Field label="Depo" optional hint={businessId && whs.data && !whOpts.length ? 'Bu işletmede depo yok; “Depo ve stok” bölümünden ekleyebilirsiniz' : 'Seçilirse stoğa girer'}>{(id) => <select id={id} value={warehouseId} onChange={(e) => setWarehouse(e.target.value)} disabled={!whOpts.length}><option value="">Stok tutulmasın</option>{whOpts.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>}</Field>}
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
      <p className="muted" style={{ margin: 0 }}>{expected ? `Kaydedilecek: ${valid.length} satır sevkiyat. Her sevkiyata numara ve teslimat QR’ı verilir; şubede teslim alınınca kaydedilir.` : `Kaydedilecek: ${valid.length} satır mal kabulü. Para hareketi oluşmaz; gider faturayla yazılır.`}</p>
      {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
      <div className="dj-form-actions"><Button type="button" onClick={onClose}>Vazgeç</Button><Button variant="primary" type="submit" busy={save.busy} disabled={!ready}>{expected ? 'Sevkiyatı kaydet' : 'Mal kabulünü kaydet'}</Button></div>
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

interface Expected { id: string; shipmentNo: string; status: string; statusLabel: string; supplier: string; senderKind: 'SUPPLIER' | 'WAREHOUSE'; source: string; stockOwner: string; branchName: string; waybillNo: string; expectedDate: string | null; lines: DeliveryLine[] }
type ShipDetail = DeliveryView & { qr: string; source: string; externalRef: string | null; stockOwner: string; events: { stage: string; label: string; actor: string | null; note: string | null; at: string }[]; receipts: { id: string; seq: number; outcomeLabel: string; methodLabel: string; receivedBy: string; at: string; note: string | null; hasPhoto: boolean; goodsReceiptId: string | null; goodsReceiptCancelled: boolean; review: { statusLabel: string; resolution: string | null } | null; lines: { name: string; accepted: string; damaged: string; excess: string; missing: string }[] }[] };

/**
 * 09.29 + 09.30 Sevkiyatlar (beklenen teslimatlar): her sevkiyatın numarası ve teslimat QR'ı vardır. Şubede kayıtlı
 * telefon, kart + PIN (terminal) veya merkezden teslim alınır. Tedarikçi teslimatında mal kabulü ve stok bir kez
 * işlenir; depo/Holy Cup Master sevkiyatında stok o sistemde kalır, burada yalnız teslim denetlenir.
 */
function ExpectedSection({ canImport }: { canImport: boolean }) {
  const r = useApi<Expected[]>('/mal-kabul/beklenen');
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  return (
    <Card title="Sevkiyatlar ve beklenen teslimatlar" subtitle="Şubede teslim alan kişi doğrulanır; eksik, fazla veya hasarlı ürün inceleme kuyruğuna düşer." actions={canImport ? <Button variant="primary" size="sm" onClick={() => setAdding(true)}>Sevkiyat gir</Button> : undefined}>
      {r.data.length ? (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <thead><tr><th>Sevkiyat</th><th>Gönderen</th><th>Alıcı şube</th><th>Beklenen</th><th>Kalem</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
            <tbody>
              {r.data.map((d) => (
                <tr key={d.id}>
                  <td className="dj-pass-serial">{d.shipmentNo}<br /><span className="dj-small muted">{d.waybillNo}</span></td>
                  <td>{d.supplier}<br /><span className="dj-small muted">{d.source === 'HOLY_CUP_MASTER' ? 'Holy Cup Master' : d.senderKind === 'WAREHOUSE' ? 'Depo' : 'Tedarikçi'}</span></td>
                  <td>{d.branchName}</td>
                  <td>{d.expectedDate ? date(d.expectedDate) : '—'}</td>
                  <td className="num">{d.lines.length}</td>
                  <td><DeliveryStatus status={d.status} label={d.statusLabel} /></td>
                  <td><Button size="sm" onClick={() => setOpenId(d.id)}>Aç</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <EmptyState title="Sevkiyat yok" reason="Tedarikçiden veya merkez depodan mal gelecekse ürünleri ve miktarları girin; şubede sorumluya görev düşer." action={canImport ? <Button onClick={() => setAdding(true)}>Sevkiyat gir</Button> : undefined} />}
      <Dialog open={adding} onClose={() => setAdding(false)} title="Sevkiyat gir">
        {adding ? <ReceiptForm expected onClose={() => setAdding(false)} onSaved={r.reload} /> : null}
      </Dialog>
      <Dialog open={!!openId} onClose={() => { setOpenId(null); void r.reload(); }} title="Sevkiyat">
        {openId ? <ShipmentDetail id={openId} canImport={canImport} onChanged={r.reload} /> : null}
      </Dialog>
    </Card>
  );
}

const STAGES = [{ value: 'PREPARED', label: 'Hazırlayan' }, { value: 'DISPATCHED', label: 'Depodan çıkaran' }, { value: 'CARRIED', label: 'Taşıyan' }] as const;

function ShipmentDetail({ id, canImport, onChanged }: { id: string; canImport: boolean; onChanged: () => Promise<void> | void }) {
  const r = useApi<ShipDetail>(`/mal-kabul/beklenen/${id}`);
  const [qrImg, setQrImg] = useState<string | null>(null);
  const [stage, setStage] = useState<'PREPARED' | 'DISPATCHED' | 'CARRIED'>('PREPARED');
  const [actor, setActor] = useState('');
  const [receiving, setReceiving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const qr = r.data?.qr;
  useEffect(() => {
    let alive = true;
    if (qr) void QRCode.toDataURL(qr, { margin: 1, width: 320, errorCorrectionLevel: 'M' }).then((u) => { if (alive) setQrImg(u); });
    return () => { alive = false; };
  }, [qr]);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await r.reload(); await onChanged(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'İşlem yapılamadı'); } };
  return (
    <div className="stack dj-ship-detail">
      {err ? <Alert tone="critical" title={err} /> : null}
      <div className="dj-ship-head">
        <DeliverySummary d={d} />
        {qrImg ? (
          <figure className="dj-ship-qr" style={{ margin: 0 }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- tarayıcıda üretilen data: QR */}
            <img src={qrImg} alt={`${d.shipmentNo} teslimat QR kodu`} width={160} height={160} />
            <figcaption className="dj-small muted">Teslimat QR’ı · {d.shipmentNo}</figcaption>
            <Button size="sm" className="dj-noprint" onClick={() => window.print()}>Sevk belgesini yazdır</Button>
          </figure>
        ) : null}
      </div>
      {d.stockOwner === 'EXTERNAL' ? <p className="dj-small muted" style={{ margin: 0 }}>Stok hareketi gönderen sistemde ({d.source === 'HOLY_CUP_MASTER' ? 'Holy Cup Master' : 'depo'}) işlenir; Finans yalnız teslimi ve farkı denetler.</p> : null}
      <section className="dj-noprint stack" style={{ gap: 8 }}>
        <h3 style={{ margin: 0 }}>Teslimat geçmişi</h3>
        <ul className="dj-task-list">
          {d.events.map((e, i) => <li key={`e${i}`}><span><strong>{e.label}</strong>{e.actor ? ` · ${e.actor}` : ''}<br /><span className="dj-small muted">{dateTime(e.at)}{e.note ? ` · ${e.note}` : ''}</span></span></li>)}
          {d.receipts.map((x) => (
            <li key={x.id}>
              <span>
                <strong>{x.outcomeLabel}</strong> · {x.receivedBy} · {x.methodLabel}
                <br /><span className="dj-small muted">{dateTime(x.at)}{x.note ? ` · ${x.note}` : ''}{x.hasPhoto ? ' · fotoğraflı' : ''}</span>
                <br /><span className="dj-small">{x.lines.map((l) => [`${l.name}: ${qtyFmt(l.accepted)} alındı`, Number(l.missing) ? `${qtyFmt(l.missing)} eksik` : '', Number(l.damaged) ? `${qtyFmt(l.damaged)} hasarlı` : '', Number(l.excess) ? `${qtyFmt(l.excess)} fazla` : ''].filter(Boolean).join(', ')).join(' · ')}</span>
                {x.review ? <><br /><StatusBadge tone={x.review.statusLabel === 'İncelemede' ? 'warning' : 'good'}>Fark: {x.review.statusLabel}</StatusBadge>{x.review.resolution ? <span className="dj-small muted"> {x.review.resolution}</span> : null}</> : null}
                {x.goodsReceiptId ? <><br /><Link className="dj-small" href={`/mal-kabul/${x.goodsReceiptId}`}>Mal kabulünü aç{x.goodsReceiptCancelled ? ' (iptal edildi)' : ''}</Link></> : null}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {canImport && d.canReceive ? (
        <section className="dj-noprint stack" style={{ gap: 8 }}>
          <h3 style={{ margin: 0 }}>Aşama ekle <span className="dj-small muted">(isteğe bağlı)</span></h3>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label="Aşama">{(fid) => <select id={fid} value={stage} onChange={(e) => setStage(e.target.value as typeof stage)}>{STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select>}</Field>
            <Field label="Kişi">{(fid) => <input id={fid} value={actor} maxLength={80} onChange={(e) => setActor(e.target.value)} />}</Field>
            <Button disabled={actor.trim().length < 2} onClick={() => void act(async () => { await api(`/mal-kabul/beklenen/${id}/asama`, { method: 'POST', json: { stage, actorName: actor.trim() } }); setActor(''); })}>Aşamayı kaydet</Button>
          </div>
          {receiving ? <ReceiveForm d={d} send={(p, photo) => api<ReceiveResult>(`/mal-kabul/beklenen/${id}/kabul`, { method: 'POST', ...receiveBody(p, photo) })} onDone={() => { void r.reload(); void onChanged(); }} /> : (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Button onClick={() => setReceiving(true)}>Merkezde teslim al</Button>
              {d.status === 'EXPECTED' ? <Button variant="ghost" onClick={() => void act(() => api(`/mal-kabul/beklenen/${id}/iptal`, { method: 'POST', json: {} }))}>Sevkiyatı iptal et</Button> : null}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
