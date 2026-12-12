/**
 * Kira takibi — gerçek PostgreSQL + HTTP API. Tüm veriler sentetiktir.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
type Agent = Awaited<ReturnType<typeof login>>;
const rental = (t: T) => t.activities.find((a) => a.code === 'RENTAL')!.id;
const bankOf = (t: T, businessId: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === 'BANK')!.id;

async function newLease(y: Agent, t: T, extra: Record<string, unknown> = {}) {
  const r = await y.post('/api/kira-sozlesmeleri').send({ businessId: t.businesses.A, propertyName: 'Test dükkân (sentetik)', lesseeName: 'Test Kiracı Ltd. (sentetik)', activityId: rental(t), monthlyRent: '30000', dueDay: 5, startDate: '2026-10-01', ...extra });
  expect(r.status).toBe(201);
  return r.body as { id: string; counterpartyId: string };
}
const row = async (a: Agent, m: string, leaseId: string) => (await a.get(`/api/kiralar?month=${m}`)).body.received.find((r: { leaseId: string }) => r.leaseId === leaseId);

describe('Kira takibi', () => {
  it('kira 30.000, tahsilat 18.000: dönem geliri 30.000, nakit 18.000, alacak 12.000; aynı ay ikinci kez tahakkuk olmaz', async () => {
    const t = await freshTenant('kira');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const a = await login(app, `finans1@${t.slug}.test`);
    const lease = await newLease(y, t);
    expect(lease.counterpartyId).toBeTruthy(); // kiracı müşteri carisi kendiliğinden açılır

    const before = await row(a, '2026-11', lease.id);
    expect(before.status).toMatch(/NOT_ACCRUED/);
    const acc = await a.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() });
    expect(acc.status).toBe(201);
    const j = (await a.get(`/api/hareketler/${acc.body.id}`)).body;
    expect(j.date).toBe('2026-11-05');
    expect(j.lines.find((l: { kind: string }) => l.kind === 'REVENUE').amount).toBe('-30000.00');
    expect((await a.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() })).body.code).toBe('ALREADY_ACCRUED');
    // Elle hareket girişi de aynı ayı ikinci kez tahakkuk ettiremez
    const manual = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'RENT_ACCRUAL', businessId: t.businesses.A, leaseId: lease.id, date: '2026-11-20', amount: '30000' });
    expect(manual.status).toBe(409);
    expect(manual.body.code).toBe('ALREADY_ACCRUED');
    // Toplu tahakkuk: mevcut atlanır
    const bulk = await a.post('/api/kiralar/toplu-tahakkuk').send({ period: '2026-11', businessId: t.businesses.A, idempotencyKey: key() });
    expect(bulk.body.skipped).toBeGreaterThanOrEqual(1);
    const again = await a.post('/api/kiralar/toplu-tahakkuk').send({ period: '2026-11', businessId: t.businesses.A, idempotencyKey: key() });
    expect(again.body.created).toBe(0);

    const col = await a.post(`/api/kiralar/${lease.id}/tahsilat`).send({ date: '2026-11-10', amount: '18000', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() });
    expect(col.status).toBe(201);
    const r = await row(a, '2026-11', lease.id);
    expect(r).toMatchObject({ collectedThisMonth: '18000.00', outstanding: '12000.00', accrual: { amount: '30000.00', remaining: '12000.00' } });
    expect(r.status).toMatch(/^PARTIAL/);
    // Cari bakiyesi de 12.000 alacak
    const cp = ((await a.get('/api/cariler')).body.items as { id: string; receivable: string }[]).find((c) => c.id === lease.counterpartyId)!;
    expect(Number(cp.receivable)).toBe(12000);
    // Kalan ödeme kapanır
    await a.post(`/api/kiralar/${lease.id}/tahsilat`).send({ date: '2026-11-25', amount: '12000', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() });
    expect((await row(a, '2026-11', lease.id)).status).toBe('PAID');
  });

  it('ters kayıttan sonra ay yeniden tahakkuk edilir; sözleşme dışındaki ay ve pasif sözleşme reddedilir; kira değişikliği geçmişi değiştirmez', async () => {
    const t = await freshTenant('kirater');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const lease = await newLease(y, t, { endDate: '2026-12-31' });
    const acc = await y.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-10', amount: '25000', idempotencyKey: key() });
    expect((await y.post(`/api/hareketler/${acc.body.id}/ters-kayit`).send({ reason: 'Tutar yanlış girildi' })).status).toBe(201);
    expect((await row(y, '2026-10', lease.id)).accrual).toBeNull();
    expect((await y.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-10', idempotencyKey: key() })).status).toBe(201);
    expect((await row(y, '2026-10', lease.id)).outstanding).toBe('30000.00');
    expect((await y.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2027-01', idempotencyKey: key() })).body.code).toBe('OUT_OF_TERM');
    expect((await y.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-09', idempotencyKey: key() })).body.code).toBe('OUT_OF_TERM');

    expect((await y.put(`/api/kira-sozlesmeleri/${lease.id}`).send({ monthlyRent: '33000' })).status).toBe(200);
    const list = (await y.get('/api/kira-sozlesmeleri')).body as { id: string; monthlyRent: string; accrued: string }[];
    expect(list.find((l) => l.id === lease.id)).toMatchObject({ monthlyRent: '33000.00', accrued: '30000.00' });
    await y.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() });
    expect((await row(y, '2026-11', lease.id)).accrual.amount).toBe('33000.00');

    expect((await y.put(`/api/kira-sozlesmeleri/${lease.id}`).send({ active: false })).status).toBe(200);
    expect((await y.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-12', idempotencyKey: key() })).body.code).toBe('LEASE_INACTIVE');
    expect((await y.put(`/api/kira-sozlesmeleri/${lease.id}`).send({ endDate: '2026-01-01' })).body.code).toBe('DATES');
    // Tedarikçi cari kiracı olamaz
    const supp = (await y.post('/api/cariler').send({ name: 'Bir Tedarikçi (sentetik)', kind: 'SUPPLIER' })).body.id;
    expect((await y.put(`/api/kira-sozlesmeleri/${lease.id}`).send({ counterpartyId: supp })).body.code).toBe('COUNTERPARTY_KIND');
  });

  it('yetki: sözleşmeyi yalnız merkez yöneticisi tanımlar; patron, kapsam dışı ve başka müşteri erişemez; başka işletmenin hesabına tahsilat girilmez', async () => {
    const t = await freshTenant('kirayetki');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const a = await login(app, `finans1@${t.slug}.test`);
    expect((await a.post('/api/kira-sozlesmeleri').send({ businessId: t.businesses.A, propertyName: 'X dükkân', lesseeName: 'X kiracı', activityId: rental(t), monthlyRent: '100', startDate: '2026-10-01' })).status).toBe(403);
    const lease = await newLease(y, t);
    expect((await a.put(`/api/kira-sozlesmeleri/${lease.id}`).send({ monthlyRent: '1' })).status).toBe(403);
    const p = await login(app, `patron@${t.slug}.test`);
    for (const r of [await p.get('/api/kiralar'), await p.get('/api/kira-sozlesmeleri'), await p.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() })]) {
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain('Test Kiracı');
    }
    const f2 = await login(app, `finans2@${t.slug}.test`); // yalnız B ve D
    expect((await f2.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() })).status).toBe(404);
    expect(((await f2.get('/api/kiralar?month=2026-11')).body.received as { leaseId: string }[]).some((r) => r.leaseId === lease.id)).toBe(false);
    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    expect((await other.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() })).status).toBe(404);
    await a.post(`/api/kiralar/${lease.id}/tahakkuk`).send({ period: '2026-11', idempotencyKey: key() });
    // Geciken kira kontrol listesine düşer; kapsam dışı kullanıcı görmez
    const q = (await a.get('/api/mutabakat/kuyruk')).body.checks as { kind: string; title: string; amount: string }[];
    expect(q.find((c) => c.kind === 'RENT_OVERDUE' && c.title.startsWith('Test Kiracı'))?.amount).toBe('30000.00');
    expect(((await f2.get('/api/mutabakat/kuyruk')).body.checks as { title: string }[]).some((c) => c.title.startsWith('Test Kiracı'))).toBe(false);
    expect((await a.post(`/api/kiralar/${lease.id}/tahsilat`).send({ date: '2026-11-10', amount: '100', accountId: bankOf(t, t.businesses.B), idempotencyKey: key() })).body.code).toBe('ACCOUNT_BUSINESS');
  });
});
