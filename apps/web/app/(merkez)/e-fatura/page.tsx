'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { FormEvent, Suspense, useMemo, useRef, useState } from 'react';
import { api, ApiError, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, tl } from '@/lib/format';
import { DocumentsCard } from '@/components/documents';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SearchSelect, Segmented, SelectOptions, StatusBadge, useConfirm } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

type Status = 'PENDING' | 'POSTED' | 'IGNORED';
interface Row {
  id: string; businessId: string; direction: 'IN' | 'OUT'; number: string; issueDate: string; dueDate: string | null; typeCode: string | null; partyName: string; partyTaxId: string | null;
  counterpartyId: string | null; taxExclusive: string; taxAmount: string; withholding: string; payable: string; status: Status; journalId: string | null; ignoreReason: string | null; source: string;
  waybillNo: string | null; waybillDate: string | null; priceAlert?: boolean;
}
interface PriceInfo { previous: { id: string; number: string; issueDate: string; taxExclusive: string } | null; totalChangePct: string | null; changes: { name: string; unit: string | null; previousPrice: string; currentPrice: string; changePct: string }[]; alert: boolean }
interface List { counts: Record<Status, number>; items: Row[] }
interface Detail extends Omit<Row, 'counterpartyId'> {
  ettn: string; profile: string | null; partyIsPerson: boolean; ownCheck: 'MATCH' | 'MISMATCH' | 'UNVERIFIED'; vatEffect: string; fileName: string; postable: boolean; warnings: string[];
  lines: { name: string; quantity: string | null; unit: string | null; amount: string; taxPercent: string | null; unitPrice?: string | null }[];
  price: PriceInfo | null;
  journal: { id: string; date: string } | null;
  counterparty: { id: string; name: string; kind: string } | null;
  counterpartyCandidates: { id: string; name: string; kind: string }[];
  suggestion: { categoryId: string | null; reason: string | null };
  recurringCards: { id: string; name: string; categoryId: string; branchId: string | null; period: string; recorded: boolean }[];
}
interface UploadResult { created: { id: string; number: string; partyName: string; payable: string; counterpartyMatched: boolean }[]; duplicates: { file: string; number: string }[]; errors: { file: string; message: string }[] }

const TABS: { value: Status; label: string }[] = [
  { value: 'PENDING', label: 'Bekleyen' },
  { value: 'POSTED', label: 'Kaydedilen' },
  { value: 'IGNORED', label: 'Yok sayılan' },
];
const DIR_LABEL = { IN: 'Gelen (alış)', OUT: 'Giden (satış)' } as const;

export default function EInvoicePage() {
  return (
    <Suspense fallback={<Loading />}>
      <EInvoice />
    </Suspense>
  );
}

