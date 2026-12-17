'use client';
import { FormEvent, useEffect, useState } from 'react';
import { api, ApiError, newKey } from '@/lib/api';
import { useSubmit } from '@/lib/hooks';
import { shrinkImage } from '@/lib/image';
import { date, sentences } from '@/lib/format';
import { DocPicker } from '@/components/doc-picker';
import { PaidFromPicker, type PaidFrom } from '@/components/paid-from';
import { Alert, Button, Field, Loading, Money, MoneyInput, normalizeAmount, SearchSelect, type Tone, useConfirm } from '@/components/ui';
import { ConfidenceTag, ReadDetails, ValidationNotice, type ReceiptRead, type Validation } from '@/components/receipt-read';

export interface Draft {
  id: string;
  status: 'READING' | 'READY' | 'MANUAL' | 'SUBMITTED' | 'DISCARDED';
  statusLabel: string;
  createdAt: string;
  note: string | null;
  document: { id: string; fileName: string | null; docType: string | null };
  read: ReceiptRead | null;
  suggestion: null | {
    amount: string | null; date: string | null; documentNo: string | null; description: string | null;
    category: null | { categoryId: string; name: string | null; confidence: number; reason: string };
    counterparty: null | { name: string; confidence: number; reason: string };
    paidFrom: 'CASH' | null; paidFromHint: string | null;
    validation?: Validation;
    lines?: DraftLine[];
    card?: null | { cardId: string; name: string; score: number; pending: boolean; reasons: string[]; categoryId: string; period: string; recorded: boolean };
  };
}
interface DraftLine { name: string; quantity: string | null; unit: string | null; unitPrice: string | null; discount: string | null; vatRate: number | null; total: string; categoryId: string | null; categoryReason?: string | null; stockItemId?: string | null }
interface Ctx { cash: { id: string } | null; today: string; categories: { id: string; name: string; parentId: string | null }[]; employees: { id: string; name: string }[]; recentCategoryIds?: string[] }
type Done = (m: { tone: Tone; title: string; text?: string }) => Promise<void>;
const trAmount = (v: string | null) => (v ? Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** 1. adım: fotoğraf. Seçilir seçilmez küçültülüp yüklenir; ek alan sorulmaz. */
export function PhotoStart({ onCreated, ocrOn }: { onCreated: (d: Draft) => void; ocrOn?: boolean }) {
  const up = useSubmit(async (file: File) => {
    const f = new FormData();
    f.set('file', await shrinkImage(file));
    onCreated(await api<Draft>('/sube/belgeden-masraf', { method: 'POST', body: f }));
  });
  return (
    <div className="dj-form dj-form-one">
      <p className="muted" style={{ margin: 0 }}>
        Fişin veya faturanın tamamı görünecek şekilde, düz ve aydınlık bir yerde fotoğrafını çekin.{' '}
        {ocrOn ? 'Tutar, tarih ve firma okunmaya çalışılır; okunan bilgiler yalnız öneridir, siz kontrol edersiniz.' : 'Otomatik okuma şu an kapalı: belgeyi ekledikten sonra tutarı ve gider başlığını siz girersiniz.'}
      </p>
      <DocPicker busy={up.busy} cameraLabel={up.busy ? 'Yükleniyor…' : 'Fotoğrafı çek'} onPick={(f) => { if (!up.busy) void up.run(f); }} />
      <p className="dj-small muted" style={{ margin: 0 }}>Belge yalnız bu sunucuda saklanır; telefonda kopyası tutulmaz.</p>
      {up.error ? <Alert tone="critical" title={up.error.code === 'DUPLICATE_DOCUMENT' ? 'Bu belge daha önce yüklenmiş' : 'Yüklenemedi'}>{up.error.message}{up.error.code === 'DUPLICATE_DOCUMENT' ? null : ' Tekrar deneyebilirsiniz; aynı belge ikinci kez kaydedilmez.'}</Alert> : null}
    </div>
  );
}

/** 2. adım: okunan bilgileri kontrol edip merkeze gönder. Okuma bitene kadar bekleme ekranı; istenirse elle doldurulur. */
export function DraftReview({ id, ctx, onDone, onDiscard }: { id: string; ctx: Ctx; onDone: Done; onDiscard: Done }) {
  const [d, setD] = useState<Draft | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [manual, setManual] = useState(false);
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async (n: number) => {
      try {
        const x = await api<Draft>(`/sube/taslak/${id}`);
        if (!alive) return;
        setD(x);
        setWaited(n);
        if (x.status === 'READING' && n < 40) timer = setTimeout(() => void load(n + 1), 1500);
      } catch (e) {
        if (alive) setErr(e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'Sunucuya ulaşılamadı'));
      }
    };
    void load(0);
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [id]);
  if (err) return <Alert tone="critical" title="Taslak açılamadı">{err.message}</Alert>;
  if (!d) return <Loading label="Taslak açılıyor…" />;
  if (d.status === 'READING' && !manual) {
    return (
      <div className="dj-form dj-form-one" aria-live="polite">
        <Loading label="Belge okunuyor…" />
        <p className="muted" style={{ margin: 0 }}>{waited > 10 ? 'Okuma beklenenden uzun sürüyor. Bekleyebilir veya bilgileri kendiniz girebilirsiniz.' : 'Genellikle birkaç saniye sürer.'}{d.note ? ` ${d.note}` : ''}</p>
        <Button onClick={() => setManual(true)}>Beklemeden elle doldur</Button>
      </div>
    );
  }
  return <DraftForm key={`${d.id}-${d.status}`} d={d} ctx={ctx} onDone={onDone} onDiscard={onDiscard} />;
}

