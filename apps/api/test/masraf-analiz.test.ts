/**
 * Paket 03-3 Masraf kartları: alt kalem, varsayılan hesap, sözleşme bilgisi, kart analizi
 * (bu ay, geçen ay, son 3 ay ortalaması, 12 ay; tahakkuk / ödenen / kalan), işletme-şube kırılımı.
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
type Agent = Awaited<ReturnType<typeof login>>;
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind && !a.informal)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const cat = async (a: Agent, name: string) => (await a.get('/api/gider-kalemleri')).body.items.find((c: { name: string }) => c.name === name);

describe('Masraf kartı ayrıntıları ve analiz', () => {
  it('alt kalem üstün başlığını alır; iç içe alt kalem reddedilir', async () => {
    const t = await freshTenant('altkalem');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const el = await cat(a, 'Elektrik');
    const sub = await a.post('/api/gider-kalemleri').send({ name: 'Elektrik – ortak alan', parentId: el.id });
    expect(sub.status).toBe(201);
    expect(sub.body).toMatchObject({ kind: el.kind, cashGroup: el.cashGroup });
    expect((await a.post('/api/gider-kalemleri').send({ name: 'Elektrik – ortak alan – kat 2', parentId: sub.body.id })).body.code).toBe('NESTED_CATEGORY');
    const listed = await cat(a, 'Elektrik – ortak alan');
    expect(listed).toMatchObject({ parentId: el.id, parent: 'Elektrik' });
  });

  it('varsayılan hesapla hesap seçmeden ödenir; başka işletmenin hesabı reddedilir; analiz ay, ortalama, kalan doğru', async () => {
    const t = await freshTenant('masrafanaliz');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const supp = (await a.post('/api/cariler').send({ name: 'Elektrik Dağıtım (sentetik)', kind: 'SUPPLIER' })).body.id;
    const base = { name: 'Kafe elektrik', businessId: A, branchId: branchId(t, 'KF-01'), categoryId: (await cat(a, 'Elektrik')).id, counterpartyId: supp, dueDay: 20, amountMode: 'ESTIMATED', startMonth: '2026-08' };
    expect((await a.post('/api/masraf-kartlari').send({ ...base, defaultAccountId: acc(t, t.businesses.B, 'BANK') })).body.code).toBe('ACCOUNT_BUSINESS');
    const card = await a.post('/api/masraf-kartlari').send({ ...base, cardKind: 'SUBSCRIPTION', contractNo: 'ABN-123', contractEnd: '2027-12-31', responsible: 'Merkez finans', invoiceDay: 12, defaultAccountId: acc(t, A, 'BANK') });
    expect(card.status).toBe(201);
    const id = card.body.id;
    const rec = (period: string, date: string, amount: string, mode: 'PAID' | 'ACCRUED') => a.post(`/api/masraf-kartlari/${id}/kaydet`).send({ period, date, amount, mode, idempotencyKey: key() });
    expect((await rec('2026-09', '2026-09-20', '900', 'PAID')).status).toBe(201);
    expect((await rec('2026-10', '2026-10-20', '1000', 'PAID')).status).toBe(201);
    expect((await rec('2026-11', '2026-11-20', '1100', 'ACCRUED')).status).toBe(201);
    expect((await rec('2026-12', '2026-12-10', '1300', 'ACCRUED')).status).toBe(201);
    // Kasım faturasının 600'ü ödenir: FIFO ile kasım kalanı 500, aralık 1300
    expect((await a.post('/api/hareketler').send({ businessId: A, type: 'PAYABLE_PAYMENT', date: '2026-12-12', amount: '600', accountId: acc(t, A, 'BANK'), counterpartyId: supp, idempotencyKey: key() })).status).toBe(201);
    const r = (await a.get('/api/masraf-kartlari/analiz?month=2026-12')).body;
    const c = r.cards.find((x: { id: string }) => x.id === id);
    expect(c).toMatchObject({ current: '1300.00', previous: '1100.00', avg3: '1000.00', avg3Months: 3, accrued: '4300.00', remaining: '1800.00', paid: '2500.00', cardKind: 'SUBSCRIPTION', contractNo: 'ABN-123', invoiceDay: 12, responsible: 'Merkez finans' });
    expect(c.series).toHaveLength(12);
    expect(c.series.filter((s: { amount: string | null }) => s.amount).length).toBe(4);
    const nov = r.movements.find((mv: { period: string }) => mv.period === '2026-11');
    expect(nov).toMatchObject({ mode: 'ACCRUED', remaining: '500.00' });
    expect(r.movements.find((mv: { period: string }) => mv.period === '2026-09')).toMatchObject({ mode: 'PAID', remaining: '0.00' });
    expect(r.units.find((u: { businessId: string }) => u.businessId === A)).toMatchObject({ current: '1300.00', previous: '1100.00' });
    // Şube filtresi
    const other = (await a.get(`/api/masraf-kartlari/analiz?month=2026-12&branchId=${branchId(t, 'OP-03')}`)).body;
    expect(other.cards.find((x: { id: string }) => x.id === id)).toBeUndefined();
  });
});
