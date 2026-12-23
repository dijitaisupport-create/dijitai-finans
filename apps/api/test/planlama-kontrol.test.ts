/**
 * Paket 07 son kontroller — finansal hesaplama, takvim, başa baş/bütçe, senaryo ve Patron Özeti doğrulaması.
 * Gerçek PostgreSQL + HTTP API, her senaryo kendi sentetik müşterisinde.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as core from '@dijitai-finans/core';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});
type T = Awaited<ReturnType<typeof freshTenant>>;
const acc = (t: T, b: string, kind: string) => t.accounts.find((a) => a.businessId === b && a.kind === kind && !(a as { informal?: boolean }).informal)!.id;
const today = core.todayInTz();
const m = today.slice(0, 7);
const monthEnd = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const inMonth = (n: number) => (core.addDays(today, n) <= monthEnd ? core.addDays(today, n) : monthEnd);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = (r: { status: number; body: any }) => {
  if (r.status !== 201 && r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r;
};
const d = (a: string, b: string) => core.money(b).minus(a).toFixed(2);

describe('Paket 07 son kontroller', () => {
  it('1) açılış gelir değil; bekleyen POS kullanılabilir nakitte değil; şirketler arası transfer grup akışını şişirmez; ortak hareketi kârı değiştirmez', async () => {
    const t = await freshTenant('k-hesap');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const B = t.businesses.B;
    const bankA = acc(t, A, 'BANK');
    const bankB = acc(t, B, 'BANK');
    const posA = acc(t, A, 'POS_PENDING');
    const st = async (biz?: string) => (await y.get(`/api/planlama/durum${biz ? `?businessId=${biz}` : ''}`)).body;
    const kpi = async () => (await y.get(`/api/panel?businessId=${A}`)).body.kpis;
    const [g0, a0, b0, k0] = [await st(), await st(A), await st(B), await kpi()];
    const post = (b: Record<string, unknown>) => y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: A, date: today, ...b });

    ok(await post({ type: 'OPENING', amount: '50000', accountId: bankA }));
    ok(await post({ type: 'CARD_SALE', amount: '10000', accountId: posA }));
    ok(await y.post('/api/transferler').send({ fromAccountId: bankA, toAccountId: bankB, amount: '20000', date: today, purpose: 'Fon transferi', idempotencyKey: key() }));
    const p = (await y.post('/api/ortaklar').send({ businessId: A, name: 'Kontrol Ortak Sentetik' })).body.id;
    ok(await y.post(`/api/ortaklar/${p}/hareket`).send({ type: 'PARTNER_DEPOSIT', amount: '3000', accountId: bankA, date: today, idempotencyKey: key() }));
    ok(await y.post(`/api/ortaklar/${p}/hareket`).send({ type: 'PARTNER_WITHDRAWAL', amount: '1000', accountId: bankA, date: today, idempotencyKey: key() }));

    const [g1, a1, b1, k1] = [await st(), await st(A), await st(B), await kpi()];
    // Açılış: nakit artar, gerçekleşen giriş artmaz; kart satışı: bekleyen POS nakitte değil, tahmini girişte
    expect(d(a0.currentCash, a1.currentCash)).toBe('32000.00'); // 50.000 − 20.000 + 3.000 − 1.000
    expect(d(a0.realized.operatingIn, a1.realized.operatingIn)).toBe('0.00');
    expect(d(a0.expected.estimated.inflow, a1.expected.estimated.inflow)).toBe('10000.00');
    // Tek işletme: transfer finansman satırında gerçek çıkış/giriş
    expect(d(a0.realized.financingOut, a1.realized.financingOut)).toBe('21000.00'); // 20.000 transfer + 1.000 ortak çekme
    expect(d(b0.realized.financingIn, b1.realized.financingIn)).toBe('20000.00');
    // Grup: transfer akış sayılmaz, toplam nakit yalnız açılış + ortak net kadar değişir
    expect(d(g0.realized.operatingIn, g1.realized.operatingIn)).toBe('0.00');
    expect(d(g0.realized.financingIn, g1.realized.financingIn)).toBe('3000.00');
    expect(d(g0.realized.financingOut, g1.realized.financingOut)).toBe('1000.00');
    expect(d(g0.currentCash, g1.currentCash)).toBe('52000.00');
    // Gelir: yalnız kart satışı; açılış ve ortak hareketi sonuca girmez
    const v = (x: { current: string | null }) => x.current ?? '0';
    expect(d(v(k0.netRevenue), v(k1.netRevenue))).toBe('10000.00');
    expect(d(v(k0.managementResult), v(k1.managementResult))).toBe('10000.00');
    expect(d(v(k0.availableCash), v(k1.availableCash))).toBe('32000.00');
  });

  it('2) takvim: kısmi ödeme kalanı, iptal edilen borç düşer, masraf kartı kaydı tahmini tekrar saymaz, vadesi geçmiş kaybolmaz, kapanış → ertesi gün açılışı', async () => {
    const t = await freshTenant('k-takvim');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const bank = acc(t, A, 'BANK');
    const cal = async () => (await y.get(`/api/planlama/takvim?view=day&businessId=${A}&days=20`)).body;
    const c0 = await cal();
    const cp = (await y.post('/api/cariler').send({ name: 'Kontrol Tedarikçi (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const due = inMonth(4);
    const post = (b: Record<string, unknown>) => y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: A, date: today, ...b });
    ok(await post({ type: 'EXPENSE_ACCRUED', counterpartyId: cp, dueDate: due, amount: '12000', category: 'Temizlik' }));
    const cancel = ok(await post({ type: 'EXPENSE_ACCRUED', counterpartyId: cp, dueDate: due, amount: '5000', category: 'Temizlik' })).body as { id?: string; journalId?: string };
    ok(await post({ type: 'PAYABLE_PAYMENT', counterpartyId: cp, amount: '4000', accountId: bank }));
    const cancelId = (cancel.id ?? cancel.journalId)!;
    ok(await y.post(`/api/hareketler/${cancelId}/ters-kayit`).send({ reason: 'Mükerrer giriş (sentetik test)' }));
    const c1 = await cal();
    const day = (c: { periods: { key: string; outflow: string }[] }) => c.periods.find((x) => x.key === due)!;
    // 12.000 − 4.000 kısmi ödeme = 8.000 kalan; iptal edilen 5.000 takvimde yok; FIFO ile kalan tek kez
    expect(d(day(c0).outflow, day(c1).outflow)).toBe('8000.00');
    // Kapanış bir sonraki günün açılışıdır
    for (let i = 1; i < c1.periods.length; i++) expect(c1.periods[i].opening).toBe(c1.periods[i - 1].closing);
    expect(c1.periods[0].opening).toBe(c1.opening);

    // Masraf kartı: kaydedilince tahmin olarak tekrar sayılmaz (aynı ödeme iki kaynaktan gelmez)
    const catId = (await y.get('/api/gider-kalemleri')).body.items.find((c: { name: string }) => c.name === 'Elektrik').id as string;
    // Masraf kartı günü 1–28 olmalı: ayın 24'ünden sonra inMonth(5) 29+ olabilir (takvime bağlı test hatası)
    const dueDay = Math.min(28, Number(inMonth(5).slice(8, 10)));
    const card = ok(await y.post('/api/masraf-kartlari').send({ name: 'Kontrol elektrik', businessId: A, categoryId: catId, dueDay, counterpartyId: cp, amountMode: 'ESTIMATED', amount: '6000', startMonth: m })).body.id as string;
    const cardDue = `${m}-${String(dueDay).padStart(2, '0')}`;
    const c2 = await cal();
    const before = core.money(c2.periods.find((x: { key: string }) => x.key === cardDue)?.outflow ?? '0');
    ok(await y.post(`/api/masraf-kartlari/${card}/kaydet`).send({ period: m, date: today, amount: '6200', mode: 'ACCRUED', dueDate: cardDue, idempotencyKey: key() }));
    const c3 = await cal();
    const after = core.money(c3.periods.find((x: { key: string }) => x.key === cardDue)?.outflow ?? '0');
    // Tahmini 6.000 çıkar, kayıtlı borç 6.200 girer: fark +200 (çift sayım yok)
    expect(after.minus(before).toFixed(2)).toBe('200.00');

    // Vadesi geçmiş borç kaybolmaz: takvim dışında ayrıca gösterilir
    const o0 = c3.overdue;
    // Ayrı cari: aynı carideki ödemeler FIFO ile en eski borcu kapatır
    const cp2 = (await y.post('/api/cariler').send({ name: 'Kontrol Gecikmiş (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    ok(await post({ type: 'EXPENSE_ACCRUED', counterpartyId: cp2, date: core.addDays(today, -20), dueDate: core.addDays(today, -5), amount: '700', category: 'Temizlik' }));
    const c4 = await cal();
    expect(d(o0.outflow, c4.overdue.outflow)).toBe('700.00');
    expect(c4.overdue.count).toBe(o0.count + 1);
  });

  it('2b) nakit açığı oluşacak ilk tarih: bakiyenin eksiye düştüğü ilk gün', async () => {
    const t = await freshTenant('k-acik');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const B = t.businesses.B;
    const cp = (await y.post('/api/cariler').send({ name: 'Kontrol Büyük Borç (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const c0 = (await y.get(`/api/planlama/takvim?view=day&businessId=${B}&days=10`)).body;
    const due = core.addDays(today, 3);
    const need = core.money(c0.periods.find((p: { key: string }) => p.key === due).closing).plus(1000);
    ok(await y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: B, date: today, type: 'EXPENSE_ACCRUED', counterpartyId: cp, dueDate: due, amount: need.toFixed(2), category: 'Temizlik' }));
    const c1 = (await y.get(`/api/planlama/takvim?view=day&businessId=${B}&days=10`)).body;
    const first = c1.periods.find((p: { closing: string }) => core.money(p.closing).lt(0))?.key ?? null;
    expect(c1.firstGapDate).toBe(first);
    expect(c1.firstGapDate <= due).toBe(true);
  });

  it('3) bütçe: gerçekleşen, kalan, aşım ve ay sonu beklenen doğru', async () => {
    const t = await freshTenant('k-butce');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const mm = '2026-09';
    const bank = acc(t, A, 'BANK');
    ok(await y.put('/api/butce').send({ businessId: A, month: mm, lines: [{ kind: 'OPEX', category: 'Temizlik', amount: '1000' }, { kind: 'OPEX', category: 'Kırtasiye', amount: '500' }] }));
    const v0 = (await y.get(`/api/butce?month=${mm}&businessId=${A}`)).body;
    const row0 = (c: string) => v0.rows.find((r: { category: string }) => r.category === c);
    const base = { t: core.money(row0('Temizlik').actual), k: core.money(row0('Kırtasiye').actual) };
    ok(await y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: A, date: `${mm}-10`, type: 'EXPENSE_PAID', amount: '1300', category: 'Temizlik', accountId: bank }));
    ok(await y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: A, date: `${mm}-11`, type: 'EXPENSE_PAID', amount: '200', category: 'Kırtasiye', accountId: bank }));
    const v1 = (await y.get(`/api/butce?month=${mm}&businessId=${A}`)).body;
    const row = (c: string) => v1.rows.find((r: { category: string }) => r.category === c);
    const tem = row('Temizlik');
    const kir = row('Kırtasiye');
    const tAct = base.t.plus(1300);
    const kAct = base.k.plus(200);
    expect(tem.actual).toBe(tAct.toFixed(2));
    expect(tem.overrun).toBe(tAct.gt(1000) ? tAct.minus(1000).toFixed(2) : null);
    expect(tem.remaining).toBe(core.Decimal.max(core.money(1000).minus(tAct), 0).toFixed(2));
    expect(kir.remaining).toBe(core.Decimal.max(core.money(500).minus(kAct), 0).toFixed(2));
    // Geçmiş ayda ay sonu beklenen = gerçekleşen
    expect(tem.expectedMonthEnd).toBe(tem.actual);
  });

  it('4) senaryo: birden çok değişken birlikte, mevcut durumla yan yana; kayıt, bakiye ve rapor değişmez', async () => {
    const t = await freshTenant('k-senaryo');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const count = async () => (await t.db.journal.count({ where: { tenantId: t.tenantId } })) + (await t.db.journalLine.count({ where: { tenantId: t.tenantId } })) + (await t.db.budgetLine.count({ where: { tenantId: t.tenantId } }));
    const panel0 = (await y.get('/api/panel')).body.kpis;
    const c0 = await count();
    const base = { revenue: '100000', variableCosts: '40000', salaries: '20000', rent: '10000', otherFixed: '5000', openingCash: '50000' };
    const r = ok(await y.post('/api/planlama/senaryolar/hesapla').send({ drafts: [
      { name: 'Kira', params: { rentIncreasePct: 20, base } },
      { name: 'Birleşik', params: { rentIncreasePct: 20, salesChangePct: -10, priceChangePct: 5, investment: '12000', base } },
    ] })).body;
    expect(r.results[0]).toMatchObject({ name: 'Mevcut durum', baseline: true });
    const [, kira, bir] = r.results;
    // Birleşik aylık: satış 100.000 × 0,9 × 1,05 = 94.500; değişken 40.000 × 0,9 = 36.000; kira 12.000; maaş 20.000; diğer 5.000 → sonuç 21.500
    expect(core.money(bir.totals.result).div(r.months).toFixed(2)).toBe('21500.00');
    expect(core.money(kira.totals.result).div(r.months).toFixed(2)).toBe('23000.00');
    expect(core.money(bir.totals.endCash).toFixed(2)).toBe(core.money(base.openingCash).plus(core.money(bir.totals.result)).minus(12000).toFixed(2));
    expect(bir.vsBaseline.result).toBe(core.money(bir.totals.result).minus(r.results[0].totals.result).toFixed(2));
    expect(r.results[0].vsBaseline).toBeNull();
    expect(await count()).toBe(c0);
    expect((await y.get('/api/panel')).body.kpis.availableCash.current).toBe(panel0.availableCash.current);
  });

  it('5) Patron Özeti planı: yalnız toplamlar; ayrıntıda kişi, maaş, belge, açıklama yok', async () => {
    const t = await freshTenant('k-patron');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const A = t.businesses.A;
    const cp = (await y.post('/api/cariler').send({ name: 'GİZLİ CARİ ADI', kind: 'SUPPLIER' })).body.id as string;
    ok(await y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: A, date: today, type: 'EXPENSE_ACCRUED', counterpartyId: cp, dueDate: inMonth(2), amount: '4321', category: 'Temizlik', memo: 'GİZLİ AÇIKLAMA' }));
    const r = await owner.get('/api/ozet/plan');
    expect(r.status).toBe(200);
    const txt = JSON.stringify(r.body);
    for (const s of ['GİZLİ', 'Temizlik', 'memo', 'counterparty', 'fullName', 'monthlySalary', '"SALARY"', '"SGK"', 'iban', 'document', 'label', 'journalId']) expect(txt).not.toContain(s);
    const names = (await t.db.employee.findMany({ where: { tenantId: t.tenantId }, select: { fullName: true }, take: 20 })).map((e) => e.fullName);
    for (const n of names) expect(txt).not.toContain(n);
    for (const u of ['/api/planlama/takvim?view=day', '/api/planlama/durum', '/api/nakit-tahmini', '/api/butce', '/api/ortaklar', '/api/planlama/senaryolar']) expect((await owner.get(u)).status).toBe(403);
    expect((await owner.get('/api/ozet/plan?branchId=00000000-0000-0000-0000-000000000000')).status).toBe(400);
  });
});