function DraftForm({ d, ctx, onDone, onDiscard }: { d: Draft; ctx: Ctx; onDone: Done; onDiscard: Done }) {
  const s = d.suggestion;
  const [key] = useState(newKey);
  const [amount, setAmount] = useState(trAmount(s?.amount ?? null));
  const [categoryId, setCat] = useState(s?.category?.categoryId ?? '');
  const [description, setDesc] = useState(s?.description ?? '');
  const minDate = addDays(ctx.today, -7);
  const readDate = s?.date && s.date >= minDate && s.date <= ctx.today ? s.date : null;
  const [day, setDay] = useState(readDate ?? ctx.today);
  const [paidFrom, setPaidFrom] = useState<PaidFrom | ''>(s?.paidFrom ?? (s ? '' : ctx.cash ? 'CASH' : 'EMPLOYEE'));
  const [employeeId, setEmp] = useState('');
  const [documentNo, setDocNo] = useState(s?.documentNo ?? '');
  const [useCp, setUseCp] = useState(!!s?.counterparty && s.counterparty.confidence >= 80);
  const [confirmEl, confirm] = useConfirm();
  const fromRead = d.status === 'READY';
  const suspect = (s?.validation?.fields ?? []).filter((f) => f.status === 'WARN' || (f.required && f.status === 'MISSING')).length;
  const [checked, setChecked] = useState(false);
  // Paket 09.7: ürün satırları ve masraf kartı
  const sLines = s?.lines ?? [];
  const [lineCats, setLineCats] = useState<string[]>(() => sLines.map((l) => l.categoryId ?? ''));
  const [split, setSplit] = useState(() => new Set(sLines.map((l) => l.categoryId).filter(Boolean)).size > 1);
  const card = s?.card && !s.card.recorded ? s.card : null;
  const [useCard, setUseCard] = useState(!!card && card.score >= 60);
  const linesSum = sLines.reduce((a, l) => a + Number(l.total) - Number(l.discount ?? 0), 0);
  const amountNum = Number(normalizeAmount(amount) || NaN);
  const linesMatch = sLines.length > 0 && Math.abs(linesSum - amountNum) <= 0.05;
  const splitBlocked = split && (!linesMatch || lineCats.some((c) => !c));
  const linesPayload = () =>
    sLines.length && linesMatch
      ? sLines.map((l, i) => ({ name: l.name, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discount: l.discount, vatRate: l.vatRate, total: l.total, categoryId: split ? lineCats[i] : categoryId, stockItemId: l.stockItemId ?? null }))
      : undefined;
  const save = useSubmit(async () => {
    const r = await api<{ status: string; autoApproved: boolean; reasons: string[] }>(`/sube/taslak/${d.id}/gonder`, {
      method: 'POST',
      json: { idempotencyKey: key, amount: normalizeAmount(amount), categoryId, description: description.trim(), paidFrom, ...(paidFrom === 'EMPLOYEE' ? { employeeId } : {}), date: day, ...(documentNo.trim() ? { documentNo: documentNo.trim() } : {}), useCounterparty: useCp, ...(card ? { useCard } : {}), ...(linesPayload() ? { lines: linesPayload() } : {}) },
    });
    await onDone(r.autoApproved ? { tone: 'good', title: 'Masraf kaydedildi', text: 'Limit içinde olduğu için onaylandı.' } : { tone: 'info', title: 'Masraf merkez onayına gönderildi', text: fromRead ? 'Belgeden okunan masraflar merkez kontrol edip onaylayınca kasaya işlenir.' : sentences(...r.reasons) });
  });
  const discard = async () => {
    if (!(await confirm({ title: 'Bu taslaktan vazgeçilsin mi?', message: 'Fotoğraf ve okunan bilgiler masraf olarak gönderilmez.', undo: 'Gerekirse fotoğrafı yeniden çekebilirsiniz.', confirmLabel: 'Taslaktan vazgeç', danger: true }))) return;
    try { await api(`/sube/taslak/${d.id}/vazgec`, { method: 'POST' }); await onDiscard({ tone: 'info', title: 'Taslaktan vazgeçildi' }); }
    catch (e) { await onDiscard({ tone: 'critical', title: 'Vazgeçilemedi', text: e instanceof ApiError ? e.message : 'Tekrar deneyin' }); }
  };
  const cats = ctx.categories.map((c) => ({ id: c.id, name: c.parentId ? `${ctx.categories.find((p) => p.id === c.parentId)?.name ?? ''} › ${c.name}` : c.name }));
  const read = d.read;
  const amountChanged = !!s?.amount && normalizeAmount(amount) !== '' && Number(normalizeAmount(amount)) !== Number(s.amount);
  return (
    <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      {fromRead ? (
        <>
          <Alert tone="info" title="Belgeden okundu, lütfen kontrol edin">Okunan değerler öneridir. Yanlış olanı düzeltin; masraf merkez onayından sonra kasaya işlenir.</Alert>
          <ValidationNotice v={s?.validation} />
        </>
      ) : (
        <Alert tone="neutral" title="Tutarı ve gider başlığını girin">{sentences(d.note ?? 'Belge okunamadı', 'Fotoğraf masrafa eklenecek')}</Alert>
      )}
      <Field label="Tutar" hint={read?.total.value ? read.total.reason : 'Fişteki genel toplam (KDV dahil)'}>{(id) => (
        <div className="dj-read-field"><MoneyInput id={id} value={amount} onChange={setAmount} required />{read ? <ConfidenceTag f={read.total} /> : null}</div>
      )}</Field>
      {amountChanged ? <p className="dj-small muted" style={{ margin: 0 }}>Okunan tutar <Money value={s!.amount} />. Değiştirdiğiniz tutar merkezde ayrıca görünür.</p> : null}
      <Field label="Gider başlığı" hint={s?.category ? `Öneri: ${s.category.reason}` : 'Başlık önerilemedi; listeden seçin'}>{(id) => <SearchSelect combobox id={id} value={categoryId} onChange={setCat} options={cats} recent={ctx.recentCategoryIds} placeholder="Yazın veya listeden seçin" />}</Field>
      {sLines.length > 1 ? (
        <fieldset className="dj-fieldset dj-lines">
          <legend>Ürünler <span className="muted dj-small">({sLines.length} satır, toplam <Money value={String(linesSum)} />)</span></legend>
          <label className="dj-check"><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} /> Ürünleri farklı gider başlıklarına dağıt <span className="muted dj-small">(kasadan yine bir kez düşer)</span></label>
          {split ? (
            <ul className="dj-line-list">
              {sLines.map((l, i) => (
                <li key={i}>
                  <div className="dj-line-head"><span>{l.name}{l.quantity ? <span className="muted dj-small"> · {l.quantity} {l.unit ?? ''}</span> : null}</span><strong><Money value={l.total} /></strong></div>
                  <SearchSelect combobox id={`line-cat-${i}`} label={`${l.name} gider başlığı`} value={lineCats[i]} onChange={(v) => setLineCats((x) => x.map((c, j) => (j === i ? v : c)))} options={cats} recent={ctx.recentCategoryIds} placeholder="Başlık seçin" />
                  {l.categoryReason ? <span className="dj-small muted">{l.categoryReason}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {!linesMatch && amount.trim() ? <p className="dj-small dj-text-warning" style={{ margin: 0 }}>⚠ Satırların toplamı (<Money value={String(linesSum)} />) tutarla aynı değil.{split ? ' Dağıtmak için tutarı veya belgeyi kontrol edin.' : ' Satırlar kaydedilmez; masraf tek başlıkla gönderilir.'}</p> : null}
        </fieldset>
      ) : null}
      {s?.card ? (
        s.card.recorded ? (
          <Alert tone="warning" title="Bu düzenli masraf bu ay zaten girilmiş olabilir">{s.card.name} için {s.card.period} kaydı var. Aynı faturayı ikinci kez göndermediğinizden emin olun.</Alert>
        ) : (
          <label className="dj-check">
            <input type="checkbox" checked={useCard} onChange={(e) => { setUseCard(e.target.checked); if (e.target.checked && !categoryId) setCat(s.card!.categoryId); }} />
            <span>Düzenli masraf: <strong>{s.card.name}</strong> ({s.card.period}) <span className="dj-small muted">— {s.card.reasons.join(', ')}</span></span>
          </label>
        )
      ) : null}
      <Field label="Ne için harcandı?">{(id) => <input id={id} value={description} onChange={(e) => setDesc(e.target.value)} required minLength={2} maxLength={300} placeholder="Örn. temizlik malzemesi" />}</Field>
      <div className="dj-field">
        <PaidFromPicker value={paidFrom} onChange={setPaidFrom} hasCash={!!ctx.cash} />
        {s?.paidFromHint ? <span className="dj-small muted">{s.paidFromHint}</span> : null}
      </div>
      {paidFrom === 'EMPLOYEE' ? (
        <Field label="Ödeyen personel" hint="Merkez onaylayınca kişiye geri ödenecek tutar olarak izlenir">{(id) => <select id={id} value={employeeId} onChange={(e) => setEmp(e.target.value)} required><option value="">Seçin</option>{ctx.employees.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
      ) : null}
      {s?.counterparty ? (
        <label className="dj-check">
          <input type="checkbox" checked={useCp} onChange={(e) => setUseCp(e.target.checked)} />
          <span>Firma: <strong>{s.counterparty.name}</strong> <span className="dj-small muted">({s.counterparty.reason})</span></span>
        </label>
      ) : null}
      <details className="dj-branch-more">
        <summary>Tarih, belge no ve okunan diğer bilgiler</summary>
        <div className="stack" style={{ marginTop: 10 }}>
          <Field label="Harcama tarihi" hint={s?.date && !readDate ? `Okunan tarih ${date(s.date)}; son 7 gün dışında olduğu için bugün yazıldı` : 'Son 7 gün içinde olmalı'}>{(id) => (
            <div className="dj-read-field"><input id={id} type="date" value={day} min={minDate} max={ctx.today} onChange={(e) => setDay(e.target.value)} required />{read ? <ConfidenceTag f={read.date} /> : null}</div>
          )}</Field>
          <Field label="Belge no" optional>{(id) => (
            <div className="dj-read-field"><input id={id} value={documentNo} onChange={(e) => setDocNo(e.target.value)} maxLength={40} />{read ? <ConfidenceTag f={read.documentNo} /> : null}</div>
          )}</Field>
          {read ? <ReadDetails read={read} /> : null}
        </div>
      </details>
      {save.error ? <Alert tone="critical" title="Gönderilemedi">{save.error.message}</Alert> : null}
      {suspect ? (
        <label className="dj-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} required />
          <span>Uyarılı {suspect === 1 ? 'bilgiyi' : `${suspect} bilgiyi`} belgeyle karşılaştırdım</span>
        </label>
      ) : null}
      <div className="dj-sticky-footer">
        <div className="dj-form-actions">
        <Button type="button" onClick={discard}>Taslaktan vazgeç</Button>
        <Button variant="primary" type="submit" busy={save.busy} disabled={!amount.trim() || !categoryId || splitBlocked || (suspect > 0 && !checked) || description.trim().length < 2 || !paidFrom || (paidFrom === 'EMPLOYEE' && !employeeId)}>Masrafı gönder</Button>
      </div>
      </div>
      {confirmEl}
    </form>
  );
}
