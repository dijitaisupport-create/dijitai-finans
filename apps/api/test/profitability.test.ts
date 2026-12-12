/**
 * Şube kârlılığı ve ortak gider dağıtımı — gerçek PostgreSQL + HTTP API, sentetik veri.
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
const bankOf = (t: T, businessId: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === 'BANK')!.id;
type Br = { branchId: string; directResult: string; allocated: string | null; resultAfter: string | null };

describe('Şube kârlılığı', () => {
  it('merkez gideri kurala göre şubelere dağıtılır; dağıtım öncesi ve sonrası toplam eşittir; kural yoksa dağıtılmaz', async () => {
    const t = await freshTenant('karlilik');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const biz = t.businesses.A;
    const m = '2027-05';
    expect((await y.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: biz, date: `${m}-03`, amount: '1000.01', accountId: bankOf(t, biz), category: 'Muhasebe ve danışmanlık', allocation: 'CENTER' })).status).toBe(201);

    const none = (await y.get(`/api/sube-karliligi?businessId=${biz}&month=${m}`)).body;
    expect(none.canAllocate).toBe(false);
    expect(none.reason).toMatch(/kural/);
    expect(none.totals.after).toBeNull();
    expect(none.center.pool).toBe('1000.01');

    expect((await f2.put(`/api/dagitim-kurali/${t.businesses.B}`).send({ validFromMonth: m, basis: 'EQUAL' })).status).toBe(403);
    expect((await y.put(`/api/dagitim-kurali/${biz}`).send({ validFromMonth: m, basis: 'FIXED', weights: { [none.branches[0].branchId]: 50 } })).status).toBe(400);
    expect((await y.put(`/api/dagitim-kurali/${biz}`).send({ validFromMonth: '2027-01', basis: 'EQUAL' })).status).toBe(200);

    const r = (await y.get(`/api/sube-karliligi?businessId=${biz}&month=${m}`)).body;
    expect(r.canAllocate).toBe(true);
    expect(r.rule.basis).toBe('EQUAL');
    const alloc = (r.branches as Br[]).reduce((s, b) => s.plus(b.allocated!), core.money(0));
    expect(alloc.toFixed(2)).toBe('1000.01');
    expect(r.totals.after).toBe(r.totals.before);

    // Kapsam: finans2 A işletmesini göremez; patron erişemez
    expect((await f2.get(`/api/sube-karliligi?businessId=${biz}&month=${m}`)).status).toBe(403);
    expect((await owner.get(`/api/sube-karliligi?businessId=${biz}&month=${m}`)).status).toBe(403);
  });
});
