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
});
