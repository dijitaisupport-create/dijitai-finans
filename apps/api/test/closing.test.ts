/**
 * Ay kapanışı kontrol listesi — gerçek PostgreSQL + HTTP API, sentetik veri.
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
type Biz = { businessId: string; locked: unknown; openTotal: number; checks: { key: string; count: number }[] };
const check = (b: Biz, k: string) => b.checks.find((c) => c.key === k)?.count;

describe('Ay kapanışı', () => {
  it('belgesiz gider kapanış listesinde sayılır, belge eklenince düşer; kilitlenen ay kilitli görünür; kapsam dışı işletme yok; patron erişemez', async () => {
    const t = await freshTenant('kapanis');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const month = '2026-08';
    const before = (await admin.get(`/api/donemler/kapanis?month=${month}`)).body;
    expect(before.ended).toBe(true);
    expect(before.canLock).toBe(true);
    const bA0 = before.businesses.find((b: Biz) => b.businessId === t.businesses.A) as Biz;
    const docs0 = check(bA0, 'DOCUMENTS')!;

    const j = await admin.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: `${month}-12`, amount: '480', accountId: bankOf(t, t.businesses.A), category: 'Temizlik' });
    expect(j.status).toBe(201);
    const mid = (await admin.get(`/api/donemler/kapanis?month=${month}`)).body.businesses.find((b: Biz) => b.businessId === t.businesses.A) as Biz;
    expect(check(mid, 'DOCUMENTS')).toBe(docs0 + 1);

    const pdf = Buffer.from('%PDF-1.4\n% sentetik kapanis\n%%EOF\n');
    expect((await admin.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', pdf, 'dekont.pdf')).status).toBe(201);
    const after = (await admin.get(`/api/donemler/kapanis?month=${month}`)).body.businesses.find((b: Biz) => b.businessId === t.businesses.A) as Biz;
    expect(check(after, 'DOCUMENTS')).toBe(docs0);

    expect((await admin.post('/api/donemler/kilitle').send({ businessId: t.businesses.A, month })).status).toBe(201);
    const locked = (await admin.get(`/api/donemler/kapanis?month=${month}`)).body.businesses.find((b: Biz) => b.businessId === t.businesses.A) as Biz;
    expect(locked.locked).toBeTruthy();

    // Finans çalışanı 2 yalnız B ve D işletmelerini görür, kilitleyemez
    const f = (await f2.get(`/api/donemler/kapanis?month=${month}`)).body;
    expect(f.canLock).toBe(false);
    expect(f.businesses.map((b: Biz) => b.businessId).sort()).toEqual([t.businesses.B, t.businesses.D].sort());

    const o = await owner.get(`/api/donemler/kapanis?month=${month}`);
    expect(o.status).toBe(403);
    expect(JSON.stringify(o.body)).not.toMatch(/checks|businessId/);
  });
});
