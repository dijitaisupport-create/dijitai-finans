/**
 * Paket 03-1 Finansal doğruluk: mükerrer fatura gideri, ödemede tekrar gider olmaması, transferin sonuç etkisi,
 * maaşın mükerrer ödenmemesi; kısmi ödeme, ters kayıt ve eşzamanlı istek senaryoları.
 * Gerçek PostgreSQL + HTTP API; tüm veriler sentetiktir.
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
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind && !a.informal)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
/** Müşterinin defterinde tür bazında toplam (ters kayıtlar dahil, net) */
async function sumKind(t: T, kind: string) {
  const r = await t.db.journalLine.aggregate({ where: { tenantId: t.tenantId, kind: kind as never }, _sum: { amount: true } });
  return (r._sum.amount ?? 0).toString();
}
const D = '2026-12-10';

describe('Mükerrer fatura gideri', () => {
  it('aynı cari + aynı fatura no ikinci kez gider olmaz; farklı cari olur; ters kayıttan sonra yeniden girilir', async () => {
    const t = await freshTenant('mukerrer');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const s1 = (await a.post('/api/cariler').send({ name: 'Toptancı Bir (sentetik)', kind: 'SUPPLIER' })).body.id;
    const s2 = (await a.post('/api/cariler').send({ name: 'Toptancı İki (sentetik)', kind: 'SUPPLIER' })).body.id;
    const base = { businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), type: 'COST_ACCRUED', date: D, amount: '1000', category: 'Kafe malzeme maliyeti' };
    const first = await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), counterpartyId: s1, documentNo: 'ABC-1' });
    expect(first.status).toBe(201);
    const dup = await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), counterpartyId: s1, documentNo: ' abc-1 ' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_DOCUMENT');
    // Peşin ödeme ile aynı fatura da ikinci gider olmaz
    const paidDup = await a.post('/api/hareketler').send({ ...base, type: 'COST_PAID', accountId: acc(t, t.businesses.A, 'BANK'), idempotencyKey: key(), counterpartyId: s1, documentNo: 'ABC-1' });
    expect(paidDup.body.code).toBe('DUPLICATE_DOCUMENT');
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), counterpartyId: s2, documentNo: 'ABC-1' })).status).toBe(201);
    // Başka işletmede aynı numara ayrı belgedir
    expect((await a.post('/api/hareketler').send({ ...base, businessId: t.businesses.B, branchId: undefined, idempotencyKey: key(), counterpartyId: s1, documentNo: 'ABC-1' })).status).toBe(201);
    expect(await sumKind(t, 'COGS')).toBe('3000');
    // Ters kayıt → aynı numara düzeltilmiş tutarla yeniden girilebilir
    expect((await a.post(`/api/hareketler/${first.body.id}/ters-kayit`).send({ reason: 'Tutar yanlış girildi' })).status).toBe(201);
    expect((await a.post('/api/hareketler').send({ ...base, amount: '1100', idempotencyKey: key(), counterpartyId: s1, documentNo: 'ABC-1' })).status).toBe(201);
    expect(await sumKind(t, 'COGS')).toBe('3100');
  });

  it('eşzamanlı iki giriş: aynı fatura yalnız bir kez kaydedilir; aynı istek anahtarı tek kayıt üretir', async () => {
    const t = await freshTenant('eszaman');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const s1 = (await a.post('/api/cariler').send({ name: 'Eşzamanlı Toptancı (sentetik)', kind: 'SUPPLIER' })).body.id;
    const base = { businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), type: 'COST_ACCRUED', date: D, amount: '500', category: 'Kafe malzeme maliyeti', counterpartyId: s1 };
    const rs = await Promise.all([1, 2, 3].map(() => a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), documentNo: 'EZ-9' })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
    const k = key();
    const same = await Promise.all([1, 2].map(() => a.post('/api/hareketler').send({ ...base, idempotencyKey: k, documentNo: 'EZ-10' })));
    expect(same.some((r) => r.status === 201)).toBe(true);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, documentNo: 'EZ-10' } })).toBe(1);
    expect(await sumKind(t, 'COGS')).toBe('1000');
  });

  it('e-Fatura ile kaydedilmiş fatura numarası elle ikinci kez girilemez', async () => {
    const t = await freshTenant('efmuk');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const s1 = (await a.post('/api/cariler').send({ name: 'Fatura Toptancı (sentetik)', kind: 'SUPPLIER' })).body.id;
    // e-Fatura onayı kaydı documentNo = fatura numarası ile yazar; aynı yolu ledger düzeyinde sınarız
    const base = { businessId: t.businesses.A, type: 'EXPENSE_ACCRUED', date: D, amount: '750', category: 'Elektrik', counterpartyId: s1 };
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), documentNo: 'E2E2026000000001' })).status).toBe(201);
    expect((await a.post('/api/hareketler').send({ ...base, type: 'EXPENSE_PAID', accountId: acc(t, t.businesses.A, 'BANK'), idempotencyKey: key(), documentNo: 'e2e2026000000001' })).body.code).toBe('DUPLICATE_DOCUMENT');
  });
});

