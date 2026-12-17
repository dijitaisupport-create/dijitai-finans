'use client';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { api, ApiError, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { shrinkImage } from '@/lib/image';
import { date, sentences } from '@/lib/format';
import { Alert, Button, Field, Loading, Money, MoneyInput, normalizeAmount, StatusBadge, type Tone } from '@/components/ui';
import { DocPicker } from '@/components/doc-picker';

interface Terminal { id: string; name: string; bank: string | null; last4: string | null }
type Fields = Record<string, string | number | null | { rate: number; tax: string }[]>;
interface Doc { id: string; docType: string | null; posTerminalId: string | null; fileName: string; mealCard: boolean; reading?: 'PENDING' | 'DONE' | 'FAILED' | 'NONE'; suggestion: null | { kind: string; fields: Fields; issues?: string[]; device?: { status: string; terminalId: string | null; reason: string } | null } }
interface Form { ocrOn?: boolean; businessDate: string; canSubmit: boolean; hasOwnShift?: boolean; alreadyReported: null | { id: string; status: string; statusLabel: string }; terminals: Terminal[]; channels: { value: Channel; label: string }[]; documents: Doc[] }
type Channel = 'MEAL_CARD' | 'TRANSFER' | 'CREDIT' | 'ONLINE';
interface PosRow { key: string; terminalId: string; closeRef: string; amount: string; noActivity: boolean }
interface Existing { id: string; date: string; correctionReason: string | null; version: number; cashSales: string | null; pos: { terminalId: string; closeRef: string; amount: string | null; noActivity: boolean }[]; other: { channel: Channel; amount: string; includedInPos?: boolean }[]; returnsTotal: string | null; compsTotal: string | null; discountsTotal: string | null; missingDocs: { key: string; label: string; reason: string; followUp: string }[]; note: string | null; terminals: Terminal[]; documents: Doc[] }
type Done = (m: { tone: Tone; title: string; text?: string }) => Promise<void>;

const CHANNEL_LABEL: Record<Channel, string> = { MEAL_CARD: 'Yemek kartı', TRANSFER: 'Havale / EFT', CREDIT: 'Veresiye (açık hesap)', ONLINE: 'Online satış' };
const tr = (v: string) => (v.trim() ? Number(normalizeAmount(v)) : NaN);
const fmtTr = (v: string | null) => (v === null ? '' : Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const isNum = (v: string) => v.trim() !== '' && /^\d{1,15}([.,]\d{1,2})?$|^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(v.trim().replace(/\s|₺/g, ''));
const STEPS = ['Satışlar', 'Belgeler', 'Kasa sayımı', 'Kontrol et ve gönder'] as const;
const STEPS_FIX = ['Satışlar', 'Belgeler', 'Kontrol et ve gönder'] as const;

/**
 * Yarım kalan gün sonu (Paket 09): girilen satış tutarları, cihaz satırları, belge gerekçeleri ve gönderim anahtarı bu
 * cihazda saklanır; sayfa kapanır veya bağlantı koparsa kaldığı yerden sürer. Aynı anahtarla tekrar gönderim ikinci kayıt
 * oluşturmaz. Kasa sayımı saklanmaz (sayım yeniden yapılır). Belgeler zaten sunucuda. Gönderince veya "Baştan başla" ile silinir.
 */
interface Saved { v: 1; key: string; step: number; cash: string; rows: PosRow[]; other: Partial<Record<Channel, string>>; onlineInPos: boolean; tracked: { returns: string; comps: string; discounts: string }; reasons: Record<string, string>; note: string; savedAt: string }
const storeKey = (businessDate: string, correctionId: string | null, terminals: Terminal[]) => `dj-gunsonu:${correctionId ?? businessDate}:${terminals.map((t) => t.id.slice(0, 8)).join(',')}`;
function loadSaved(k: string): Saved | null {
  try {
    const raw = window.localStorage.getItem(k);
    const x = raw ? (JSON.parse(raw) as Saved) : null;
    return x && x.v === 1 ? x : null;
  } catch {
    return null;
  }
}

/**
 * Gün sonu: 1 satışları gir (nakit + her POS cihazı ayrı) → 2 belgeleri ekle → 3 kasayı say (kör) → 4 kontrol et ve
 * gönder. Düzeltme isteğinde sayım adımı yoktur (sayım değişmez). Tek gönderi; bağlantı kesilirse aynı anahtarla tekrar.
 */
export function DayEndWizard({ onDone, correctionId }: { onDone: Done; correctionId?: string }) {
  const form = useApi<Form>(correctionId ? null : '/sube/gun-sonu');
  const ex = useApi<Existing>(correctionId ? `/sube/gun-sonu/${correctionId}` : null);
  if (form.error || ex.error) return <Alert tone="critical" title="Gün sonu açılamadı">{(form.error ?? ex.error)!.message}</Alert>;
  if (correctionId ? !ex.data : !form.data) return <Loading />;
  if (!correctionId && form.data && !form.data.canSubmit) {
    return form.data.alreadyReported
      ? <AfterReportClose status={form.data.alreadyReported.statusLabel} hasShift={form.data.hasOwnShift} onDone={onDone} />
      : <Alert tone="warning" title="Gün sonu için açık vardiyanız olmalı">Vardiyayı açan kişi gün sonunu gönderir.</Alert>;
  }
  return <Wizard key={correctionId ?? 'new'} onDone={onDone} correction={ex.data ?? null} form={form.data ?? null} reloadDocs={async () => { await (correctionId ? ex.reload() : form.reload()); }} docs={(ex.data ?? form.data)!.documents} ocrOn={!!form.data?.ocrOn} />;
}

function Wizard({ onDone, correction, form, docs, reloadDocs, ocrOn }: { onDone: Done; correction: Existing | null; form: Form | null; docs: Doc[]; reloadDocs: () => Promise<void>; ocrOn: boolean }) {
  const terminals = (correction ?? form)!.terminals;
  const businessDate = correction?.date ?? form!.businessDate;
  const steps = correction ? STEPS_FIX : STEPS;
  const sk = storeKey(businessDate, correction?.id ?? null, terminals);
  const [saved] = useState<Saved | null>(() => (typeof window === 'undefined' ? null : loadSaved(sk)));
  const [step, setStep] = useState(() => Math.min(saved?.step ?? 0, steps.length - 1));
  const [key] = useState(() => saved?.key ?? newKey());
  const [cash, setCash] = useState(saved?.cash ?? (correction?.cashSales ? fmtTr(correction.cashSales) : ''));
  const [rows, setRows] = useState<PosRow[]>(() => {
    if (saved && saved.rows.every((r) => terminals.some((t) => t.id === r.terminalId))) return saved.rows;
    if (correction) {
      const r = correction.pos.map((p) => ({ key: newKey(), terminalId: p.terminalId, closeRef: p.closeRef, amount: p.amount === null ? '' : fmtTr(p.amount), noActivity: p.noActivity }));
      for (const t of terminals) if (!r.some((x) => x.terminalId === t.id)) r.push({ key: newKey(), terminalId: t.id, closeRef: '', amount: '', noActivity: false });
      return r;
    }
    return terminals.map((t) => ({ key: newKey(), terminalId: t.id, closeRef: '', amount: '', noActivity: false }));
  });
  const [other, setOther] = useState<Partial<Record<Channel, string>>>(() => saved?.other ?? Object.fromEntries((correction?.other ?? []).map((o) => [o.channel, fmtTr(o.amount)])));
  const [onlineInPos, setOnlineInPos] = useState(saved?.onlineInPos ?? !!correction?.other.find((o) => o.channel === 'ONLINE')?.includedInPos);
  const [tracked, setTracked] = useState(saved?.tracked ?? { returns: fmtTr(correction?.returnsTotal ?? null), comps: fmtTr(correction?.compsTotal ?? null), discounts: fmtTr(correction?.discountsTotal ?? null) });
  const [reasons, setReasons] = useState<Record<string, string>>(() => saved?.reasons ?? Object.fromEntries((correction?.missingDocs ?? []).map((m) => [m.key, m.reason])));
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState(saved?.note ?? correction?.note ?? '');
  const [resumed, setResumed] = useState(!!saved);
  // Her değişiklikte kaydet (sayım hariç)
  useEffect(() => {
    try {
      const x: Saved = { v: 1, key, step, cash, rows, other, onlineInPos, tracked, reasons, note, savedAt: new Date().toISOString() };
      const empty = !cash.trim() && rows.every((r) => !r.amount.trim() && !r.noActivity) && !Object.values(other).some((v) => v?.trim());
      if (empty && step === 0) window.localStorage.removeItem(sk);
      else window.localStorage.setItem(sk, JSON.stringify(x));
    } catch { /* depolama kapalıysa yalnız sürdürme çalışmaz */ }
  }, [sk, key, step, cash, rows, other, onlineInPos, tracked, reasons, note]);
  const clearSaved = () => { try { window.localStorage.removeItem(sk); } catch { /* yok */ } };
  // Paket 09.6: rapor okunurken öneri gelene kadar kısa aralıklarla yenile (en çok ~2 dakika)
  const reading = docs.some((d) => d.reading === 'PENDING');
  useEffect(() => {
    if (!reading) return;
    let n = 0;
    const h = window.setInterval(() => { if (++n > 40) window.clearInterval(h); else void reloadDocs(); }, 3000);
    return () => window.clearInterval(h);
  }, [reading, reloadDocs]);
  /** Okunan cihaz raporlarını satırlara uygular: her rapor bir kapanış (rapor no + net tutar). Kullanıcı onayıyla; kendiliğinden yazılmaz. */
  const applyPosReads = (terminalId: string, reads: { reportNo: string; net: string }[]) =>
    setRows((x) => [...x.filter((y) => y.terminalId !== terminalId), ...reads.map((r) => ({ key: newKey(), terminalId, closeRef: reads.length > 1 ? r.reportNo : '', amount: fmtTr(r.net), noActivity: false }))]);
  const [fixReason, setFixReason] = useState('');
  const [upErr, setUpErr] = useState<string | null>(null);

  const totals = useMemo(() => {
    const c = isNum(cash) ? tr(cash) : 0;
    const pos = rows.reduce((s, r) => s + (!r.noActivity && isNum(r.amount) ? tr(r.amount) : 0), 0);
    const oth = (Object.entries(other) as [Channel, string][]).reduce((s, [ch, v]) => s + (isNum(v) && !(ch === 'ONLINE' && onlineInPos) ? tr(v) : 0), 0);
    return { cash: c, pos, other: oth, total: c + pos + oth };
  }, [cash, rows, other, onlineInPos]);

  // Adım 1 doğrulaması: boş ile sıfır ayrı; her cihaz yanıtlanmalı; çoklu kapanışta referans
  const salesProblems = useMemo(() => {
    const p: string[] = [];
    if (!isNum(cash)) p.push('Nakit satışı girin (yoksa 0).');
    for (const t of terminals) {
      const rs = rows.filter((r) => r.terminalId === t.id);
      if (!rs.some((r) => r.noActivity) && rs.some((r) => !isNum(r.amount))) p.push(`${t.name}: tutarı girin veya “Bugün işlem yok” seçin.`);
      if (rs.length > 1 && rs.some((r) => !r.closeRef.trim())) p.push(`${t.name}: her kapanışa rapor/batch numarası yazın.`);
    }
    for (const [ch, v] of Object.entries(other)) if (v && v.trim() && !isNum(v)) p.push(`${CHANNEL_LABEL[ch as Channel]}: tutarı kontrol edin.`);
    return p;
  }, [cash, rows, other, terminals]);

  // Adım 2: gereken belgeler (sunucu da aynı kuralı uygular)
  const needed = useMemo(() => {
    const n: { key: string; label: string; present: boolean; terminalId?: string; meal?: boolean; z?: boolean }[] = [];
    if (totals.total > 0) n.push({ key: 'Z', label: 'Z raporu', present: docs.some((d) => d.docType === 'Z_RAPORU'), z: true });
    for (const t of terminals) {
      const amt = rows.filter((r) => r.terminalId === t.id && !r.noActivity && isNum(r.amount)).reduce((s, r) => s + tr(r.amount), 0);
      if (amt > 0) n.push({ key: `POS:${t.id}`, label: `${t.name} kapanış raporu`, present: docs.some((d) => d.posTerminalId === t.id), terminalId: t.id });
    }
    if (other.MEAL_CARD && isNum(other.MEAL_CARD) && tr(other.MEAL_CARD) > 0) n.push({ key: 'MEAL', label: 'Yemek kartı raporu', present: docs.some((d) => d.mealCard), meal: true });
    return n;
  }, [totals.total, terminals, rows, other, docs]);
  const docProblems = needed.filter((n) => !n.present && (reasons[n.key] ?? '').trim().length < 3).map((n) => `${n.label}: belgeyi ekleyin veya neden eklenmediğini yazın.`);

  const upload = useSubmit(async (file: File, target: { terminalId?: string; meal?: boolean; z?: boolean }) => {
    setUpErr(null);
    const f = new FormData();
    f.set('file', await shrinkImage(file));
    if (target.terminalId) f.set('posTerminalId', target.terminalId);
    else if (target.meal) f.set('mealCard', '1');
    else f.set('docType', 'Z_RAPORU');
    try {
      await api(correction ? `/sube/gun-sonu/${correction.id}/belge` : '/sube/belge', { method: 'POST', body: f });
    } catch (e) {
      setUpErr(e instanceof ApiError ? e.message : 'Yüklenemedi. Bağlantıyı kontrol edip tekrar deneyin.');
      return;
    }
    await reloadDocs();
  });

  const payload = () => ({
    idempotencyKey: key,
    cashSales: normalizeAmount(cash),
    pos: rows.map((r) => (r.noActivity ? { terminalId: r.terminalId, noActivity: true, ...(r.closeRef.trim() ? { closeRef: r.closeRef.trim() } : {}) } : { terminalId: r.terminalId, amount: normalizeAmount(r.amount), ...(r.closeRef.trim() ? { closeRef: r.closeRef.trim() } : {}) })),
    other: (Object.entries(other) as [Channel, string][]).filter(([, v]) => v && v.trim() && isNum(v) && tr(v) > 0).map(([channel, v]) => ({ channel, amount: normalizeAmount(v), ...(channel === 'ONLINE' && onlineInPos ? { includedInPos: true } : {}) })),
    ...(tracked.returns.trim() ? { returnsTotal: normalizeAmount(tracked.returns) } : {}),
    ...(tracked.comps.trim() ? { compsTotal: normalizeAmount(tracked.comps) } : {}),
    ...(tracked.discounts.trim() ? { discountsTotal: normalizeAmount(tracked.discounts) } : {}),
    missingDocs: needed.filter((n) => !n.present).map((n) => ({ key: n.key, reason: (reasons[n.key] ?? '').trim() })),
    ...(note.trim() ? { note: note.trim() } : {}),
  });
  const send = useSubmit(async () => {
    if (correction) {
      const r = await api<{ version: number }>(`/sube/gun-sonu/${correction.id}/duzelt`, { method: 'POST', json: { ...payload(), ...(fixReason.trim() ? { reason: fixReason.trim() } : {}) } });
      clearSaved();
      await onDone({ tone: 'good', title: 'Düzeltilmiş gün sonu gönderildi', text: `Merkez yeniden kontrol edecek (sürüm ${r.version}).` });
      return;
    }
    const r = await api<{ missingDocs: string[] }>('/sube/gun-sonu', { method: 'POST', json: { ...payload(), counted: normalizeAmount(counted) } });
    clearSaved();
    await onDone({ tone: 'good', title: 'Gün sonu merkeze gönderildi', text: `Vardiya kapandı. Satışlar merkez onayından sonra kesinleşir.${r.missingDocs.length ? ` Eksik belge: ${r.missingDocs.join(', ')}.` : ''}` });
  });

  const name = steps[step];
  const canNext = name === 'Satışlar' ? salesProblems.length === 0 : name === 'Belgeler' ? docProblems.length === 0 : name === 'Kasa sayımı' ? isNum(counted) : true;
  const next = (e?: FormEvent) => { e?.preventDefault(); if (canNext) { setStep((s) => Math.min(s + 1, steps.length - 1)); window.scrollTo?.({ top: 0 }); } };
  const setRow = (k: string, patch: Partial<PosRow>) => setRows((rs) => rs.map((r) => (r.key === k ? { ...r, ...patch } : r)));

  return (
    <form className="dj-form dj-form-one dj-dayend" onSubmit={name === 'Kontrol et ve gönder' ? (e) => { e.preventDefault(); void send.run(); } : next}>
      <ol className="dj-wizard-steps" aria-label="Gün sonu adımları">
        {steps.map((s, i) => <li key={s} data-state={i < step ? 'done' : i === step ? 'current' : 'todo'} aria-current={i === step ? 'step' : undefined}><span aria-hidden>{i < step ? '✓' : i + 1}</span> {s}</li>)}
      </ol>
      <p className="muted dj-small" style={{ margin: 0 }}>İş günü: {date(businessDate)}{correction ? ` · Düzeltme (sürüm ${correction.version + 1})` : ''}</p>
      {resumed ? (
        <Alert tone="info" title="Yarım kalan gün sonu açıldı" action={<button type="button" className="dj-linklike" onClick={() => { clearSaved(); window.location.reload(); }}>Baştan başla</button>}>
          {sentences(`${saved ? new Date(saved.savedAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' }) : ''} saatinde girdiğiniz bilgiler geri yüklendi`, !correction ? 'Kasa sayımını yeniden yapın' : null)}
          {' '}<button type="button" className="dj-linklike" onClick={() => setResumed(false)}>Tamam</button>
        </Alert>
      ) : null}
      {correction?.correctionReason ? <Alert tone="warning" title="Merkezin düzeltme isteği">{correction.correctionReason}</Alert> : null}

      {name === 'Satışlar' ? (
        <>
          <Field label="Nakit satış" hint="Bugün müşterilerden nakit aldığınız satış tutarı. Kasadaki parayı değil, nakit satışı yazın. Nakit satış yoksa 0.">{(id) => <MoneyInput id={id} value={cash} onChange={setCash} required />}</Field>
          {ocrOn ? (
            <ReadHint
              docs={docs.filter((d) => d.docType === 'Z_RAPORU')}
              pick={(s) => (typeof s.fields.cash === 'string' ? s.fields.cash : null)}
              what="Z raporundaki nakit satış"
              current={cash}
              busy={upload.busy}
              onPick={(f) => void upload.run(f, { z: true })}
              onUse={(v) => setCash(fmtTr(v[0].net))}
              addLabel="Z raporunu çek, nakit satış önerilsin"
            />
          ) : null}
          {terminals.length ? (
            <fieldset className="dj-pos-set">
              <legend>POS cihazları <span className="muted dj-small">(cihaz raporundaki net tutar)</span></legend>
              {terminals.map((t) => {
                const rs = rows.filter((r) => r.terminalId === t.id);
                const none = rs.some((r) => r.noActivity);
                return (
                  <div className="dj-pos-term" key={t.id}>
                    <div className="dj-pos-name"><strong>{t.name}</strong><span className="muted dj-small">{[t.bank, t.last4 ? `terminal …${t.last4}` : null].filter(Boolean).join(' · ')}</span></div>
                    {rs.map((r, i) => (
                      <div className="dj-pos-row" key={r.key}>
                        {rs.length > 1 ? <input aria-label={`${t.name} ${i + 1}. kapanış rapor no`} className="dj-pos-ref" placeholder="Rapor/batch no" value={r.closeRef} maxLength={40} onChange={(e) => setRow(r.key, { closeRef: e.target.value })} /> : null}
                        {!none ? <MoneyInput id={`pos-${r.key}`} label={`${t.name} tutarı${rs.length > 1 ? ` (${i + 1}. kapanış)` : ''}`} value={r.amount} onChange={(v) => setRow(r.key, { amount: v })} /> : null}
                        {rs.length > 1 ? <button type="button" className="dj-linklike" onClick={() => setRows((x) => x.filter((y) => y.key !== r.key))}>Kaldır</button> : null}
                      </div>
                    ))}
                    {ocrOn && !none ? (
                      <ReadHint
                        docs={docs.filter((d) => d.posTerminalId === t.id)}
                        pick={(s) => (typeof s.fields.net === 'string' ? s.fields.net : null)}
                        what={`${t.name} raporundaki net tutar`}
                        current={rs.map((r) => r.amount).join('+')}
                        busy={upload.busy}
                        onPick={(f) => void upload.run(f, { terminalId: t.id })}
                        onUse={(v) => applyPosReads(t.id, v)}
                        addLabel="Kapanış raporunu çek, tutar önerilsin"
                        otherDevice={(d) => d.suggestion?.device?.terminalId && d.suggestion.device.terminalId !== t.id ? terminals.find((x) => x.id === d.suggestion!.device!.terminalId)?.name ?? 'başka bir cihaz' : null}
                      />
                    ) : null}
                    <div className="dj-pos-opts">
                      <label className="dj-check"><input type="checkbox" checked={none} onChange={(e) => setRows((x) => [...x.filter((y) => y.terminalId !== t.id), { key: newKey(), terminalId: t.id, closeRef: '', amount: '', noActivity: e.target.checked }])} /> Bugün işlem yok</label>
                      {!none ? <button type="button" className="dj-linklike" onClick={() => setRows((x) => [...x, { key: newKey(), terminalId: t.id, closeRef: '', amount: '', noActivity: false }])}>+ İkinci kapanış</button> : null}
                    </div>
                  </div>
                );
              })}
            </fieldset>
          ) : <p className="muted dj-small" style={{ margin: 0 }}>Bu şubede tanımlı POS cihazı yok. Kartlı satış alıyorsanız merkez yöneticisine bildirin.</p>}
          <details className="dj-branch-more">
            <summary>Diğer tahsilatlar (yemek kartı, havale, veresiye, online)</summary>
            <div className="dj-form dj-form-one">
              {(Object.keys(CHANNEL_LABEL) as Channel[]).map((ch) => (
                <Field key={ch} label={CHANNEL_LABEL[ch]} optional>{(id) => <MoneyInput id={id} value={other[ch] ?? ''} onChange={(v) => setOther((o) => ({ ...o, [ch]: v }))} />}</Field>
              ))}
              {other.ONLINE?.trim() ? <label className="dj-check"><input type="checkbox" checked={onlineInPos} onChange={(e) => setOnlineInPos(e.target.checked)} /> Online satış POS tutarlarının içinde (ikinci kez eklenmez)</label> : null}
            </div>
          </details>
          <details className="dj-branch-more">
            <summary>İade, ikram ve indirim (yalnız bilgi)</summary>
            <p className="muted dj-small" style={{ margin: 0 }}>Cihaz ve Z raporu tutarları zaten net ise bu alanlar satıştan ayrıca düşülmez; merkez yalnız izler.</p>
            <div className="dj-form dj-form-one">
              <Field label="İade" optional>{(id) => <MoneyInput id={id} value={tracked.returns} onChange={(v) => setTracked((x) => ({ ...x, returns: v }))} />}</Field>
              <Field label="İkram" optional>{(id) => <MoneyInput id={id} value={tracked.comps} onChange={(v) => setTracked((x) => ({ ...x, comps: v }))} />}</Field>
              <Field label="İndirim" optional>{(id) => <MoneyInput id={id} value={tracked.discounts} onChange={(v) => setTracked((x) => ({ ...x, discounts: v }))} />}</Field>
            </div>
          </details>
          {salesProblems.length && (cash || rows.some((r) => r.amount)) ? <Alert tone="warning" title="Eksik bilgi">{salesProblems[0]}</Alert> : null}
        </>
      ) : null}

      {name === 'Belgeler' ? (
        <>
          <p className="muted" style={{ margin: 0 }}>Her rapor için fotoğraf çekin veya galeriden seçin. Ekleyemediğiniz rapor için nedenini yazın; merkez takip eder.</p>
          {!needed.length ? <Alert tone="info" title="Belge gerekmiyor">Bugün satış girilmedi.</Alert> : null}
          <ul className="dj-doc-need">
            {needed.map((n) => {
              const sug = n.terminalId ? docs.find((d) => d.posTerminalId === n.terminalId)?.suggestion : n.z ? docs.find((d) => d.docType === 'Z_RAPORU')?.suggestion : null;
              const sugNet = sug?.fields.net ?? sug?.fields.total ?? null;
              const entered = n.terminalId ? rows.filter((r) => r.terminalId === n.terminalId && !r.noActivity && isNum(r.amount)).reduce((s, r) => s + tr(r.amount), 0) : totals.total;
              return (
                <li key={n.key}>
                  <div className="dj-doc-need-head"><strong>{n.label}</strong>{n.present ? <StatusBadge tone="good">Eklendi</StatusBadge> : <StatusBadge tone="warning">Eksik</StatusBadge>}</div>
                  {sugNet !== null && sugNet !== undefined ? (
                    <p className="dj-small" style={{ margin: 0 }}>Belgeden okunan net tutar: <Money value={String(sugNet)} /> <span className="muted">(öneri; girdiğiniz <Money value={String(entered)} /> değişmez{Number(sugNet) !== entered ? ' — farklıysa satış adımında düzeltin' : ''})</span></p>
                  ) : n.present ? <p className="muted dj-small" style={{ margin: 0 }}>Otomatik okuma yapılmadı; tutarları siz girdiniz.</p> : null}
                  {sug?.issues?.length ? <p className="dj-small dj-text-warning" style={{ margin: 0 }}>⚠ {sug.issues.join('. ')}.</p> : null}
                  {sug && n.terminalId && sug.fields.terminal && terminals.find((t) => t.id === n.terminalId)?.last4 && String(sug.fields.terminal) !== terminals.find((t) => t.id === n.terminalId)?.last4 ? (
                    <Alert tone="warning" title="Rapordaki terminal bu cihaz değil gibi">Rapordaki terminal …{String(sug.fields.terminal)}, seçilen cihaz …{terminals.find((t) => t.id === n.terminalId)?.last4}. Doğru cihazın raporunu eklediğinizi kontrol edin; cihaz kendiliğinden değiştirilmez.</Alert>
                  ) : null}
                  {sug && (sug.fields.reportNo || sug.fields.time) ? <p className="muted dj-small" style={{ margin: 0 }}>Okunan: {[sug.fields.reportNo ? `rapor no ${sug.fields.reportNo}` : null, sug.fields.date ? date(String(sug.fields.date)) : null, sug.fields.time ? String(sug.fields.time) : null].filter(Boolean).join(' · ')}</p> : null}
                  {!n.present ? (
                    <>
                      <DocPicker compact busy={upload.busy} onPick={(f) => void upload.run(f, { terminalId: n.terminalId, meal: n.meal, z: n.z })} />
                      <Field label="Ekleyemiyorsanız nedeni" required hint="Fotoğraf eklerseniz gerekmez. Örn. cihazın kağıdı bitti">{(id) => <input id={id} value={reasons[n.key] ?? ''} maxLength={300} onChange={(e) => setReasons((r) => ({ ...r, [n.key]: e.target.value }))} />}</Field>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {upErr ? <Alert tone="critical" title="Belge yüklenemedi">{upErr}</Alert> : null}
        </>
      ) : null}

      {name === 'Kasa sayımı' ? (
        <>
          <Field label="Kasada saydığınız para" hint="Kasadaki tüm nakdi sayıp yazın. Sistemdeki tutar size gösterilmez; fark varsa merkez inceler. Gönderdikten sonra değiştirilemez.">{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} required />}</Field>
        </>
      ) : null}

      {name === 'Kontrol et ve gönder' ? (
        <>
          <dl className="dj-summary">
            <div className="dj-summary-row"><dt>Nakit satış</dt><dd><Money value={String(totals.cash)} /></dd></div>
            {terminals.map((t) => {
              const rs = rows.filter((r) => r.terminalId === t.id);
              return <div key={t.id} className="dj-summary-row"><dt>{t.name}{t.last4 ? ` …${t.last4}` : ''}</dt><dd>{rs.some((r) => r.noActivity) ? 'İşlem yok' : <Money value={String(rs.reduce((s, r) => s + (isNum(r.amount) ? tr(r.amount) : 0), 0))} />}</dd></div>;
            })}
            {totals.other > 0 ? <div className="dj-summary-row"><dt>Diğer tahsilatlar</dt><dd><Money value={String(totals.other)} /></dd></div> : null}
            <div className="dj-summary-row dj-summary-total"><dt>Toplam satış</dt><dd><Money value={String(totals.total)} /></dd></div>
            <div className="dj-summary-row"><dt>Belgeler</dt><dd>{needed.filter((n) => n.present).length}/{needed.length} eklendi</dd></div>
            {!correction ? <div className="dj-summary-row"><dt>Kasa sayımı</dt><dd><Money value={String(tr(counted))} /></dd></div> : null}
          </dl>
          {needed.some((n) => !n.present) ? <Alert tone="warning" title="Eksik belge gerekçeyle gönderilecek">{needed.filter((n) => !n.present).map((n) => `${n.label}: ${reasons[n.key]}`).join(' · ')}</Alert> : null}
          <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />}</Field>
          {correction ? <Field label="Neyi düzelttiniz?" optional>{(id) => <input id={id} value={fixReason} onChange={(e) => setFixReason(e.target.value)} maxLength={300} />}</Field> : null}
          {send.error ? (
            <Alert tone="critical" title={send.error.code === 'NETWORK' ? 'Gönderilemedi: bağlantı yok' : 'Gönderilemedi'}>
              {send.error.code === 'NETWORK' ? 'Gün sonu merkeze ulaşmadı. Bağlantıyı kontrol edip yeniden gönderin; aynı gün sonu ikinci kez kaydedilmez.' : send.error.message}
            </Alert>
          ) : null}
        </>
      ) : null}

      {/* Ana işlem çubuğu ekran altında sabit; klavye açıkken normal akışa döner (Paket 09) */}
      <div className="dj-sticky-footer">
        {name === 'Satışlar' ? <Totals t={totals} /> : null}
        {name === 'Belgeler' && docProblems.length ? <p className="muted dj-small dj-footer-hint" role="status">{docProblems[0]}</p> : null}
        <div className="dj-form-actions dj-step-actions">
          {step > 0 ? <Button type="button" onClick={() => setStep((s) => s - 1)} disabled={send.busy}>Geri</Button> : <span />}
          {name === 'Kontrol et ve gönder'
            ? <Button variant="primary" type="submit" busy={send.busy}>{correction ? 'Düzeltmeyi gönder' : 'Günü kapat ve gönder'}</Button>
            : <Button variant="primary" type="submit" disabled={!canNext}>Devam et</Button>}
        </div>
      </div>
    </form>
  );
}

/**
 * Paket 09.6: rapor fotoğrafından okunan tutar önerisi. Okunan değer girilen tutarın üzerine kendiliğinden yazılmaz;
 * "Okunanı kullan" ile uygulanır. Aynı cihazın birden fazla kapanış raporu ayrı satır olur (rapor no ile).
 */
function ReadHint({ docs, pick, what, current, busy, onPick, onUse, addLabel, otherDevice }: {
  docs: Doc[];
  pick: (s: NonNullable<Doc['suggestion']>) => string | null;
  what: string;
  current: string;
  busy: boolean;
  onPick: (f: File) => void;
  onUse: (v: { reportNo: string; net: string }[]) => void;
  addLabel: string;
  otherDevice?: (d: Doc) => string | null;
}) {
  if (!docs.length) return <details className="dj-read-add"><summary>{addLabel}</summary><DocPicker compact busy={busy} onPick={onPick} /></details>;
  if (docs.some((d) => d.reading === 'PENDING')) return <p className="muted dj-small" role="status" style={{ margin: 0 }}>Rapor okunuyor… Tutarı beklemeden de girebilirsiniz.</p>;
  const reads = docs.map((d) => ({ d, v: d.suggestion ? pick(d.suggestion) : null }));
  const other = otherDevice ? reads.map((r) => otherDevice(r.d)).find(Boolean) : null;
  if (reads.some((r) => r.v === null)) return <p className="muted dj-small" style={{ margin: 0 }}>Rapor eklendi; tutar okunamadı. Raporu kontrol edip elle girin.</p>;
  const list = reads.map((r) => ({ reportNo: String(r.d.suggestion?.fields.reportNo ?? ''), net: r.v! }));
  const total = list.reduce((s, r) => s + Number(r.net), 0);
  const same = list.map((r) => fmtTr(r.net)).join('+') === current;
  return (
    <div className="dj-read-hint" role="status">
      <span>{what}{list.length > 1 ? ` (${list.length} kapanış)` : ''}: <strong><Money value={String(total)} /></strong></span>
      {same ? <span className="muted dj-small">Girdiğiniz tutarla aynı ✓</span> : <button type="button" className="dj-linklike" onClick={() => onUse(list)}>Okunanı kullan</button>}
      {other ? <span className="dj-small dj-text-warning">⚠ Rapordaki terminal {other} gibi görünüyor; doğru cihazın raporu mu?</span> : null}
    </div>
  );
}

function Totals({ t }: { t: { cash: number; pos: number; other: number; total: number } }) {
  return (
    <div className="dj-dayend-totals" aria-live="polite">
      <div><span>Toplam POS</span><strong><Money value={String(t.pos)} /></strong></div>
      <div><span>Toplam satış</span><strong><Money value={String(t.total)} /></strong></div>
    </div>
  );
}

/**
 * Günün gün sonu zaten gönderildiyse (ör. gün sonundan sonra yeniden açılan vardiya) satış ikinci kez istenmez:
 * vardiya yalnız kör kasa sayımıyla kapanır.
 */
function AfterReportClose({ status, hasShift, onDone }: { status: string; hasShift?: boolean; onDone: Done }) {
  const [counted, setCounted] = useState('');
  const save = useSubmit(async () => {
    await api('/sube/vardiya-kapat', { method: 'POST', json: { counted: normalizeAmount(counted) } });
    await onDone({ tone: 'good', title: 'Vardiya kapatıldı', text: 'Satışlar günün gün sonu bildiriminde; ikinci kez gönderilmedi.' });
  });
  return (
    <div className="dj-form dj-form-one">
      <Alert tone="info" title="Bu günün gün sonu gönderildi">Durum: {status}. Düzeltme istenirse ana ekranda “Gönderilerim” altında görünür.</Alert>
      {hasShift ? (
        <form className="dj-form dj-form-one" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
          <p className="muted" style={{ margin: 0 }}>Açık vardiyanızı kapatmak için kasayı sayın. Sistemdeki tutar size gösterilmez.</p>
          <MoneyInput id="after-count" label="Kasada saydığınız para" value={counted} onChange={setCounted} />
          {save.error ? <Alert tone="critical" title="Kapatılamadı">{save.error.message}</Alert> : null}
          <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!counted.trim()}>Vardiyayı kapat</Button></div>
        </form>
      ) : null}
    </div>
  );
}
