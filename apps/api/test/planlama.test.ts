/**
 * Finansal planlama — gerçek PostgreSQL + HTTP API, sentetik veri.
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
const bankOf = (t: T, b: string) => t.accounts.find((a) => a.businessId === b && a.kind === 'BANK')!.id;
const today = core.todayInTz();
const m = today.slice(0, 7);
const monthEnd = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const soon = core.addDays(today, 3) <= monthEnd ? core.addDays(today, 3) : monthEnd;
const ok = (r: { status: number; body: unknown }) => {
  if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r;
};
const d = (a: string, b: string) => core.money(b).minus(a).toFixed(2);

describe('Finansal planlama', () => {
  it('gerçekleşen/kesin/tahmini ayrımı: açılış ve transfer akış sayılmaz, ortak/kredi finansman satırında, kısmi tahsilat tek kez beklenir', async () => {
    const t = await freshTenant('plan-durum');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.A;
    const bank = bankOf(t, biz);
    const cash = t.accounts.find((a) => a.businessId === biz && a.kind === 'CASH' && !a.informal)!.id;
    const s0 = (await y.get(`/api/planlama/durum?businessId=${biz}`)).body;

    const post = (b: Record<string, unknown>) => y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: biz, date: `${m}-01`, ...b });
    expect((await post({ type: 'OPENING', amount: '50000', accountId: bank })).status).toBe(201);
    expect((await post({ type: 'CASH_SALE', amount: '7000', accountId: bank })).status).toBe(201);
    expect((await post({ type: 'EXPENSE_PAID', amount: '2000', accountId: bank, category: 'Temizlik' })).status).toBe(201);
    ok(await y.post('/api/transferler').send({ fromAccountId: bank, toAccountId: cash, amount: '1000', date: `${m}-01`, purpose: 'Kasa-banka aktarımı', idempotencyKey: key() }));
    const cp = (await y.post('/api/cariler').send({ name: 'Plan Müşteri (sentetik)', kind: 'CUSTOMER' })).body.id as string;
    ok(await post({ type: 'CREDIT_SALE', amount: '9000', dueDate: soon, counterpartyId: cp }));
    ok(await post({ type: 'COLLECTION', amount: '4000', accountId: bank, counterpartyId: cp })); // kısmi tahsilat
    const p = (await y.post('/api/ortaklar').send({ businessId: biz, name: 'Plan Ortak Sentetik' })).body.id;
    expect((await y.post(`/api/ortaklar/${p}/hareket`).send({ type: 'PARTNER_DEPOSIT', amount: '3000', accountId: bank, date: `${m}-01`, idempotencyKey: key() })).status).toBe(201);

    const s = (await y.get(`/api/planlama/durum?businessId=${biz}`)).body;
    expect(d(s0.realized.operatingIn, s.realized.operatingIn)).toBe('11000.00'); // 7.000 satış + 4.000 tahsilat
    expect(d(s0.realized.operatingOut, s.realized.operatingOut)).toBe('2000.00');
    expect(d(s0.realized.financingIn, s.realized.financingIn)).toBe('3000.00');
    expect(d(s0.currentCash, s.currentCash)).toBe('62000.00'); // 50.000 + 7.000 − 2.000 + 4.000 + 3.000
    expect(d(s0.expected.firm.inflow, s.expected.firm.inflow)).toBe('5000.00'); // kalan alacak bir kez
    expect(core.money(s.periodEndCash.firmOnly).toFixed(2)).toBe(core.money(s.currentCash).plus(s.expected.firm.inflow).minus(s.expected.firm.outflow).toFixed(2));
    expect(s.periodEnd).toBe(monthEnd);
  });

  it('takvim: kesin borç nakdi aşarsa açık günü işaretlenir; hafta ve ay görünümü aynı kapanışa ulaşır', async () => {
    const t = await freshTenant('plan-takvim');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.B;
    const bank = bankOf(t, biz);
    await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: biz, date: `${m}-01`, amount: '1000', accountId: bank });
    const due = core.addDays(today, 2);
    const cp = (await y.post('/api/cariler').send({ name: 'Plan Vergi Dairesi (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    ok(await y.post('/api/hareketler').send({ counterpartyId: cp, type: 'EXPENSE_ACCRUED', idempotencyKey: key(), businessId: biz, date: today, dueDate: due, amount: '900000', category: 'Vergi, harç ve aidat' }));
    const c = (await y.get(`/api/planlama/takvim?view=day&businessId=${biz}&days=14`)).body;
    expect(c.periods).toHaveLength(14);
    expect(c.firstGapDate).not.toBeNull();
    expect(c.firstGapDate <= due).toBe(true);
    const day = c.periods.find((x: { key: string }) => x.key === due);
    expect(day.byType.TAX).toBe('-900000.00');
    const w = (await y.get(`/api/planlama/takvim?view=week&businessId=${biz}&days=14`)).body;
    expect(w.periods.at(-1).closing).toBe(c.periods.at(-1).closing);
    expect(w.periods.reduce((s: number, x: { gapDays: number }) => s + x.gapDays, 0)).toBe(c.periods.filter((x: { gapDays: number }) => x.gapDays).length);
  });

  it('başa baş: maliyet yoksa kesin değil; katkı ve hedef doğru; kapsam dışı şube reddedilir', async () => {
    const t = await freshTenant('plan-bb');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const biz = t.businesses.C ?? t.businesses.A;
    const bank = bankOf(t, biz);
    const mm = '2026-09'; // sentetik veriden bağımsız geçmiş ay
    const post = (b: Record<string, unknown>) => y.post('/api/hareketler').send({ idempotencyKey: key(), businessId: biz, accountId: bank, ...b });
    ok(await post({ type: 'CASH_SALE', amount: '10000', date: `${mm}-05` }));
    ok(await post({ type: 'EXPENSE_PAID', amount: '3000', date: `${mm}-06`, category: 'İşyeri kirası (ödenen)' }));
    const a = (await y.get(`/api/planlama/basabas?month=${mm}&businessId=${biz}`)).body;
    expect(a.total.status).toBe('provisional');
    expect(a.total.missing.join(' ')).toContain('maliyet');
    ok(await post({ type: 'COST_PAID', amount: '4000', date: `${mm}-07`, category: 'Satılan ürün maliyeti' }));
    const b = (await y.get(`/api/planlama/basabas?month=${mm}&businessId=${biz}`)).body;
    expect(b.total).toMatchObject({ netRevenue: '10000.00', variableCosts: '4000.00', fixedCosts: '3000.00', contribution: '6000.00', contributionRatioPct: '60.0', breakEvenRevenue: '5000.00', marginOfSafety: '5000.00' });
    expect(b.total).toMatchObject({ monthlyTarget: '5000.00', workingDays: 1, workingDaysBasis: 'sales_days', dailyTarget: '5000.00' }); // 5.000 / 1 gerçek satış günü
    expect(b.days).toBe(30);
    // Kalemi değişken yapınca sabit gider düşer
    expect((await y.put('/api/planlama/maliyet-davranisi').send({ items: [{ category: 'İşyeri kirası (ödenen)', behavior: 'VARIABLE' }] })).status).toBe(200);
    expect((await y.get(`/api/planlama/basabas?month=${mm}&businessId=${biz}`)).body.total.fixedCosts).toBe('0.00');
    expect((await f2.put('/api/planlama/maliyet-davranisi').send({ items: [{ category: 'İşyeri kirası (ödenen)', behavior: 'FIXED' }] })).status).toBe(403);
    expect((await f2.get(`/api/planlama/basabas?month=${mm}&businessId=${t.businesses.A}`)).status).toBe(403);
    expect((await owner.get(`/api/planlama/basabas?month=${mm}`)).status).toBe(403);
    expect((await y.get(`/api/planlama/basabas?month=2099-01`)).status).toBe(422);
  });

  it('karşılaştırma: önceki dönemde verisi olmayan birime yüzde verilmez, satış günü farkı not edilir', async () => {
    const t = await freshTenant('plan-kars');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const B = t.businesses.B;
    const post = (biz: string, date: string, amount: string) => y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: biz, accountId: bankOf(t, biz), date, amount });
    await post(A, '2026-08-03', '1000'); await post(A, '2026-08-04', '1000');
    await post(A, '2026-09-03', '3000');
    await post(B, '2026-09-10', '500');
    const r = (await y.get(`/api/planlama/karsilastirma?preset=custom&from=2026-09-01&to=2026-09-30`)).body;
    expect(r.range).toMatchObject({ from: '2026-09-01', to: '2026-09-30', previousFrom: '2026-08-02', previousTo: '2026-08-31' });
    const a = r.items.find((i: { id: string }) => i.id === A);
    expect(a.netRevenue).toMatchObject({ current: '3000.00', previous: '2000.00', percent: '50.0', currentPerDay: '3000.00', previousPerDay: '1000.00' });
    expect(a.netRevenue.notes.join(' ')).toContain('Satış günü farklı');
    const b = r.items.find((i: { id: string }) => i.id === B);
    expect(b.netRevenue.percent).toBeNull();
    expect(b.netRevenue.comparable).toBe(false);
    const br = (await y.get(`/api/planlama/karsilastirma?preset=last3&by=branch&businessId=${A}`)).body;
    expect(br.by).toBe('branch');
    expect((await y.get('/api/planlama/karsilastirma?preset=custom')).status).toBe(422);
  });

  it('senaryolar: kaydet, karşılaştır; defter değişmez; bordro izni olmadan maaş senaryosu yok; patron erişemez; başka müşteri göremez', async () => {
    const t = await freshTenant('plan-sen');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const count = async () => (await t.db.journal.count({ where: { tenantId: t.tenantId } })) + (await t.db.journalLine.count({ where: { tenantId: t.tenantId } }));
    const before = await count();
    const s1 = await y.post('/api/planlama/senaryolar').send({ name: 'Kira %20 artış', params: { rentIncreasePct: 20, base: { revenue: '100000', variableCosts: '40000', salaries: '20000', rent: '10000', otherFixed: '5000', openingCash: '50000' } } });
    expect(s1.status).toBe(201);
    const r = await y.post('/api/planlama/senaryolar/hesapla').send({ ids: [s1.body.id], drafts: [{ name: 'Satış −10%', params: { salesChangePct: -10, base: { revenue: '100000', variableCosts: '40000', salaries: '20000', rent: '10000', otherFixed: '5000', openingCash: '50000' } } }], months: 12 });
    expect(r.status).toBe(201);
    expect(r.body.results).toHaveLength(3);
    expect(r.body.results[0].baseline).toBe(true);
    const kira = r.body.results[1];
    expect(kira.months[0].result).toBe('23000.00'); // 100.000 − 40.000 − 20.000 − 12.000 − 5.000
    const satis = r.body.results[2];
    expect(satis.months[0].result).toBe('19000.00'); // 90.000 − 36.000 − 35.000
    expect(await count()).toBe(before);

    expect((await f2.post('/api/planlama/senaryolar').send({ name: 'Maaş', params: { salaryIncreasePct: 10 } })).status).toBe(403);
    expect((await owner.get('/api/planlama/senaryolar')).status).toBe(403);
    expect((await owner.get('/api/planlama/durum')).status).toBe(403);
    const t2 = await freshTenant('plan-sen-2');
    const y2 = await login(app, `yonetici@${t2.slug}.test`);
    expect((await y2.get('/api/planlama/senaryolar')).body.items).toHaveLength(0);
    expect((await y2.post('/api/planlama/senaryolar/hesapla').send({ ids: [s1.body.id] })).status).toBe(404);
    expect((await y.delete(`/api/planlama/senaryolar/${s1.body.id}`)).status).toBe(200);
    expect((await y.get('/api/planlama/senaryolar')).body.items).toHaveLength(0);
  });

  it('Patron Özeti planlama: yalnız toplamlar; isim, kalem, cari, maaş ayrıntısı yok; kapsam ve rol sınırı', async () => {
    const t = await freshTenant('plan-patron');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const biz = t.businesses.A;
    const bank = bankOf(t, biz);
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: biz, date: `${m}-01`, amount: '20000', accountId: bank }));
    ok(await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: biz, date: `${m}-01`, amount: '5000', accountId: bank }));
    const cp = (await y.post('/api/cariler').send({ name: 'Gizli Tedarikçi Sentetik', kind: 'SUPPLIER' })).body.id as string;
    ok(await y.post('/api/hareketler').send({ type: 'EXPENSE_ACCRUED', idempotencyKey: key(), businessId: biz, date: today, dueDate: core.addDays(today, 2), amount: '40000', category: 'Bakım ve onarım', counterpartyId: cp, memo: 'Gizli açıklama metni' }));
    const pid = (await y.post('/api/ortaklar').send({ businessId: biz, name: 'Gizli Ortak Adı' })).body.id;
    ok(await y.post(`/api/ortaklar/${pid}/hareket`).send({ type: 'PARTNER_WITHDRAWAL', amount: '100', accountId: bank, date: `${m}-01`, idempotencyKey: key() }));

    const r = await owner.get(`/api/ozet/plan?businessId=${biz}`);
    expect(r.status).toBe(200);
    expect(r.body.cashRisk.firstGapDate).not.toBeNull();
    expect(['high', 'medium']).toContain(r.body.cashRisk.level);
    expect(r.body.realized.inflow).toBeDefined();
    expect(r.body.calendar.types.some((x: { type: string }) => x.type === 'SALARY' || x.type === 'SGK')).toBe(false);
    const raw = JSON.stringify(r.body);
    for (const secret of ['Gizli Tedarikçi', 'Gizli açıklama', 'Gizli Ortak', 'Bakım ve onarım', 'Personel maaşı', 'label', 'memo', 'counterparty', 'employee']) expect(raw).not.toContain(secret);
    // Grup görünümü de çalışır; finans çalışanı patron planlama ucunu kullanamaz; başka müşteri kimliği reddedilir
    expect((await owner.get('/api/ozet/plan')).status).toBe(200);
    expect((await f1.get('/api/ozet/plan')).status).toBe(403);
    expect((await owner.get('/api/ozet/plan?businessId=00000000-0000-4000-8000-000000000000')).status).toBe(403);
    expect((await owner.get('/api/ozet/plan?detay=1')).status).toBe(400);
    // Patron ham planlama, ortak ve senaryo uçlarını açamaz
    for (const u of ['/api/planlama/takvim', '/api/planlama/karsilastirma', '/api/ortaklar', '/api/planlama/senaryo-tabani', '/api/butce/yil']) expect((await owner.get(u)).status).toBe(403);
  });
});
