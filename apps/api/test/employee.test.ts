/**
 * Personel kartları ve maaş ödemesi — gerçek PostgreSQL + HTTP API. Tüm veriler sentetiktir.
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
const bankOf = (t: T, businessId: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === 'BANK')!.id;
const branchOfBiz = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;

describe('Personel', () => {
  it('kart açılır; maaş ayda bir kez ödenir; başka işletmenin hesabından ödenmez; ters kayıttan sonra yeniden ödenir', async () => {
    const t = await freshTenant('personel');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const created = await y.post('/api/personel').send({ businessId: t.businesses.A, branchId: branchOfBiz(t, 'KF-01'), fullName: 'Deneme Personel (sentetik)', title: 'Barista', monthlySalary: '28000', startDate: '2026-09-01' });
    expect(created.status).toBe(201);
    const id = created.body.id;
    const list = (await y.get('/api/personel?month=2026-11')).body;
    const me = list.items.find((e: { id: string }) => e.id === id);
    expect(me).toMatchObject({ monthlySalary: '28000.00', paidThisMonth: null, title: 'Barista' });
    expect(list.canSeePayroll).toBe(true);

    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-12-01', accountId: bankOf(t, t.businesses.B), idempotencyKey: key() })).body.code).toBe('PAYROLL_CROSS_BUSINESS');
    const pay = await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-12-01', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() });
    expect(pay.status).toBe(201);
    const j = (await y.get(`/api/hareketler/${pay.body.id}`)).body;
    expect(j.lines.find((l: { kind: string }) => l.kind === 'OPEX')).toMatchObject({ amount: '28000.00', category: 'Personel maaşı' });
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-12-02', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() })).body.code).toBe('ALREADY_PAID');
    expect(((await y.get('/api/personel?month=2026-11')).body.items.find((e: { id: string }) => e.id === id)).paidThisMonth).toBe('28000.00');
    expect((await y.post(`/api/hareketler/${pay.body.id}/ters-kayit`).send({ reason: 'Yanlış hesap seçildi' })).status).toBe(201);
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-12-02', amount: '27500', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() })).status).toBe(201);

    // Çıkış tarihi girilen personel pasif olur, maaş girilemez
    expect((await y.put(`/api/personel/${id}`).send({ endDate: '2026-08-01' })).body.code).toBe('DATES');
    expect((await y.put(`/api/personel/${id}`).send({ endDate: '2026-12-31' })).status).toBe(200);
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-12', date: '2026-12-31', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() })).body.code).toBe('EMPLOYEE_INACTIVE');
    // Şube başka işletmeye ait olamaz
    const otherBranch = branchOfBiz(t, 'OP-01');
    const bad = await y.put(`/api/personel/${id}`).send({ branchId: otherBranch });
    expect(bad.body.code).toBe('BRANCH_BUSINESS');
  });

  it('bordro izni olmayan maaşı göremez ve kart açamaz; patron, kapsam dışı ve başka müşteri erişemez', async () => {
    const t = await freshTenant('personelyetki');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const id = (await y.post('/api/personel').send({ businessId: t.businesses.A, fullName: 'Gizli Maaş (sentetik)', title: 'Kasiyer', monthlySalary: '31234' })).body.id;
    const f2 = await login(app, `finans2@${t.slug}.test`); // bordro izni yok, yalnız B ve D
    const l2 = await f2.get('/api/personel');
    expect(l2.status).toBe(200);
    expect(JSON.stringify(l2.body)).not.toContain('31234');
    expect(JSON.stringify(l2.body)).not.toContain('monthlySalary');
    expect(l2.body.items.some((e: { id: string }) => e.id === id)).toBe(false);
    expect((await f2.post('/api/personel').send({ businessId: t.businesses.B, fullName: 'X Y Z', title: 'Personel', monthlySalary: '1' })).status).toBe(403);
    expect((await f2.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() })).status).toBe(403);
    const p = await login(app, `patron@${t.slug}.test`);
    const pr = await p.get('/api/personel');
    expect(pr.status).toBe(403);
    expect(JSON.stringify(pr.body)).not.toContain('Gizli Maaş');
    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    expect((await other.put(`/api/personel/${id}`).send({ title: 'Değişti' })).status).toBe(404);
    expect((await other.get('/api/personel')).body.items.some((e: { id: string }) => e.id === id)).toBe(false);
  });
  it('avans gider değildir; maaşta kesinti gideri değiştirmez, ödenen azalır; kesinti ve iade açık avansı aşamaz; bordro izni gerekir', async () => {
    const t = await freshTenant('avans');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const id = (await y.post('/api/personel').send({ businessId: t.businesses.A, fullName: 'Avans Personel (sentetik)', title: 'Garson', monthlySalary: '30000', startDate: '2026-01-01' })).body.id;
    const bankA = bankOf(t, t.businesses.A);
    expect((await y.post(`/api/personel/${id}/avans`).send({ date: '2026-11-10', amount: '5000', accountId: bankOf(t, t.businesses.B), idempotencyKey: key() })).body.code).toBe('PAYROLL_CROSS_BUSINESS');
    const k = key();
    const adv = await y.post(`/api/personel/${id}/avans`).send({ date: '2026-11-10', amount: '5000', accountId: bankA, idempotencyKey: k });
    expect(adv.status).toBe(201);
    // Tekrar deneme ikinci avans yaratmaz
    expect((await y.post(`/api/personel/${id}/avans`).send({ date: '2026-11-10', amount: '5000', accountId: bankA, idempotencyKey: k })).body.id).toBe(adv.body.id);
    const aj = (await y.get(`/api/hareketler/${adv.body.id}`)).body;
    expect(aj.lines.some((l: { kind: string }) => l.kind === 'OPEX')).toBe(false);
    expect((await y.get(`/api/personel/${id}/avanslar`)).body.balance).toBe('5000.00');

    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', deduction: '6000', accountId: bankA, idempotencyKey: key() })).body.code).toBe('DEDUCTION_EXCEEDS_ADVANCE');
    const pay = await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', deduction: '3000', accountId: bankA, idempotencyKey: key() });
    expect(pay.status).toBe(201);
    const pj = (await y.get(`/api/hareketler/${pay.body.id}`)).body;
    expect(pj.lines.find((l: { kind: string }) => l.kind === 'OPEX').amount).toBe('30000.00');
    expect(pj.lines.find((l: { kind: string }) => l.kind === 'BANK').amount).toBe('-27000.00');
    expect((await y.get(`/api/personel/${id}/avanslar`)).body.balance).toBe('2000.00');
    expect(((await y.get('/api/personel?month=2026-11')).body.items.find((e: { id: string }) => e.id === id)).advanceBalance).toBe('2000.00');

    expect((await y.post(`/api/personel/${id}/avans-iade`).send({ date: '2026-12-01', amount: '2500', accountId: bankA, idempotencyKey: key() })).body.code).toBe('REPAYMENT_EXCEEDS_ADVANCE');
    expect((await y.post(`/api/personel/${id}/avans-iade`).send({ date: '2026-12-01', amount: '2000', accountId: bankA, idempotencyKey: key() })).status).toBe(201);
    expect((await y.get(`/api/personel/${id}/avanslar`)).body.balance).toBe('0.00');

    // Bordro izni olmayan avans veremez ve göremez
    expect((await f2.post(`/api/personel/${id}/avans`).send({ date: '2026-11-10', amount: '100', accountId: bankA, idempotencyKey: key() })).status).toBe(403);
    expect((await f2.get(`/api/personel/${id}/avanslar`)).status).toBe(403);
  });
});