function EInvoice() {
  const params = useSearchParams();
  const meta = useMeta();
  const [status, setStatus] = useState<Status>('PENDING');
  const [businessId, setBusiness] = useState('');
  const qs = new URLSearchParams({ status });
  if (businessId) qs.set('businessId', businessId);
  const list = useApi<List>(`/e-fatura?${qs}`);
  // Başka ekrandan doğrudan fatura açma (ör. Ödenecekler › fiyat uyarısı): /e-fatura?fatura=<id>
  const linked = params.get('fatura');
  const [open, setOpen] = useState<string | null>(linked && /^[0-9a-f-]{36}$/i.test(linked) ? linked : null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const canImport = meta.permissions.includes('import');
  return (
    <>
      <PageHeader title="e-Fatura" description="NetteFatura veya başka entegratörden indirilen e-Fatura XML dosyaları. Fatura önce bekleyen listeye düşer; carisi ve gider kalemi seçilip onaylanınca borç veya alacak kaydı oluşur." />
      <ProcedureNote>
        <ol>
          <li>NetteFatura’da gelen veya giden faturaları seçip <strong>XML</strong> (veya XML’leri içeren ZIP) olarak indirin. PDF ve HTML görüntüler aktarılmaz.</li>
          <li>Faturanın ait olduğu işletmeyi ve yönünü seçip dosyaları yükleyin. Aynı fatura (ETTN) ikinci kez yüklenirse atlanır.</li>
          <li>Tedarikçi, vergi numarasıyla (VKN) ya da adı birebir aynıysa kendiliğinden cariye bağlanır. Bağlanmazsa onaylarken seçin veya yeni cari açın.</li>
          <li>Gelen fatura: gider KDV hariç tutarla, tedarikçi borcu ödenecek tutarla (KDV dahil, tevkifat düşülmüş) yazılır. KDV ayrı satırda izlenir, gider veya gelire karışmaz.</li>
          <li>Fatura Luca veya başka bir yolla zaten işlendiyse ya da satış POS/kasadan geliyorsa <strong>Yok say</strong> seçin; ikinci kayıt oluşmaz.</li>
        </ol>
      </ProcedureNote>
      <div className="stack">
        {canImport ? <UploadCard onDone={async (r) => { setResult(r); setStatus('PENDING'); await list.reload(); }} /> : <Alert tone="warning" title="Aktarım izniniz yok">e-Fatura yüklemek ve onaylamak için merkez yöneticisinden “içe aktarma” izni isteyin.</Alert>}
        {result ? <UploadSummary result={result} onOpen={setOpen} onClose={() => setResult(null)} /> : null}
        <Card title="Faturalar" actions={<Segmented label="Durum" value={status} onChange={setStatus} options={TABS.map((t) => ({ value: t.value, label: list.data ? `${t.label} (${list.data.counts[t.value]})` : t.label }))} />}>
          <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
            <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
          </form>
          <ErrorState error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && !list.data.items.length ? (
            <EmptyState
              title={status === 'PENDING' ? 'Bekleyen fatura yok' : status === 'POSTED' ? 'Henüz kaydedilen fatura yok' : 'Yok sayılan fatura yok'}
              reason={status === 'PENDING' ? 'NetteFatura’dan indirdiğiniz XML veya ZIP dosyasını yukarıdan yükleyin; faturalar burada onayınızı bekler.' : 'Bekleyen listesinden onayladığınız veya yok saydığınız faturalar burada görünür.'}
            />
          ) : null}
          {list.data?.items.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Fatura</th><th>Taraf</th><th>Tarih / vade</th><th className="num">KDV hariç</th><th className="num">Ödenecek</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                <tbody>
                  {list.data.items.map((r) => (
                    <tr key={r.id}>
                      <td><strong>{r.number}</strong> {r.priceAlert ? <StatusBadge tone="warning">Fiyat farkı</StatusBadge> : null}<div className="muted" style={{ fontSize: 12 }}>{DIR_LABEL[r.direction]} · {bizName(meta, r.businessId)}{r.typeCode && r.typeCode !== 'SATIS' ? ` · ${r.typeCode}` : ''}{r.waybillNo ? ` · irsaliye ${r.waybillNo}` : ''}</div></td>
                      <td>{r.partyName}<div style={{ fontSize: 12 }}>{r.counterpartyId ? <span className="muted">Cariye bağlı</span> : <StatusBadge tone="warning">Cari eşleşmedi</StatusBadge>}</div></td>
                      <td>{date(r.issueDate)}<div className="muted" style={{ fontSize: 12 }}>{r.dueDate ? `vade ${date(r.dueDate)}` : 'vade yok'}</div></td>
                      <td className="num"><Money value={r.taxExclusive} /></td>
                      <td className="num"><Money value={r.payable} />{Number(r.withholding) ? <div className="muted" style={{ fontSize: 12 }}>tevkifat {tl(r.withholding)}</div> : null}</td>
                      <td>
                        {r.status === 'POSTED' && r.journalId ? <Link className="dj-btn" data-size="sm" href={`/hareketler/${r.journalId}`}>Kaydı aç</Link> : null}
                        {r.status === 'IGNORED' ? <div className="muted" style={{ fontSize: 12, maxWidth: 220 }}>{r.ignoreReason}</div> : null}
                        <Button size="sm" variant={r.status === 'PENDING' ? 'primary' : 'ghost'} onClick={() => setOpen(r.id)}>{r.status === 'PENDING' ? 'İncele ve kaydet' : 'Ayrıntı'}</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
      </div>
      <Dialog open={!!open} onClose={() => setOpen(null)} title="e-Fatura">
        {open ? <InvoiceDetail id={open} canImport={canImport} onDone={async () => { setOpen(null); await list.reload(); }} /> : null}
      </Dialog>
    </>
  );
}

function UploadCard({ onDone }: { onDone: (r: UploadResult) => Promise<void> }) {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [names, setNames] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const up = useSubmit(async () => {
    const files = Array.from(fileRef.current?.files ?? []);
    if (!files.length) throw new ApiError(400, 'FILE', 'Dosya seçin');
    const fd = new FormData();
    fd.append('businessId', businessId);
    fd.append('direction', direction);
    fd.append('source', 'NetteFatura');
    for (const f of files) fd.append('files', f);
    const res = await fetch('/api/e-fatura/yukle', { method: 'POST', body: fd, credentials: 'same-origin' });
    const body = await res.json();
    if (!res.ok) throw new ApiError(res.status, body.code, body.message, body.details);
    if (fileRef.current) fileRef.current.value = '';
    setNames([]);
    await onDone(body as UploadResult);
  });
  return (
    <Card title="Fatura dosyası yükle" subtitle="e-Fatura XML veya XML’leri içeren ZIP. Tek seferde en fazla 50 dosya / 500 fatura.">
      <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void up.run(); }}>
        <Field label="İşletme" hint="Faturanın alıcısı (gelen) veya düzenleyeni (giden) olan işletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)} required><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="İşletme seçin" /></select>}</Field>
        <Field label="Yön">{(id) => (
          <select id={id} value={direction} onChange={(e) => setDirection(e.target.value as 'IN' | 'OUT')}>
            <option value="IN">Gelen fatura (alış, gider)</option>
            <option value="OUT">Giden fatura (satış)</option>
          </select>
        )}</Field>
        <Field label="Dosyalar" hint={names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` ve ${names.length - 3} dosya daha` : '') : '.xml veya .zip'}>{(id) => <input id={id} ref={fileRef} type="file" accept=".xml,.zip,application/xml,text/xml,application/zip" multiple required onChange={(e) => setNames(Array.from(e.target.files ?? []).map((f) => f.name))} />}</Field>
        {up.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Yüklenemedi">{up.error.message}</Alert></div> : null}
        <div className="dj-form-actions"><Button variant="primary" type="submit" busy={up.busy} disabled={!businessId || !names.length}>Faturaları yükle</Button></div>
      </form>
    </Card>
  );
}

function UploadSummary({ result, onOpen, onClose }: { result: UploadResult; onOpen: (id: string) => void; onClose: () => void }) {
  const tone = result.errors.length ? 'warning' : 'good';
  return (
    <Alert tone={tone} title={`${result.created.length} fatura bekleyen listeye eklendi${result.duplicates.length ? `, ${result.duplicates.length} mükerrer atlandı` : ''}${result.errors.length ? `, ${result.errors.length} dosya okunamadı` : ''}`}>
      {result.created.length ? <p style={{ margin: '4px 0' }}>{result.created.filter((c) => !c.counterpartyMatched).length ? `${result.created.filter((c) => !c.counterpartyMatched).length} faturanın carisi eşleşmedi; onaylarken seçin veya yeni cari açın.` : 'Tüm faturalar mevcut carilere bağlandı.'}</p> : null}
      {result.duplicates.length ? <p style={{ margin: '4px 0' }}>Daha önce yüklenen: {result.duplicates.slice(0, 5).map((d) => d.number).join(', ')}{result.duplicates.length > 5 ? '…' : ''}</p> : null}
      {result.errors.length ? <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{result.errors.slice(0, 10).map((e, i) => <li key={i}><strong>{e.file}</strong>: {e.message}</li>)}</ul> : null}
      <div className="row" style={{ gap: 6, marginTop: 6 }}>
        {result.created.length === 1 ? <Button size="sm" variant="primary" onClick={() => onOpen(result.created[0].id)}>Faturayı incele</Button> : null}
        <Button size="sm" variant="ghost" onClick={onClose}>Kapat</Button>
      </div>
    </Alert>
  );
}

function InvoiceDetail({ id, canImport, onDone }: { id: string; canImport: boolean; onDone: () => Promise<void> }) {
  const d = useApi<Detail>(`/e-fatura/${id}`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!d.data) return <Loading />;
  return <DetailBody d={d.data} canImport={canImport} onDone={onDone} />;
}

function DetailBody({ d, canImport, onDone }: { d: Detail; canImport: boolean; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const cats = useApi<{ items: { id: string; name: string; kind: string; active: boolean }[] }>(d.direction === 'IN' ? '/gider-kalemleri' : null);
  const [key] = useState(newKey());
  const openCards = d.recurringCards.filter((c) => !c.recorded);
  const [cardId, setCard] = useState(openCards.length === 1 ? openCards[0].id : '');
  const [cpMode, setCpMode] = useState<'existing' | 'new'>(d.counterparty ? 'existing' : 'new');
  const [counterpartyId, setCp] = useState(d.counterparty?.id ?? '');
  const [categoryId, setCat] = useState(d.suggestion.categoryId ?? '');
  const [branchId, setBranch] = useState('');
  const [allocation, setAllocation] = useState<'CENTER' | 'UNALLOCATED'>('UNALLOCATED');
  const [confirmSale, setConfirmSale] = useState(false);
  const [reason, setReason] = useState('');
  const [waybillNo, setWaybillNo] = useState(d.waybillNo ?? '');
  const [waybillDate, setWaybillDate] = useState(d.waybillDate ?? '');
  const [confirmEl, confirm] = useConfirm();
  const card = d.recurringCards.find((c) => c.id === cardId);
  const catOptions = useMemo(() => (cats.data?.items ?? []).filter((c) => c.active && c.name !== 'Personel maaşı').map((c) => ({ id: c.id, name: c.kind === 'COGS' ? `${c.name} (maliyet)` : c.name })), [cats.data]);
  const save = useSubmit(async () => {
    await api(`/e-fatura/${d.id}/onayla`, {
      method: 'POST',
      json: {
        idempotencyKey: key,
        ...(cpMode === 'new' ? { createCounterparty: true } : { counterpartyId }),
        ...(card ? { recurringExpenseId: card.id } : { categoryId: d.direction === 'IN' ? categoryId : undefined, branchId: branchId || null, allocation: branchId ? undefined : allocation }),
        confirmNoOtherSale: d.direction === 'OUT' ? confirmSale : undefined,
        ...(d.direction === 'IN' ? { waybillNo: waybillNo.trim() || null, waybillDate: waybillNo.trim() && waybillDate ? waybillDate : null } : {}),
      },
    });
    await onDone();
  });
  const ignore = useSubmit(async () => {
    await api(`/e-fatura/${d.id}/yoksay`, { method: 'POST', json: { reason } });
    await onDone();
  });
  const undo = useSubmit(async (why: string) => {
    await api(`/e-fatura/${d.id}/geri-al`, { method: 'POST', json: { reason: why } });
    await onDone();
  });
  const ready = (cpMode === 'new' || counterpartyId) && (d.direction === 'OUT' ? confirmSale : card || categoryId);
  return (
    <div className="stack">
      <dl className="dj-dl">
        <dt>Fatura</dt><dd><strong>{d.number}</strong> · {DIR_LABEL[d.direction]}{d.typeCode ? ` · ${d.typeCode}` : ''}{d.profile ? ` · ${d.profile}` : ''}</dd>
        <dt>{d.direction === 'IN' ? 'Tedarikçi' : 'Müşteri'}</dt><dd>{d.partyName}{d.partyTaxId ? <span className="muted"> · VKN {d.partyTaxId}</span> : d.partyIsPerson ? <span className="muted"> · gerçek kişi</span> : null}</dd>
        <dt>İşletme</dt><dd>{bizName(meta, d.businessId)} {d.ownCheck === 'MATCH' ? <StatusBadge tone="good">VKN eşlemesiyle uyumlu</StatusBadge> : d.ownCheck === 'MISMATCH' ? <StatusBadge tone="critical">VKN uyuşmuyor</StatusBadge> : <span className="muted">(hukuki eşleme doğrulanmadı)</span>}</dd>
        <dt>Tarih</dt><dd>{date(d.issueDate)}{d.dueDate ? ` · vade ${date(d.dueDate)}` : ' · vade belirtilmemiş'}</dd>
        <dt>KDV hariç</dt><dd><Money value={d.taxExclusive} /></dd>
        <dt>KDV</dt><dd><Money value={d.taxAmount} />{Number(d.withholding) ? <> · tevkifat <Money value={d.withholding} /></> : null}</dd>
        <dt>Ödenecek</dt><dd><strong><Money value={d.payable} /></strong></dd>
        {d.waybillNo ? <><dt>İrsaliye</dt><dd>{d.waybillNo}{d.waybillDate ? ` · ${date(d.waybillDate)}` : ''}</dd></> : null}
        {d.price?.previous ? (
          <><dt>Önceki fatura</dt><dd>{d.price.previous.number} · {date(d.price.previous.issueDate)} · KDV hariç <Money value={d.price.previous.taxExclusive} />{d.price.totalChangePct !== null ? <> · <strong>{Number(d.price.totalChangePct) > 0 ? '+' : '−'}%{Math.abs(Number(d.price.totalChangePct)).toLocaleString('tr-TR')}</strong></> : null}</dd></>
        ) : null}
      </dl>
      {d.price?.changes.length ? (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <caption className="sr-only">Birim fiyatı değişen kalemler</caption>
            <thead><tr><th>Fiyatı değişen kalem</th><th className="num">Önceki birim fiyat</th><th className="num">Bu fatura</th><th className="num">Değişim</th></tr></thead>
            <tbody>{d.price.changes.map((c) => <tr key={c.name}><td>{c.name}{c.unit ? <span className="muted"> ({c.unit})</span> : null}</td><td className="num"><Money value={c.previousPrice} /></td><td className="num"><Money value={c.currentPrice} /></td><td className="num"><StatusBadge tone="warning">{Number(c.changePct) > 0 ? '+' : '−'}%{Math.abs(Number(c.changePct)).toLocaleString('tr-TR')}</StatusBadge></td></tr>)}</tbody>
          </table>
        </div>
      ) : null}
      {d.lines.length ? (
        <details className="dj-advanced"><summary>Fatura satırları ({d.lines.length})</summary>
          <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Mal / hizmet</th><th className="num">Miktar</th><th className="num">Birim fiyat</th><th className="num">KDV %</th><th className="num">Tutar</th></tr></thead>
            <tbody>{d.lines.map((l, i) => <tr key={i}><td>{l.name}</td><td className="num">{l.quantity ? `${Number(l.quantity).toLocaleString('tr-TR')} ${l.unit ?? ''}` : '—'}</td><td className="num">{l.unitPrice ? <Money value={l.unitPrice} /> : '—'}</td><td className="num">{l.taxPercent ?? '—'}</td><td className="num"><Money value={l.amount} /></td></tr>)}</tbody></table></div>
        </details>
      ) : null}
      {d.warnings.map((w, i) => <Alert key={i} tone="warning" title="Kontrol edin">{w}</Alert>)}
      <DocumentsCard target={{ eInvoiceId: d.id }} defaultKind="INVOICE" />

      {d.status === 'PENDING' && canImport ? (
        <>
          <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
            <Field label="Cari">{(id) => (
              <select id={id} value={cpMode === 'new' ? '__new' : counterpartyId} onChange={(e) => { if (e.target.value === '__new') setCpMode('new'); else { setCpMode('existing'); setCp(e.target.value); } }}>
                <option value="">Cari seçin</option>
                <option value="__new">Yeni cari aç: {d.partyName}</option>
                {d.counterpartyCandidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}</Field>
            {d.direction === 'IN' && d.recurringCards.length ? (
              <Field label="Masraf kartı" optional hint={card ? `${card.period} dönemi bu faturayla kapanır; kalem ve şube karttan alınır` : 'Bağlarsanız kartın bu ayı “kaydedildi” olur'}>{(id) => (
                <select id={id} value={cardId} onChange={(e) => setCard(e.target.value)}>
                  <option value="">Karta bağlama</option>
                  {d.recurringCards.map((c) => <option key={c.id} value={c.id} disabled={c.recorded}>{c.name}{c.recorded ? ' (bu ay zaten kaydedildi)' : ''}</option>)}
                </select>
              )}</Field>
            ) : null}
            {d.direction === 'IN' && !card ? (
              <Field label="Gider kalemi" hint={d.suggestion.reason ? `Öneri: ${d.suggestion.reason}` : undefined}>{(id) => <SearchSelect id={id} label="Kalem" value={categoryId} onChange={setCat} placeholder="Kalem seçin" options={catOptions} />}</Field>
            ) : null}
            {!card ? <Field label="Şube" optional hint="Boşsa şubesiz">{(id) => <SearchSelect id={id} label="Şube" value={branchId} onChange={setBranch} placeholder="Şubesiz" options={meta.branches.filter((b) => b.businessId === d.businessId).map((b) => ({ id: b.id, name: b.name }))} />}</Field> : <p className="muted" style={{ margin: 0 }}>{card.branchId ? `Şube: ${branchName(meta, card.branchId)}` : 'Kart şubesiz'}</p>}
            {d.direction === 'IN' ? <Field label="İrsaliye no" optional hint={d.waybillNo ? 'Faturadan okundu' : 'Malzeme alımında sevk irsaliyesi'}>{(id) => <input id={id} value={waybillNo} onChange={(e) => setWaybillNo(e.target.value)} maxLength={60} />}</Field> : null}
            {d.direction === 'IN' && waybillNo.trim() ? <Field label="İrsaliye tarihi" optional>{(id) => <input id={id} type="date" value={waybillDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setWaybillDate(e.target.value)} />}</Field> : null}
            {!card && !branchId ? <Field label="Şubesiz tutarın niteliği">{(id) => <select id={id} value={allocation} onChange={(e) => setAllocation(e.target.value as 'CENTER' | 'UNALLOCATED')}><option value="UNALLOCATED">Henüz dağıtılmadı</option><option value="CENTER">Gerçekten merkeze ait</option></select>}</Field> : null}
            {d.direction === 'OUT' ? (
              <label style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <input type="checkbox" checked={confirmSale} onChange={(e) => setConfirmSale(e.target.checked)} />
                <span>Bu satış POS, kasa veya başka bir aktarımla gelir olarak kaydedilmedi. (Kaydedildiyse faturayı yok sayın.)</span>
              </label>
            ) : null}
            <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>
              {d.direction === 'IN'
                ? <>Kaydedilecek: gider {tl(d.taxExclusive)} (KDV hariç), KDV {tl(d.vatEffect)} ayrı satırda, tedarikçiye borç {tl(d.payable)}{d.dueDate ? `, vade ${date(d.dueDate)}` : ''}.</>
                : <>Kaydedilecek: gelir {tl(d.taxExclusive)} (KDV hariç), KDV {tl(d.vatEffect)} ayrı satırda, müşteriden alacak {tl(d.payable)}{d.dueDate ? `, vade ${date(d.dueDate)}` : ''}.</>}
            </p>
            {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
            <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!d.postable || !ready}>Faturayı kaydet</Button></div>
          </form>
          <details className="dj-advanced">
            <summary>Faturayı yok say</summary>
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void ignore.run(); }}>
              <Field label="Gerekçe" hint="ör. Luca üzerinden işlendi, satış POS’tan kayıtlı">{(id) => <input id={id} value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={300} required />}</Field>
              {ignore.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Yok sayılamadı">{ignore.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button type="submit" busy={ignore.busy} disabled={reason.trim().length < 5}>Faturayı yok say</Button></div>
            </form>
          </details>
        </>
      ) : null}
      {d.status === 'POSTED' ? <p style={{ margin: 0 }}>Kaydedildi{d.journal ? <> · <Link href={`/hareketler/${d.journal.id}`}>kaydı aç</Link></> : null}</p> : null}
      {d.status === 'IGNORED' ? <p style={{ margin: 0 }}>Yok sayıldı: {d.ignoreReason}</p> : null}
      {d.status !== 'PENDING' && canImport ? (
        <div>
          {undo.error ? <Alert tone="critical" title="Geri alınamadı">{undo.error.message}</Alert> : null}
          <Button busy={undo.busy} onClick={async () => {
            const ok = await confirm({
              title: d.status === 'POSTED' ? 'Fatura kaydını geri al' : 'Yok saymayı geri al',
              confirmLabel: 'Geri al',
              message: <p style={{ margin: 0 }}>{d.status === 'POSTED' ? 'Kayıt silinmez; bugünün tarihiyle gerekçeli ters kaydı oluşturulur ve fatura yeniden bekleyen listeye döner.' : 'Fatura yeniden bekleyen listeye döner.'}</p>,
              undo: d.status === 'POSTED' ? 'Faturayı yeniden kaydedebilirsiniz.' : 'Faturayı yeniden yok sayabilirsiniz.',
            });
            if (ok) void undo.run(d.status === 'POSTED' ? 'Fatura kaydı e-Fatura ekranından geri alındı' : 'Yok sayma geri alındı');
          }}>{d.status === 'POSTED' ? 'Kaydı geri al' : 'Yok saymayı geri al'}</Button>
        </div>
      ) : null}
      <p className="muted" style={{ fontSize: 12, margin: 0 }}>ETTN {d.ettn} · {d.source} · {d.fileName}</p>
      {confirmEl}
    </div>
  );
}
