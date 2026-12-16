/**
 * Bütçe — gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});
type T = Awaited<ReturnType<typeof freshTenant>>;
const bankOf = (t: T, businessId: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === 'BANK')!.id;
type Row = { kind: string; category: string; budget: string | null; actual: string; diff: string | null; ratio: string | null };

describe('Bütçe', () => {
  it('hedef girilir, gerçekleşenle karşılaştırılır, önceki aydan kopyalanır; finans çalışanı düzenleyemez, patron göremez', async () => {
    const t = await freshTenant('butce');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const biz = t.businesses.A;
    const m = '2027-03'; // sentetik veriden bağımsız boş ay
    expect((await y.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: biz, date: `${m}-05`, amount: '1200', accountId: bankOf(t, biz), category: 'Temizlik' })).status).toBe(201);
    expect((await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: biz, date: `${m}-06`, amount: '9000', accountId: bankOf(t, biz) })).status).toBe(201);

    const empty = (await y.get(`/api/butce?month=${m}&businessId=${biz}`)).body;
    expect(empty.hasBudget).toBe(false);
    expect(empty.totals.expenses.budget).toBeNull();
    expect(empty.editable).toBe(true);

    const s = await y.put('/api/butce').send({ businessId: biz, month: m, lines: [{ kind: 'REVENUE', amount: '10000' }, { kind: 'OPEX', category: 'Temizlik', amount: '1000' }] });
    expect(s.status).toBe(200);
    const v = (await y.get(`/api/butce?month=${m}&businessId=${biz}`)).body;
    const rev = (v.rows as Row[]).find((r) => r.kind === 'REVENUE')!;
    expect(rev).toMatchObject({ budget: '10000.00', actual: '9000.00', diff: '-1000.00', ratio: '90' });
    const tem = (v.rows as Row[]).find((r) => r.category === 'Temizlik')!;
    expect(tem).toMatchObject({ budget: '1000.00', actual: '1200.00', diff: '200.00', ratio: '120' });
    expect(v.totals.result).toMatchObject({ budget: '9000.00', actual: '7800.00' });

    // Kopyalama hedefte girilmiş satırı ezmez
    await y.put('/api/butce').send({ businessId: biz, month: '2027-04', lines: [{ kind: 'REVENUE', amount: '12000' }] });
    const c = (await y.post('/api/butce/kopyala').send({ businessId: biz, fromMonth: m, toMonth: '2027-04' })).body;
    expect(c).toEqual({ copied: 1, skipped: 1 });
    const v4 = (await y.get(`/api/butce?month=2027-04&businessId=${biz}`)).body;
    expect((v4.rows as Row[]).find((r) => r.kind === 'REVENUE')!.budget).toBe('12000.00');

    // Satır silme (null)
    await y.put('/api/butce').send({ businessId: biz, month: m, lines: [{ kind: 'OPEX', category: 'Temizlik', amount: null }] });
    expect(((await y.get(`/api/butce?month=${m}&businessId=${biz}`)).body.rows as Row[]).find((r) => r.category === 'Temizlik')!.budget).toBeNull();

    expect((await f2.put('/api/butce').send({ businessId: t.businesses.B, month: m, lines: [] })).status).toBe(403);
    expect((await f2.get(`/api/butce?month=${m}&businessId=${biz}`)).status).toBe(403);
    expect((await f2.get(`/api/butce?month=${m}&businessId=${t.businesses.B}`)).body.editable).toBe(false);
    expect((await owner.get(`/api/butce?month=${m}`)).status).toBe(403);
  });

  it('şube ve yıllık bütçe: eşit dağıtım, şube ayrımı, kalan/aşım, yıl görünümü; kapsam dışı şube reddedilir', async () => {
    const t = await freshTenant('butce-yil');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const biz = t.businesses.A;
    const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: biz, validTo: null } }))!.branchId;
    const other = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: t.businesses.B, validTo: null } }))!.branchId;

    // 12.000,05 yıllık → 11 ay 1.000,00, Aralık 1.000,05
    const a = await y.put('/api/butce/yillik').send({ businessId: biz, branchId: br, year: 2028, mode: 'EQUAL', lines: [{ kind: 'OPEX', category: 'Temizlik', amount: '12000.05' }, { kind: 'REVENUE', amount: '120000' }] });
    expect(a.status).toBe(200);
    expect(a.body.written).toBe(24);
    const jan = (await y.get(`/api/butce?month=2028-01&businessId=${biz}&branchId=${br}`)).body;
    expect((jan.rows as Row[]).find((r) => r.category === 'Temizlik')!.budget).toBe('1000.00');
    const dec = (await y.get(`/api/butce?month=2028-12&businessId=${biz}&branchId=${br}`)).body;
    expect((dec.rows as Row[]).find((r) => r.category === 'Temizlik')!.budget).toBe('1000.05');

    // Şubeye yazılmış gider şube bütçesine, şubesiz gider yalnız işletme görünümüne düşer
    expect((await y.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: biz, branchId: br, date: '2028-01-10', amount: '1300', accountId: bankOf(t, biz), category: 'Temizlik' })).status).toBe(201);
    expect((await y.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: biz, date: '2028-01-11', amount: '500', accountId: bankOf(t, biz), category: 'Temizlik' })).status).toBe(201);
    const j2 = (await y.get(`/api/butce?month=2028-01&businessId=${biz}&branchId=${br}`)).body;
    const tem = (j2.rows as (Row & { remaining: string | null; overrun: string | null; expectedMonthEnd: string | null })[]).find((r) => r.category === 'Temizlik')!;
    expect(tem).toMatchObject({ budget: '1000.00', actual: '1300.00', overrun: '300.00', remaining: '0.00', expectedMonthEnd: null }) // gelecek ay: tahmin yok;
    const whole = (await y.get(`/api/butce?month=2028-01&businessId=${biz}`)).body;
    expect((whole.rows as Row[]).find((r) => r.category === 'Temizlik')!.actual).toBe('1800.00');

    // Yıl görünümü: 12 ay, bütçe toplamları; gelecek yıl için yıl sonu = bütçe
    const yr = (await y.get(`/api/butce/yil?year=2028&businessId=${biz}&branchId=${br}`)).body;
    expect(yr.months).toHaveLength(12);
    expect(yr.totals.expenses.budget).toBe('12000.05');
    expect(yr.totals.revenue.budget).toBe('120000.00');

    // Başka işletmenin şubesi bu işletmeyle kullanılamaz; finans çalışanı yazamaz
    expect((await y.get(`/api/butce?month=2028-01&businessId=${biz}&branchId=${other}`)).status).toBe(422);
    expect((await f2.put('/api/butce/yillik').send({ businessId: biz, year: 2028, lines: [{ kind: 'REVENUE', amount: '1' }] })).status).toBe(403);
  });
});
