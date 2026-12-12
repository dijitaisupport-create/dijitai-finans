/**
 * Düzeltme geçmişi — gerçek PostgreSQL + HTTP API, sentetik veri.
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
type Item = { id: string; by: string; reason: string | null; lateMonth: boolean; payrollHidden: boolean; original: { id: string; amount: string | null; memo: string | null; type: string } };

describe('Düzeltme geçmişi', () => {
  it('ters kayıt gerekçe, kişi ve ilk kayıtla listelenir; geç düzeltme işaretlenir; kişi ve işletme filtresi çalışır; kapsam dışı görünmez; patron erişemez', async () => {
    const t = await freshTenant('duzeltme');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const [A, B] = [t.businesses.A, t.businesses.B];
    const post = (agent: typeof admin, b: object) => agent.post('/api/hareketler').send({ idempotencyKey: key(), ...b });
    const jA = (await post(admin, { type: 'EXPENSE_PAID', businessId: A, date: '2025-06-03', amount: '1250', accountId: bankOf(t, A), category: 'Temizlik', memo: 'Yanlış tutar' })).body.id;
    const jB = (await post(admin, { type: 'EXPENSE_PAID', businessId: B, date: '2025-06-04', amount: '800', accountId: bankOf(t, B), category: 'Temizlik' })).body.id;
    expect((await admin.post(`/api/hareketler/${jA}/ters-kayit`).send({ reason: 'Tutar 1.520 olmalıydı' })).status).toBe(201);
    expect((await f1.post(`/api/hareketler/${jB}/ters-kayit`).send({ reason: 'Mükerrer giriş' })).status).toBe(201);

    const all = (await admin.get('/api/duzeltmeler')).body;
    const a = (all.items as Item[]).find((i) => i.original.id === jA)!;
    expect(a).toMatchObject({ reason: 'Tutar 1.520 olmalıydı', lateMonth: true, payrollHidden: false });
    expect(a.original).toMatchObject({ amount: '1250.00', memo: 'Yanlış tutar', type: 'EXPENSE' });
    expect((all.items as Item[]).some((i) => i.original.id === jB)).toBe(true);
    expect(all.summary.count).toBeGreaterThanOrEqual(2);

    const f1User = (all.byUser as { userId: string; name: string }[]).find((u) => (all.items as Item[]).find((i) => i.original.id === jB)!.by === u.name)!;
    const byF1 = (await admin.get(`/api/duzeltmeler?userId=${f1User.userId}`)).body.items as Item[];
    expect(byF1.map((i) => i.original.id)).toEqual([jB]);
    const onlyA = (await admin.get(`/api/duzeltmeler?businessId=${A}`)).body.items as Item[];
    expect(onlyA.map((i) => i.original.id)).toContain(jA);
    expect(onlyA.map((i) => i.original.id)).not.toContain(jB);

    // finans2 (B ve D) A'nın düzeltmesini görmez, A filtresi 403
    const f2v = (await f2.get('/api/duzeltmeler')).body.items as Item[];
    expect(f2v.some((i) => i.original.id === jA)).toBe(false);
    expect(f2v.some((i) => i.original.id === jB)).toBe(true);
    expect((await f2.get(`/api/duzeltmeler?businessId=${A}`)).status).toBe(403);
    const o = await owner.get('/api/duzeltmeler');
    expect(o.status).toBe(403);
    expect(JSON.stringify(o.body)).not.toContain('Mükerrer');
  });
});
