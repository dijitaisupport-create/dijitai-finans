/**
 * Gün sonu mutabakatı — gerçek PostgreSQL + HTTP API, sentetik veri.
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
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const act = (t: T, code: string) => t.activities.find((a) => a.code === code)!.id;
type Acc = { id: string; kind: string; status: string; opening: string; inflow: string; outflow: string; closing: string; expected?: string; count?: { counted: string; difference: string } | null; missingDays?: string[]; oldestPending?: string | null; statementThrough?: string | null };
type G = { businessId: string; branchId: string | null; closed: boolean; accounts: Acc[] };
const acc = (body: { groups: G[] }, id: string) => body.groups.flatMap((g) => g.accounts).find((a) => a.id === id)!;

describe('Gün sonu mutabakatı', () => {
  it('kasa beklenen/sayılan/fark, eksik sayım günleri, POS gecikmesi ve kapanış durumu tek görünümde', async () => {
    const t = await freshTenant('gunsonu');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.B;
    const br = branchId(t, 'OP-01');
    const kasa = accountId(t, 'OP-01 Kasa');
    const post = (b: object) => admin.post('/api/hareketler').send({ idempotencyKey: key(), ...b });
    expect((await post({ type: 'OPENING', businessId: biz, branchId: br, date: '2025-03-09', amount: '500', accountId: kasa })).status).toBe(201);
    expect((await post({ type: 'CASH_SALE', businessId: biz, branchId: br, activityId: act(t, 'PARKING'), date: '2025-03-10', amount: '6000', accountId: kasa })).status).toBe(201);
    expect((await post({ type: 'EXPENSE_PAID', businessId: biz, branchId: br, date: '2025-03-10', amount: '1000', accountId: kasa, category: 'Temizlik' })).status).toBe(201);

    const d1 = (await admin.get(`/api/gun-sonu?date=2025-03-10&businessId=${biz}`)).body;
    const k1 = acc(d1, kasa);
    expect(k1).toMatchObject({ status: 'MISSING', opening: '500.00', inflow: '6000.00', outflow: '1000.00', expected: '5500.00', count: null });
    // 9 Mart açılışı da sayılmamış bir hareket günüdür
    expect(k1.missingDays).toEqual(['2025-03-09', '2025-03-10']);
    expect(d1.groups.find((g: G) => g.branchId === br).closed).toBe(false);

    expect((await admin.post('/api/mutabakat/kasa-sayim').send({ accountId: kasa, date: '2025-03-10', counted: '5400' })).status).toBe(201);
    const d2 = (await admin.get(`/api/gun-sonu?date=2025-03-10&businessId=${biz}`)).body;
    const k2 = acc(d2, kasa);
    expect(k2.status).toBe('COUNTED');
    expect(k2.count).toMatchObject({ counted: '5400.00', difference: '-100.00' });
    expect(k2.missingDays).toEqual(['2025-03-09']);
    expect(d2.summary.countDifference).toBe('-100.00');

    // POS: 10 Mart kart satışı, 11 Mart 4.000 brüt geçiş; kalan 6.000 14 Mart'ta gecikmiş
    const cafe = t.businesses.A;
    const pos = accountId(t, 'KF-01 Bekleyen POS');
    expect((await post({ type: 'CARD_SALE', businessId: cafe, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date: '2025-03-10', amount: '10000', accountId: pos })).status).toBe(201);
    expect((await admin.post('/api/pos/gecis').send({ posAccountId: pos, bankAccountId: accountId(t, 'Merkez Kafe Banka (TL)'), gross: '4000', net: '3900', date: '2025-03-11', idempotencyKey: key() })).status).toBe(201);
    const p11 = acc((await admin.get(`/api/gun-sonu?date=2025-03-11&businessId=${cafe}`)).body, pos);
    expect(p11).toMatchObject({ status: 'WAITING', opening: '10000.00', outflow: '4000.00', closing: '6000.00', oldestPending: '2025-03-10' });
    const d14 = (await admin.get(`/api/gun-sonu?date=2025-03-14&businessId=${cafe}`)).body;
    expect(acc(d14, pos).status).toBe('LATE');
    expect(d14.summary.posLate).toBeGreaterThanOrEqual(1);
    const bank = acc(d14, accountId(t, 'Merkez Kafe Banka (TL)'));
    expect(bank.kind).toBe('BANK');
    expect(['COVERED', 'STATEMENT_MISSING', 'NO_SOURCE']).toContain(bank.status);
  });

  it('gelecek gün reddedilir; kapsam dışı işletme 403; finans2 yalnız kendi işletmelerini görür; patron erişemez', async () => {
    const t = await freshTenant('gunsonu2');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    expect((await admin.get('/api/gun-sonu?date=2099-01-01')).status).toBe(422);
    expect((await f2.get(`/api/gun-sonu?businessId=${t.businesses.A}`)).status).toBe(403);
    const mine = (await f2.get('/api/gun-sonu')).body;
    const seen = new Set(mine.groups.map((g: G) => g.businessId));
    expect([...seen].every((b) => b === t.businesses.B || b === t.businesses.D)).toBe(true);
    const o = await owner.get('/api/gun-sonu');
    expect(o.status).toBe(403);
    expect(JSON.stringify(o.body)).not.toContain('Kasa');
  });
});
