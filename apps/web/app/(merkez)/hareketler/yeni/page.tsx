'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { FormEvent, Suspense, useMemo, useState } from 'react';
import { api, ApiError, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { tl } from '@/lib/format';
import { Alert, Button, Card, Field, Loading, MoneyInput, normalizeAmount, PageHeader, SelectOptions, SearchSelect } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

const TYPES = [
  { v: 'CASH_SALE', l: 'Nakit / havale satış', d: 'Kafe nakit satışı, otopark günlük hasılatı. Gelir ve kasa/banka aynı anda oluşur.', acc: ['CASH', 'BANK'] },
  { v: 'CARD_SALE', l: 'Kartlı satış', d: 'Gelir bugün oluşur; tutar bankaya geçene kadar “bekleyen POS” olarak izlenir.', acc: ['POS_PENDING'] },
  { v: 'CREDIT_SALE', l: 'Vadeli satış (alacak)', d: 'Gelir bugün oluşur, müşteriden alacak açılır. Ödeme gelince “Tahsilat” ile kapatılır; ikinci gelir yaratılmaz.', acc: [] },
  { v: 'RETURN', l: 'İade / indirim', d: 'Net satıştan bir kez düşülür.', acc: ['CASH', 'BANK'] },
  { v: 'EXPENSE_PAID', l: 'Peşin gider', d: 'Gider ve ödeme aynı gün.', acc: ['CASH', 'BANK'] },
  { v: 'EXPENSE_ACCRUED', l: 'Vadeli gider (fatura)', d: 'Gider dönemine yazılır, ödeme sonra “borç ödemesi” ile girilir.', acc: [] },
  { v: 'COST_PAID', l: 'Peşin maliyet (SMM)', d: 'Satılan ürün/hizmet maliyeti, peşin.', acc: ['CASH', 'BANK'] },
  { v: 'COST_ACCRUED', l: 'Vadeli maliyet (SMM)', d: 'Tedarikçi faturası, ödeme sonra.', acc: [] },
  { v: 'PAYABLE_PAYMENT', l: 'Borç ödemesi', d: 'Daha önce kaydedilmiş vadeli gider/maliyetin ödemesi. Yeniden gider yazılmaz.', acc: ['CASH', 'BANK'] },
  { v: 'RENT_ACCRUAL', l: 'Kira tahakkuku (kiraya veren)', d: 'Dönem kira geliri ve alacak oluşur.', acc: [] },
  { v: 'COLLECTION', l: 'Tahsilat', d: 'Alacak kapanır, nakit girer. Kısmi tahsilat desteklenir.', acc: ['CASH', 'BANK'] },
  { v: 'OWNER_DRAW', l: 'Elden nakit çıkışı', d: 'Kasadan elden alınan para. Gider değildir; elden nakit hesabında izlenir, kasa defterinde ayrı görünür.', acc: ['CASH', 'BANK'] },
  { v: 'OWNER_CONTRIBUTION', l: 'Elden nakit girişi', d: 'Kasaya elden konan para (satış değil). Gelir değildir; satış hasılatı için Nakit satışı seçin.', acc: ['CASH', 'BANK'] },
  { v: 'OPENING', l: 'Açılış bakiyesi', d: 'Gelir değildir. Onay izni gerekir.', acc: ['CASH', 'BANK'] },
] as const;


const CP_TYPES = ['CREDIT_SALE', 'EXPENSE_ACCRUED', 'COST_ACCRUED', 'EXPENSE_PAID', 'COST_PAID', 'PAYABLE_PAYMENT', 'RENT_ACCRUAL', 'COLLECTION'];
const DUE_TYPES = ['CREDIT_SALE', 'EXPENSE_ACCRUED', 'COST_ACCRUED', 'RENT_ACCRUAL'];
const RECEIVABLE_TYPES = ['CREDIT_SALE', 'RENT_ACCRUAL', 'COLLECTION'];
const SALE_TYPES = ['CASH_SALE', 'CARD_SALE', 'CREDIT_SALE'];
/** Belge durumu sorulan türler (gerçek ödeme/tahsilat ya da gider) */
const DOC_TYPES = ['CASH_SALE', 'CARD_SALE', 'CREDIT_SALE', 'RETURN', 'EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED', 'PAYABLE_PAYMENT', 'COLLECTION'];

interface Cp { id: string; name: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH'; active: boolean }
interface Lease { id: string; businessId: string; property: string; lesseeName: string; monthlyRent: string; outstanding: string }

export default function NewEntry() {
  return (
    <Suspense fallback={<Loading />}>
      <KeyedForm />
    </Suspense>
  );
}

/** + İşlem menüsünden aynı sayfada başka tür seçilirse form o türle yeniden açılır */
function KeyedForm() {
  const params = useSearchParams();
  return <NewEntryForm key={params.toString()} />;
}

function NewEntryForm() {
  const params = useSearchParams();
  const meta = useMeta();
  const leases = useApi<Lease[]>('/kira-sozlesmeleri');
  const cps = useApi<{ items: Cp[] }>('/cariler');
  const cats = useApi<{ items: { id: string; name: string; kind: 'OPEX' | 'COGS'; active: boolean }[] }>('/gider-kalemleri');
  const sources = useApi<{ items: { id: string; name: string; active: boolean }[] }>('/gelir-kaynaklari');
  // Başka ekrandan ön doldurma (ör. Ödenecekler › "Ödemeyi gir"): tür, işletme, şube, cari, tutar, açıklama. Kullanıcı kaydetmeden önce görür ve değiştirebilir.
  const pt = params.get('type');
  const pb = params.get('businessId');
  const pa = params.get('amount');
  const linked = {
    type: pt && TYPES.some((x) => x.v === pt) ? (pt as (typeof TYPES)[number]['v']) : null,
    businessId: pb && /^[0-9a-f-]{36}$/i.test(pb) ? pb : null,
    branchId: params.get('branchId') ?? '',
    counterpartyId: params.get('counterpartyId') ?? '',
    amount: pa && /^\d+(\.\d{1,2})?$/.test(pa) ? Number(pa).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '',
    memo: (params.get('memo') ?? '').slice(0, 300),
  };
  const [incomeSourceId, setSource] = useState('');
  const [invoiceless, setInvoiceless] = useState<boolean | null>(null);
  const [counterpartyId, setCounterparty] = useState(linked.counterpartyId);
  const [dueDate, setDueDate] = useState('');
  const [key, setKey] = useState(newKey());
  const [type, setType] = useState<(typeof TYPES)[number]['v']>(linked.type ?? 'CASH_SALE');
  const [businessId, setBusiness] = useState(linked.businessId ?? meta.businesses[0]?.id ?? '');
  const [branchId, setBranch] = useState(linked.branchId);
  const [allocation, setAllocation] = useState<'CENTER' | 'UNALLOCATED'>('CENTER');
  const [activityId, setActivity] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState(linked.amount);
  const [accountId, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [documentNo, setDocumentNo] = useState('');
  const [waybillNo, setWaybillNo] = useState('');
  const [leaseId, setLease] = useState('');
  const [vehicleCount, setVehicles] = useState('');
  const [memo, setMemo] = useState(linked.memo);
  const [done, setDone] = useState<{ id: string; created: boolean } | null>(null);
  const t = TYPES.find((x) => x.v === type)!;
  const accounts = useMemo(() => meta.accounts.filter((a) => a.businessId === businessId && (t.acc as readonly string[]).includes(a.kind) && (!branchId || !a.branchId || a.branchId === branchId)), [meta.accounts, businessId, t, branchId]);
  const cpSide = RECEIVABLE_TYPES.includes(type) ? 'CUSTOMER' : 'SUPPLIER';
  const cpOptions = (cps.data?.items ?? []).filter((c) => c.kind === 'BOTH' || c.kind === cpSide).map((c) => ({ id: c.id, name: c.name }));
  const catOptions = (cats.data?.items ?? []).filter((c) => c.active && c.kind === (type.startsWith('COST') ? 'COGS' : 'OPEX')).map((c) => ({ id: c.name, name: c.name }));
  const needsCategory = ['EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED'].includes(type);
  const accInformal = !!meta.accounts.find((a) => a.id === accountId)?.informal;
  const docless = invoiceless ?? accInformal;
  const parking = meta.activities.find((a) => a.id === activityId)?.code === 'PARKING';
  const fieldErr = (e: ApiError | null, f: string) => (Array.isArray(e?.details) ? (e!.details as { field: string; message: string }[]).find((d) => d.field === f)?.message : undefined);

  const submit = useSubmit(async () => {
    const r = await api<{ id: string; created: boolean }>('/hareketler', {
      method: 'POST',
      json: {
        type, idempotencyKey: key, businessId, branchId: branchId || null, allocation: branchId ? undefined : allocation, activityId: activityId || null, date,
        amount: normalizeAmount(amount), accountId: accountId || undefined, category: category || undefined, leaseId: leaseId || undefined,
        vehicleCount: parking && vehicleCount ? Number(vehicleCount) : undefined, memo: memo || undefined,
        incomeSourceId: SALE_TYPES.includes(type) && incomeSourceId ? incomeSourceId : undefined,
        invoiceless: DOC_TYPES.includes(type) ? docless : undefined,
        documentNo: needsCategory && documentNo.trim() ? documentNo.trim() : undefined,
        waybillNo: needsCategory && waybillNo.trim() ? waybillNo.trim() : undefined,
        counterpartyId: CP_TYPES.includes(type) && counterpartyId ? counterpartyId : undefined, dueDate: DUE_TYPES.includes(type) && dueDate ? dueDate : undefined,
      },
    });
    setDone(r);
    return r;
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit.run();
  };
  const again = () => {
    setDone(null);
    setKey(newKey());
    setAmount('');
    setMemo('');
    setInvoiceless(null);
  };
  return (
    <>
      <PageHeader title="Hareket kaydet" description="Kayıt dengeli yevmiye olarak işlenir. Aynı form iki kez gönderilse de tek kayıt oluşur." actions={<Link className="dj-btn" href="/hareketler">← Hareketler</Link>} />
      {done ? (
        <Alert tone="good" title={done.created ? 'Hareket kaydedildi' : 'Bu hareket zaten kayıtlıydı (tekrar gönderim engellendi)'} action={<div className="row"><Link className="dj-btn" href={`/hareketler/${done.id}`}>Kaydı aç</Link><Button variant="primary" onClick={again}>Yeni hareket</Button></div>} />
      ) : (
        <Card>
          <form className="dj-form" onSubmit={onSubmit} noValidate>
            <Field label="İşlem türü" hint={t.d}>
              {(id) => (
                <select id={id} value={type} onChange={(e) => { setType(e.target.value as typeof type); setAccount(''); setCounterparty(''); setCategory(''); }}>
                  {TYPES.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}
                </select>
              )}
            </Field>
            <Field label="İşletme">
              {(id) => (
                <select id={id} value={businessId} onChange={(e) => { setBusiness(e.target.value); setBranch(''); setAccount(''); setLease(''); }} required>
                  <SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} />
                </select>
              )}
            </Field>
            {type !== 'RENT_ACCRUAL' ? (
              <Field label="Şube" optional hint="Boş bırakılırsa şubesiz kayıt olur">
                {(id) => (
                  <SearchSelect id={id} label="Şube" value={branchId} onChange={(v) => { setBranch(v); setAccount(''); }} placeholder="Şubesiz" options={meta.branches.filter((b) => b.businessId === businessId).map((b) => ({ id: b.id, name: b.name }))} />
                )}
              </Field>
            ) : null}
            {!branchId && type !== 'RENT_ACCRUAL' ? (
              <Field label="Şubesiz kaydın niteliği" hint="Merkez gideri ile henüz şubeye dağıtılmamış tutar ayrı izlenir">
                {(id) => (
                  <select id={id} value={allocation} onChange={(e) => setAllocation(e.target.value as 'CENTER' | 'UNALLOCATED')}>
                    <option value="CENTER">Gerçekten merkeze ait</option>
                    <option value="UNALLOCATED">Henüz dağıtılmadı</option>
                  </select>
                )}
              </Field>
            ) : null}
            {['CASH_SALE', 'CARD_SALE', 'CREDIT_SALE', 'RETURN', 'EXPENSE_PAID', 'EXPENSE_ACCRUED', 'COST_PAID', 'COST_ACCRUED'].includes(type) ? (
              <Field label="Faaliyet" optional>
                {(id) => (
                  <select id={id} value={activityId} onChange={(e) => setActivity(e.target.value)}>
                    <SelectOptions items={meta.activities} placeholder="Faaliyet seçin" />
                  </select>
                )}
              </Field>
            ) : null}
            {type === 'RENT_ACCRUAL' || type === 'COLLECTION' ? (
              <Field label="Kira sözleşmesi" optional={type === 'COLLECTION'} error={fieldErr(submit.error, 'leaseId')}>
                {(id) => (
                  <select id={id} value={leaseId} onChange={(e) => { setLease(e.target.value); const l = leases.data?.find((x) => x.id === e.target.value); if (l && type === 'RENT_ACCRUAL') setAmount(l.monthlyRent.replace('.', ',')); }}>
                    <option value="">{type === 'COLLECTION' ? 'Kira dışı tahsilat' : 'Sözleşme seçin'}</option>
                    {(leases.data ?? []).filter((l) => l.businessId === businessId).map((l) => <option key={l.id} value={l.id}>{l.property} · {l.lesseeName} (açık: {tl(l.outstanding)})</option>)}
                  </select>
                )}
              </Field>
            ) : null}
            {CP_TYPES.includes(type) ? (
              <Field label={cpSide === 'CUSTOMER' ? 'Cari (müşteri)' : 'Cari (tedarikçi)'} optional={type !== 'CREDIT_SALE'} error={fieldErr(submit.error, 'counterpartyId')} hint={cpOptions.length ? (type === 'EXPENSE_PAID' || type === 'COST_PAID' ? 'Peşin alış borç oluşturmaz; seçilirse cari kartında alım ve fatura geçmişinde görünür.' : 'Borç/alacak cari bazında izlenir. Boş bırakılırsa “cari atanmamış” olarak ayrı görünür.') : 'Henüz uygun cari yok; Cariler sayfasından ekleyin.'}>
                {(id) => <SearchSelect id={id} label="Cari" value={counterpartyId} onChange={setCounterparty} placeholder="Cari seçin" options={cpOptions} />}
              </Field>
            ) : null}
            <Field label="Tarih" hint="Satış/gider dönemi bu tarihe yazılır" error={fieldErr(submit.error, 'date')}>
              {(id) => <input id={id} type="date" required value={date} onChange={(e) => setDate(e.target.value)} />}
            </Field>
            {DUE_TYPES.includes(type) ? (
              <Field label="Vade tarihi" optional hint="Boşsa kayıt tarihi vade sayılır. Yaşlandırma vadeye göre yapılır." error={fieldErr(submit.error, 'dueDate')}>
                {(id) => <input id={id} type="date" min={date} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}
              </Field>
            ) : null}
            <Field label="Tutar (KDV hariç)" hint="Örn. 1.234,56" error={fieldErr(submit.error, 'amount')}>
              {(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}
            </Field>
            {t.acc.length ? (
              <Field label={type === 'CARD_SALE' ? 'Bekleyen POS hesabı' : 'Kasa / banka hesabı'} error={fieldErr(submit.error, 'accountId')} hint={accounts.length ? undefined : 'Bu işletmede uygun hesap yok; Kurulum rehberinin 4. adımından ekleyin'}>
                {(id) => (
                  <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Hesap seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />
                )}
              </Field>
            ) : null}
            {needsCategory ? (
              <Field label="Gider / maliyet kalemi" error={fieldErr(submit.error, 'category')} hint={meta.role === 'CENTER_ADMIN' ? 'Listede yoksa Gider kalemleri sayfasından ekleyin. Personel maaşı bordro izniyle girilir.' : 'Listede yoksa merkez yöneticisinden eklemesini isteyin. Personel maaşı bordro izniyle girilir.'}>
                {(id) => <SearchSelect id={id} label="Kalem" value={category} onChange={setCategory} placeholder="Kalem seçin" options={catOptions} />}
              </Field>
            ) : null}
            {needsCategory ? (
              <>
                <Field label="Fatura no" optional hint="Cari ekstresinde ve fatura listesinde görünür">{(id) => <input id={id} value={documentNo} onChange={(e) => setDocumentNo(e.target.value)} maxLength={40} autoComplete="off" />}</Field>
                <Field label="İrsaliye no" optional hint="Malzeme alımında teslim belgesi">{(id) => <input id={id} value={waybillNo} onChange={(e) => setWaybillNo(e.target.value)} maxLength={40} autoComplete="off" />}</Field>
              </>
            ) : null}
            {SALE_TYPES.includes(type) ? (
              <Field label="Gelir kaynağı (paranın nereden geldiği)" optional hint="Kasa defterinde gelenler bu kaynağa göre gruplanır. Liste Gider kalemleri sayfasından yönetilir.">
                {(id) => <SearchSelect id={id} label="Gelir kaynağı" value={incomeSourceId} onChange={setSource} placeholder="Kaynak seçin" options={(sources.data?.items ?? []).filter((s) => s.active).map((s) => ({ id: s.id, name: s.name }))} />}
              </Field>
            ) : null}
            {DOC_TYPES.includes(type) ? (
              <Field label="Belge durumu" hint={accInformal ? 'Belgesiz kasa: varsayılan olarak faturasız. Fiş/fatura varsa işareti kaldırın.' : 'Faturasız işaretli kayıt eksik belge listesine düşmez.'}>
                {(id) => (
                  <div className="dj-checks">
                    <label htmlFor={id}><input id={id} type="checkbox" checked={docless} onChange={(e) => setInvoiceless(e.target.checked)} /> Faturasız / belgesiz</label>
                  </div>
                )}
              </Field>
            ) : null}
            {type === 'CASH_SALE' && parking ? (
              <Field label="Araç sayısı" optional>{(id) => <input id={id} inputMode="numeric" value={vehicleCount} onChange={(e) => setVehicles(e.target.value.replace(/\D/g, ''))} />}</Field>
            ) : null}
            <Field label="Açıklama" optional>{(id) => <input id={id} maxLength={300} value={memo} onChange={(e) => setMemo(e.target.value)} />}</Field>
            {submit.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{submit.error.message}</Alert></div> : null}
            <div className="dj-form-actions">
              <Button variant="primary" type="submit" busy={submit.busy}>Hareketi kaydet</Button>
              <Link className="dj-btn" href="/hareketler">Vazgeç</Link>
            </div>
          </form>
        </Card>
      )}
    </>
  );
}
