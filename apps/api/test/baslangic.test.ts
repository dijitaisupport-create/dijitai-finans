/**
 * Paket 03/11 — gerçek kullanıma hazırlık: başlangıç kontrol listesi, açılıştaki açık borç/alacak,
 * 1 Ocak 2027 başlangıcında geçmiş hareket ile açılış bakiyesinin çift sayılmasının engellenmesi.
 * Gerçek PostgreSQL + HTTP API, sentetik veri.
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
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;

describe('Başlangıç (1 Ocak 2027) ve açılış', () => {
  it('kontrol listesi eksikleri gösterir; açılış borcu gider üretmez, ödemesi normal akıştan yapılır; çift sayım engellenir', async () => {
    const t = await freshTenant('baslangic');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const kasa = accountId(t, 'KF-01 Kasa');
    const bank = accountId(t, 'Merkez Kafe Banka (TL)');

    // Başlangıç tarihi henüz yok: öneri 2027-01-01, eksik sayılır
    let r = (await a.get('/api/kurulum/baslangic')).body;
    expect(r.startDate).toBeNull();
    expect(r.suggestedStart).toBe('2027-01-01');
    expect(r.ready).toBe(false);
    const rowA = () => r.businesses.find((b: { businessId: string }) => b.businessId === A);
    const item = (k: string) => rowA().items.find((i: { key: string }) => i.key === k);
    expect(item('acilis').state).toBe('todo');
    expect(item('borc').state).toBe('check');
    // Ay ortası reddedilir; yalnız yönetici
    expect((await a.put('/api/kurulum/baslangic-tarihi').send({ startDate: '2027-01-15' })).body.code).toBe('START_NOT_MONTH_START');
    const f = await login(app, `finans1@${t.slug}.test`);
    expect((await f.put('/api/kurulum/baslangic-tarihi').send({ startDate: '2027-01-01' })).status).toBe(403);
    expect((await a.put('/api/kurulum/baslangic-tarihi').send({ startDate: '2027-01-01' })).status).toBe(200);

    // Açılış bakiyesi 2027-01-01; aralık 2026 hareketi o hesaba artık girilemez (açılışa dahildir)
    expect((await a.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: A, date: '2027-01-01', amount: '50000', accountId: bank })).status).toBe(201);
    const late = await a.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: A, allocation: 'CENTER', date: '2026-12-20', amount: '1000', accountId: bank, category: 'Diğer gider' });
    expect(late.status).toBe(422);
    expect(late.body.code).toBe('BEFORE_OPENING');
    // İkinci açılış reddedilir
    const second = await a.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: A, date: '2027-01-01', amount: '1', accountId: bank });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('OPENING_EXISTS');

    // Kasada geçmiş hareket varken açılış daha sonraki tarihe girilemez (iki kez sayılır)
    expect((await a.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: A, branchId: branchId(t, 'KF-01'), date: '2026-12-10', amount: '700', accountId: kasa })).status).toBe(201);
    const after = await a.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: A, branchId: branchId(t, 'KF-01'), date: '2027-01-01', amount: '900', accountId: kasa });
    expect(after.status).toBe(422);
    expect(after.body.code).toBe('OPENING_AFTER_HISTORY');
    r = (await a.get('/api/kurulum/baslangic')).body;
    expect(item('acilis').detail).toContain('Hareketi olup açılışı olmayan: KF-01 Kasa');

    // Açılış borcu: gider veya gelir üretmez, cari ve ödenecekler listesine düşer
    const cp = (await a.post('/api/cariler').send({ name: 'Devreden Tedarikçi (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const resultBefore = await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind IN ('REVENUE','OPEX','COGS','CONTRA_REVENUE')`;
    const ok = await a.post('/api/kurulum/acik-kalem').send({ businessId: A, counterpartyId: cp, side: 'PAYABLE', amount: '12.500,00', dueDate: '2027-01-10', documentNo: 'ESK-2026-77', idempotencyKey: key() });
    expect(ok.status).toBe(201);
    expect(ok.body.date).toBe('2027-01-01');
    // Aynı istek tekrar: yeni kayıt yok; aynı cariye ikinci açılış: reddedilir
    const again = await a.post('/api/kurulum/acik-kalem').send({ businessId: A, counterpartyId: cp, side: 'PAYABLE', amount: '1', idempotencyKey: key() });
    expect(again.status).toBe(409);
    const resultAfter = await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind IN ('REVENUE','OPEX','COGS','CONTRA_REVENUE')`;
    expect(resultAfter[0].s).toBe(resultBefore[0].s);
    const items = (await a.get(`/api/kurulum/acik-kalemler?businessId=${A}`)).body.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ side: 'PAYABLE', amount: '12500.00', dueDate: '2027-01-10', documentNo: 'ESK-2026-77' });
    // Aralık 2026 tarihli fatura bu cariye artık girilemez (devreden borca dahil)
    const oldInv = await a.post('/api/hareketler').send({ type: 'EXPENSE_ACCRUED', idempotencyKey: key(), businessId: A, allocation: 'CENTER', date: '2026-12-28', dueDate: '2027-01-15', amount: '500', category: 'Diğer gider', counterpartyId: cp });
    expect(oldInv.body.code).toBe('BEFORE_OPENING');
    const cari0 = (await a.get(`/api/cariler/${cp}?businessId=${A}&asOf=2027-01-02`)).body;
    expect(cari0.payable.open).toBe('12500.00');
    // Ocak ödemesi normal akıştan: borç kapanır, gider oluşmaz
    const pay = await a.post('/api/hareketler').send({ type: 'PAYABLE_PAYMENT', idempotencyKey: key(), businessId: A, date: '2027-01-05', amount: '12500', accountId: bank, counterpartyId: cp });
    expect(pay.status).toBe(201);
    const cari = (await a.get(`/api/cariler/${cp}?businessId=${A}&asOf=2027-01-31`)).body;
    expect(cari.payable.balance).toBe('0.00');
    const resultFinal = await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind IN ('REVENUE','OPEX','COGS','CONTRA_REVENUE')`;
    expect(resultFinal[0].s).toBe(resultBefore[0].s);

    // Ters çevrilen açılış yeniden girilebilir
    const j = items[0].journalId as string;
    expect((await a.post(`/api/hareketler/${j}/ters-kayit`).send({ reason: 'Tutar yanlış girildi' })).status).toBe(201);
    expect((await a.post('/api/kurulum/acik-kalem').send({ businessId: A, counterpartyId: cp, side: 'PAYABLE', amount: '12000', idempotencyKey: key() })).status).toBe(201);

    r = (await a.get('/api/kurulum/baslangic')).body;
    expect(r.startDate).toBe('2027-01-01');
    expect(item('borc').state).toBe('done');
    expect(r.group.syntheticRecords).toBeGreaterThan(0);
  });

  it('yetki: finans çalışanı açılış giremez, patron göremez, ikinci müşteri karışmaz', async () => {
    const t = await freshTenant('baslangic2');
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.post('/api/kurulum/acik-kalem').send({ businessId: t.businesses.B, counterpartyId: '00000000-0000-4000-8000-000000000001', side: 'PAYABLE', amount: '10', idempotencyKey: key() })).status).toBe(403);
    // finans2 yalnız kendi kapsamındaki işletmeleri görür
    const rr = (await f2.get('/api/kurulum/baslangic')).body;
    expect(rr.businesses.map((b: { businessId: string }) => b.businessId)).not.toContain(t.businesses.A);
    const p = await login(app, `patron@${t.slug}.test`);
    const pr = await p.get('/api/kurulum/baslangic');
    expect(pr.status).toBe(403);
    expect(JSON.stringify(pr.body)).not.toContain('Kasa');
    const s = await secondTenant();
    const y2 = await login(app, `yonetici@${s.slug}.test`);
    const other = (await y2.get('/api/kurulum/acik-kalemler')).body.items;
    expect(other).toEqual([]);
  });
});
