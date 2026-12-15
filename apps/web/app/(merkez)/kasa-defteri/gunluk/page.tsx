'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useState } from 'react';
import { api, ApiError, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, tl } from '@/lib/format';
import { Alert, Button, Card, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { todayTr } from '@/components/cash-dialogs';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface Prep {
  account: { id: string; name: string; businessId: string; branchId: string | null; informal: boolean };
  date: string;
  balanceBefore: string;
  suggestedActivityId: string | null;
  sources: { id: string; name: string; uses: number; suggested?: boolean }[];
  cards: { id: string; name: string; dueDate: string; expected: string | null; amountMode: string }[];
  countedToday: { counted: string; difference: string } | null;
}
interface Cat { id: string; name: string; kind: 'OPEX' | 'COGS'; active: boolean }
interface Income { sourceId: string; amount: string; vehicles: string; memo: string }
interface Expense { ref: string; amount: string; memo: string; invoiceless: boolean | null }
interface Result { posted: number; created: number; balanceAfter: string; count: { expected: string; counted: string; difference: string } | null }

const num = (v: string) => Number(normalizeAmount(v) || 0);
const cents = (v: string) => Math.round(num(v) * 100);
const PAYROLL = 'Personel maaşı';

function DailyEntry() {
  const meta = useMeta();
  const params = useSearchParams();
  const cash = meta.accounts.filter((a) => a.kind === 'CASH');
  const [accountId, setAccount] = useState(params.get('accountId') ?? (cash.length === 1 ? cash[0].id : ''));
  const [day, setDay] = useState(todayTr());
  const prep = useApi<Prep>(accountId ? `/kasa-defteri/gunluk-hazirlik?accountId=${accountId}&date=${day}` : null);
  const cats = useApi<{ items: Cat[] }>('/gider-kalemleri');
  const p = prep.data && prep.data.account.id === accountId ? prep.data : null;
  /** null: öneri kullanılır (son 90 günde bu kasadaki satışların faaliyeti) */
  const [activityChoice, setActivity] = useState<string | null>(null);
  const activityId = activityChoice ?? p?.suggestedActivityId ?? '';
  const [incomes, setIncomes] = useState<Income[]>([{ sourceId: '', amount: '', vehicles: '', memo: '' }]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [drawAmt, setDraw] = useState('');
  const [drawMemo, setDrawMemo] = useState('');
  const [inAmt, setIn] = useState('');
  const [counted, setCounted] = useState('');
  const [key, setKey] = useState(newKey());
  const [done, setDone] = useState<Result | null>(null);

  /** İlk gelir satırında kaynak seçilmemişse bu kasada en sık kullanılan kaynak önerilir */
  const srcOf = (r: Income, i: number) => r.sourceId || (i === 0 && (p?.sources[0]?.uses || p?.sources[0]?.suggested) ? p.sources[0].id : '');

  const parking = meta.activities.find((a) => a.id === activityId)?.code === 'PARKING';
  const catOptions = (cats.data?.items ?? []).filter((c) => c.active && c.name !== PAYROLL);
  const incomeTotal = incomes.reduce((s, r) => s + cents(r.amount), 0);
  const expenseTotal = expenses.reduce((s, r) => s + cents(r.amount), 0);
  const expected = p ? (cents(p.balanceBefore) + incomeTotal - expenseTotal - cents(drawAmt) + cents(inAmt)) / 100 : null;
  const diff = expected !== null && counted ? (cents(counted) - Math.round(expected * 100)) / 100 : null;
  const empty = !incomes.some((r) => num(r.amount) > 0) && !expenses.some((r) => num(r.amount) > 0) && !num(drawAmt) && !num(inAmt) && !counted;
  const incomplete = incomes.some((r, i) => num(r.amount) > 0 && !srcOf(r, i)) || expenses.some((r) => num(r.amount) > 0 && !r.ref);

  const submit = useSubmit(async () => {
    const r = await api<Result>('/kasa-defteri/gunluk', {
      method: 'POST',
      json: {
        accountId,
        date: day,
        idempotencyKey: key,
        activityId: activityId || null,
        incomes: incomes.map((x, i) => ({ ...x, sourceId: srcOf(x, i) })).filter((x) => num(x.amount) > 0).map((x) => ({ incomeSourceId: x.sourceId, amount: normalizeAmount(x.amount), vehicleCount: parking && x.vehicles ? Number(x.vehicles) : undefined, memo: x.memo || undefined })),
        expenses: expenses.filter((x) => num(x.amount) > 0).map((x) => {
          const [kind, id] = x.ref.split(':');
          return { ...(kind === 'card' ? { recurringExpenseId: id } : { categoryId: id }), amount: normalizeAmount(x.amount), memo: x.memo || undefined, invoiceless: x.invoiceless ?? undefined };
        }),
        ownerDraw: num(drawAmt) > 0 ? { amount: normalizeAmount(drawAmt), memo: drawMemo || undefined } : undefined,
        ownerContribution: num(inAmt) > 0 ? { amount: normalizeAmount(inAmt) } : undefined,
        counted: counted ? normalizeAmount(counted) || '0' : undefined,
      },
    });
    setDone(r);
    return r;
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit.run();
  };
  const reset = () => {
    setDone(null);
    setKey(newKey());
    setIncomes([{ sourceId: '', amount: '', vehicles: '', memo: '' }]);
    setExpenses([]);
    setDraw('');
    setDrawMemo('');
    setIn('');
    setCounted('');
    setActivity(null);
    void prep.reload();
  };
  const upd = <T,>(list: T[], set: (v: T[]) => void, i: number, patch: Partial<T>) => set(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const fieldErr = (e: ApiError | null) => (Array.isArray(e?.details) ? (e!.details as { field: string; message: string }[]).map((d) => d.message).join(' ') : null);
  const informal = !!p?.account.informal;
  const bookHref = `/kasa-defteri?accountId=${accountId}&month=${day.slice(0, 7)}`;

  return (
    <>
      <PageHeader title="Günlük kasa girişi" description="Günün gelen parası, masrafları, elden nakit çıkışı ve gün sonu sayımı tek formda. Hepsi birlikte kaydedilir; biri hatalıysa hiçbiri kaydedilmez." actions={<Link className="dj-btn" href={accountId ? bookHref : '/kasa-defteri'}>Kasa defteri</Link>} />
      <ProcedureNote>
        <ul>
          <li>Gelen para için kaynağı seçin (otopark hasılatı, abonelik…). Masraf için gider kalemini veya bu ay ödenecek masraf kartını seçin.</li>
          <li>Elden nakit çıkışı gider değildir; kasadan çıkar ve elden nakit hesabına yazılır. Günün hasılatını Gelen para bölümüne girin.</li>
          <li>Sayılan tutarı girerseniz beklenen kasa sunucuda hesaplanır, fark kayda alınır ve incelemeye düşer.</li>
          <li>Maaş ödemesi bu formdan girilmez; Personel ve maaş ekranını kullanın (bordro izni gerekir).</li>
        </ul>
      </ProcedureNote>
      {done ? (
        <Alert
          tone={done.count && done.count.difference !== '0.00' ? 'warning' : 'good'}
          title={done.created ? `${done.created} kayıt girildi` : 'Bu form zaten kaydedilmişti (tekrar gönderim engellendi)'}
          action={<div className="row"><Link className="dj-btn" href={bookHref}>Kasa defterini aç</Link><Button variant="primary" onClick={reset}>Yeni giriş yap</Button></div>}
        >
          Kasada şimdi <strong><Money value={done.balanceAfter} /></strong>.
          {done.count ? <> Beklenen <Money value={done.count.expected} />, sayılan <Money value={done.count.counted} />, fark <strong><Money value={done.count.difference} sign /></strong>{done.count.difference !== '0.00' ? ' (incelemeye düştü)' : ''}.</> : null}
        </Alert>
      ) : (
        <form className="stack" onSubmit={onSubmit} noValidate>
          <Card title="Kasa ve gün">
            <div className="dj-form">
              <Field label="Kasa" hint={cash.length ? undefined : 'Kapsamınızda kasa yok'}>
                {(id) => (
                  <select id={id} value={accountId} onChange={(e) => { setAccount(e.target.value); setActivity(null); setExpenses([]); }} required>
                    <option value="">Kasa seçin</option>
                    {meta.businesses.map((b) => {
                      const list = cash.filter((a) => a.businessId === b.id);
                      return list.length ? <optgroup key={b.id} label={b.shortName}>{list.map((a) => <option key={a.id} value={a.id}>{a.name}{a.informal ? ' (belgesiz)' : ''}</option>)}</optgroup> : null;
                    })}
                  </select>
                )}
              </Field>
              <Field label="Gün">{(id) => <input id={id} type="date" value={day} max={todayTr()} onChange={(e) => setDay(e.target.value)} required />}</Field>
              <Field label="Faaliyet" optional hint={p?.suggestedActivityId && p.suggestedActivityId === activityId ? 'Bu kasadaki son satışlara göre önerildi' : undefined}>
                {(id) => <select id={id} value={activityId} onChange={(e) => setActivity(e.target.value)}><SelectOptions items={meta.activities} placeholder="Faaliyet seçin" /></select>}
              </Field>
            </div>
            {prep.loading && !p ? <Loading /> : prep.error ? <Alert tone="critical" title="Kasa bilgisi alınamadı">{prep.error.message}</Alert> : p ? (
              <p style={{ marginBottom: 0 }}>
                {bizName(meta, p.account.businessId)} · {branchName(meta, p.account.branchId)} {informal ? <StatusBadge tone="info">Belgesiz kasa: kayıtlar faturasız girilir</StatusBadge> : null}
                <br />{date(p.date)} itibarıyla kasada (bu günün önceki kayıtları dahil): <strong><Money value={p.balanceBefore} /></strong>
                {p.countedToday ? <><br /><StatusBadge tone="warning">Bu gün için sayım zaten girildi</StatusBadge> Sayılan <Money value={p.countedToday.counted} />, fark <Money value={p.countedToday.difference} sign /></> : null}
              </p>
            ) : null}
          </Card>

          <Card title="Gelen para" subtitle="Her tutarın nereden geldiğini seçin (otopark hasılatı, abonelik…).">
            <ul className="dj-entry-rows">
              {incomes.map((r, i) => (
                <li key={i}>
                  <Field label={`Kaynak ${i + 1}`}>
                    {(id) => <select id={id} value={srcOf(r, i)} onChange={(e) => upd(incomes, setIncomes, i, { sourceId: e.target.value })}><SelectOptions items={(p?.sources ?? []).map((s) => ({ id: s.id, name: s.name }))} placeholder="Kaynak seçin" /></select>}
                  </Field>
                  <Field label="Tutar">{(id) => <MoneyInput id={id} value={r.amount} onChange={(v) => upd(incomes, setIncomes, i, { amount: v })} />}</Field>
                  {parking ? <Field label="Araç sayısı" optional>{(id) => <input id={id} inputMode="numeric" value={r.vehicles} onChange={(e) => upd(incomes, setIncomes, i, { vehicles: e.target.value.replace(/\D/g, '') })} />}</Field> : null}
                  <Field label="Açıklama" optional>{(id) => <input id={id} maxLength={300} value={r.memo} onChange={(e) => upd(incomes, setIncomes, i, { memo: e.target.value })} />}</Field>
                  {incomes.length > 1 ? <Button type="button" variant="ghost" size="sm" aria-label={`Gelir satırı ${i + 1} kaldır`} onClick={() => setIncomes(incomes.filter((_, j) => j !== i))}>Satırı kaldır</Button> : null}
                </li>
              ))}
            </ul>
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 'var(--dj-space-3)' }}>
              <Button type="button" size="sm" onClick={() => setIncomes([...incomes, { sourceId: '', amount: '', vehicles: '', memo: '' }])}>Gelir satırı ekle</Button>
              <span>Toplam gelen <strong className="num">{tl(incomeTotal / 100)}</strong></span>
            </div>
          </Card>

          <Card title="Masraflar" subtitle="Gider kalemini veya bu ay ödenecek masraf kartını seçin. Faturalar (elektrik, su) ve ödenen kira kasa defterinde ayrı başlıkta görünür.">
            {expenses.length ? (
              <ul className="dj-entry-rows">
                {expenses.map((r, i) => {
                  const card = r.ref.startsWith('card:') ? p?.cards.find((c) => `card:${c.id}` === r.ref) : null;
                  return (
                    <li key={i}>
                      <Field label={`Masraf ${i + 1}`}>
                        {(id) => (
                          <select id={id} value={r.ref} onChange={(e) => { const c = p?.cards.find((x) => `card:${x.id}` === e.target.value); upd(expenses, setExpenses, i, { ref: e.target.value, amount: c?.expected && !r.amount ? c.expected.replace('.', ',') : r.amount }); }}>
                            <option value="">Kalem veya masraf kartı seçin</option>
                            {p?.cards.length ? <optgroup label="Bu ay ödenecek masraf kartları">{p.cards.map((c) => <option key={c.id} value={`card:${c.id}`}>{c.name} (son gün {date(c.dueDate)})</option>)}</optgroup> : null}
                            <optgroup label="Gider kalemleri">{catOptions.filter((c) => c.kind === 'OPEX').map((c) => <option key={c.id} value={`cat:${c.id}`}>{c.name}</option>)}</optgroup>
                            <optgroup label="Maliyet (malzeme) kalemleri">{catOptions.filter((c) => c.kind === 'COGS').map((c) => <option key={c.id} value={`cat:${c.id}`}>{c.name}</option>)}</optgroup>
                          </select>
                        )}
                      </Field>
                      <Field label="Tutar" hint={card?.expected ? `Kartta ${card.amountMode === 'FIXED' ? 'sabit' : 'tahmini'} tutar ${tl(card.expected)}; gerçek tutarı girin` : undefined}>{(id) => <MoneyInput id={id} value={r.amount} onChange={(v) => upd(expenses, setExpenses, i, { amount: v })} />}</Field>
                      <Field label="Açıklama" optional>{(id) => <input id={id} maxLength={300} value={r.memo} onChange={(e) => upd(expenses, setExpenses, i, { memo: e.target.value })} />}</Field>
                      <div className="dj-checks"><label><input type="checkbox" checked={r.invoiceless ?? informal} onChange={(e) => upd(expenses, setExpenses, i, { invoiceless: e.target.checked })} /> Faturasız / fişsiz</label></div>
                      <Button type="button" variant="ghost" size="sm" aria-label={`Masraf satırı ${i + 1} kaldır`} onClick={() => setExpenses(expenses.filter((_, j) => j !== i))}>Satırı kaldır</Button>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="muted" style={{ marginTop: 0 }}>Bugün masraf yoksa boş bırakın.</p>}
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 'var(--dj-space-3)' }}>
              <Button type="button" size="sm" disabled={!p} onClick={() => setExpenses([...expenses, { ref: '', amount: '', memo: '', invoiceless: null }])}>Masraf satırı ekle</Button>
              <span>Toplam masraf <strong className="num">{tl(expenseTotal / 100)}</strong></span>
            </div>
          </Card>

          <Card title="Elden nakit" subtitle="Gelir veya gider değildir; kasadan elden çıkan veya kasaya elden giren para olarak ayrı izlenir.">
            <div className="dj-form">
              <Field label="Elden nakit çıkışı" optional>{(id) => <MoneyInput id={id} value={drawAmt} onChange={setDraw} />}</Field>
              <Field label="Teslim notu" optional hint="Örn. kime, ne zaman">{(id) => <input id={id} maxLength={300} value={drawMemo} onChange={(e) => setDrawMemo(e.target.value)} />}</Field>
              <Field label="Elden nakit girişi" optional>{(id) => <MoneyInput id={id} value={inAmt} onChange={setIn} />}</Field>
            </div>
          </Card>

          <Card title="Gün sonu sayımı" subtitle="İsteğe bağlı. Sayılan tutarı girerseniz fark hemen hesaplanır.">
            <div className="dj-form">
              <Field label="Kasada sayılan tutar" optional>{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} />}</Field>
            </div>
            {expected !== null ? (
              <dl className="dj-dayend-figs" style={{ maxWidth: 420, marginTop: 'var(--dj-space-3)' }}>
                <div><dt>Gün başı / önceki kayıtlar</dt><dd><Money value={p!.balanceBefore} /></dd></div>
                <div><dt>+ Gelen</dt><dd><Money value={incomeTotal / 100} /></dd></div>
                <div><dt>− Masraf</dt><dd><Money value={expenseTotal / 100} /></dd></div>
                <div><dt>− Elden nakit çıkışı / + Elden nakit girişi</dt><dd><Money value={(cents(inAmt) - cents(drawAmt)) / 100} sign /></dd></div>
                <div><dt><strong>Beklenen kasa</strong></dt><dd><strong><Money value={expected} /></strong></dd></div>
                {diff !== null ? <div><dt>Sayım farkı (ön izleme)</dt><dd><Money value={diff} sign /></dd></div> : null}
              </dl>
            ) : null}
          </Card>

          {submit.error ? <Alert tone="critical" title="Kaydedilemedi">{submit.error.message} {fieldErr(submit.error)}</Alert> : null}
          {incomplete ? <Alert tone="warning" title="Eksik seçim">Tutar girilen her gelir satırında kaynak, her masraf satırında kalem veya masraf kartı seçilmeli.</Alert> : null}
          <div className="row">
            <Button variant="primary" type="submit" busy={submit.busy} disabled={!accountId || !p || empty || incomplete}>Günü kaydet</Button>
            <Link className="dj-btn" href="/kasa-defteri">Vazgeç</Link>
          </div>
        </form>
      )}
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <DailyEntry />
    </Suspense>
  );
}