describe('Ödeme, transfer ve maaş', () => {
  it('kısmi ödemeler gider üretmez, borcu kapatır; ödemenin ters kaydı borcu geri açar', async () => {
    const t = await freshTenant('kismi');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const s1 = (await a.post('/api/cariler').send({ name: 'Kısmi Toptancı (sentetik)', kind: 'SUPPLIER' })).body.id;
    const A = t.businesses.A;
    expect((await a.post('/api/hareketler').send({ businessId: A, branchId: branchId(t, 'KF-01'), type: 'COST_ACCRUED', date: D, amount: '4800', category: 'Kafe malzeme maliyeti', counterpartyId: s1, idempotencyKey: key(), documentNo: 'K-1' })).status).toBe(201);
    const pay = (amount: string) => a.post('/api/hareketler').send({ businessId: A, type: 'PAYABLE_PAYMENT', date: D, amount, accountId: acc(t, A, 'BANK'), counterpartyId: s1, idempotencyKey: key() });
    const p1 = await pay('3000');
    expect(p1.status).toBe(201);
    expect((await pay('1800')).status).toBe(201);
    expect(await sumKind(t, 'COGS')).toBe('4800');
    expect(await sumKind(t, 'OPEX')).toBe('0');
    expect(await sumKind(t, 'PAYABLE')).toBe('0');
    expect((await a.post(`/api/hareketler/${p1.body.id}/ters-kayit`).send({ reason: 'Ödeme yanlış hesaptan' })).status).toBe(201);
    expect(await sumKind(t, 'PAYABLE')).toBe('-3000');
    expect(await sumKind(t, 'COGS')).toBe('4800');
  });

  it('transfer gelir ve gider oluşturmaz', async () => {
    const t = await freshTenant('trdog');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    await a.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: A, date: '2026-12-01', amount: '9000', accountId: acc(t, A, 'BANK') });
    const tr = await a.post('/api/transferler').send({ fromAccountId: acc(t, A, 'BANK'), toAccountId: acc(t, A, 'CASH'), amount: '2500', date: D, idempotencyKey: key() });
    expect(tr.status).toBe(201);
    for (const k of ['REVENUE', 'OPEX', 'COGS', 'CONTRA_REVENUE']) expect(await sumKind(t, k)).toBe('0');
  });

  it('aynı ay maaşı eşzamanlı iki istekle bile bir kez ödenir; gider bir kez oluşur', async () => {
    const t = await freshTenant('maasdog');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const emp = (await y.post('/api/personel').send({ businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), fullName: 'Eşzamanlı Personel (sentetik)', title: 'Garson', monthlySalary: '30000', startDate: '2026-09-01' })).body.id;
    const before = await sumKind(t, 'OPEX');
    const rs = await Promise.all([1, 2].map(() => y.post(`/api/personel/${emp}/maas`).send({ period: '2026-11', date: '2026-12-01', accountId: acc(t, t.businesses.A, 'BANK'), idempotencyKey: key() })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(1);
    expect(Number(await sumKind(t, 'OPEX')) - Number(before)).toBe(30000);
  });
});
