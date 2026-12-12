/**
 * Krediler — gerçek PostgreSQL + HTTP API, sentetik veri.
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

describe('Krediler', () => {
  it('kullanım gelir değildir; taksitte yalnız faiz gider olur; taksit bir kez ödenir; plan anapara ile tutmalı; tahmine kesin çıkış olarak girer', async () => {
    const t = await freshTenant('kredi');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const biz = t.businesses.A;
    const today = core.todayInTz();
    const plan = [1, 2, 3].map((n) => ({ dueDate: core.addDays(today, 10 + 30 * (n - 1)), principal: '10000', interest: n === 1 ? '1500' : '1000' }));

    const bad = await y.post('/api/krediler').send({ businessId: biz, name: 'İşletme kredisi', lender: 'Örnek Banka (sentetik)', principal: '35000', startDate: today, mode: 'NEW', accountId: bankOf(t, biz), installments: plan });
    expect(bad.body.code).toBe('PLAN_MISMATCH');
    expect((await y.post('/api/krediler').send({ businessId: biz, name: 'İşletme kredisi', lender: 'Örnek Banka (sentetik)', principal: '30000', startDate: today, mode: 'NEW', accountId: bankOf(t, t.businesses.B), installments: plan })).body.code).toBe('ACCOUNT_KIND');

    const c = await y.post('/api/krediler').send({ businessId: biz, name: 'İşletme kredisi', lender: 'Örnek Banka (sentetik)', principal: '30000', startDate: today, mode: 'NEW', accountId: bankOf(t, biz), installments: plan });
    expect(c.status).toBe(201);
    const list = (await y.get('/api/krediler')).body;
    const l = list.items.find((x: { id: string }) => x.id === c.body.id);
    expect(l).toMatchObject({ remainingPrincipal: '30000.00', remainingInterest: '3500.00', installmentCount: 3, paidCount: 0 });
    expect(l.next).toMatchObject({ no: 1, total: '11500.00' });

    // Tahminde taksit kesin çıkıştır
    const fc = (await y.get(`/api/nakit-tahmini?businessId=${biz}`)).body;
    expect(fc.upcoming.some((u: { date: string; amount: string; certainty: string; source: string }) => u.source === 'LOAN' && u.amount === '-11500.00' && u.certainty === 'FIRM')).toBe(true);

    // Finans çalışanı 2 (A kapsam dışı) göremez ve ödeyemez; patron erişemez
    expect((await f2.get(`/api/krediler/${c.body.id}`)).status).toBe(404);
    expect((await f2.post(`/api/krediler/${c.body.id}/taksit/1/ode`).send({ date: today, accountId: bankOf(t, biz), idempotencyKey: key() })).status).toBe(404);
    expect((await owner.get('/api/krediler')).status).toBe(403);
    expect((await f2.post('/api/krediler').send({})).status).toBe(403);

    const k = key();
    const p1 = await y.post(`/api/krediler/${c.body.id}/taksit/1/ode`).send({ date: today, accountId: bankOf(t, biz), idempotencyKey: k });
    expect(p1.status).toBe(201);
    expect((await y.post(`/api/krediler/${c.body.id}/taksit/1/ode`).send({ date: today, accountId: bankOf(t, biz), idempotencyKey: k })).body.id).toBe(p1.body.id);
    expect((await y.post(`/api/krediler/${c.body.id}/taksit/1/ode`).send({ date: today, accountId: bankOf(t, biz), idempotencyKey: key() })).body.code).toBe('ALREADY_PAID');
    const j = (await y.get(`/api/hareketler/${p1.body.id}`)).body;
    expect(j.lines.find((x: { kind: string }) => x.kind === 'OPEX')).toMatchObject({ amount: '1500.00', category: 'Kredi faizi' });
    expect(j.lines.find((x: { kind: string }) => x.kind === 'BANK').amount).toBe('-11500.00');
    const d = (await y.get(`/api/krediler/${c.body.id}`)).body;
    expect(d.installments[0]).toMatchObject({ status: 'PAID', paidDate: today });
    expect(d.installments[1].status).toBe('DUE');

    // Ters kayıttan sonra taksit yeniden ödenebilir
    expect((await y.post(`/api/hareketler/${p1.body.id}/ters-kayit`).send({ reason: 'Yanlış hesaptan girildi' })).status).toBe(201);
    expect((await y.get(`/api/krediler/${c.body.id}`)).body.installments[0].status).not.toBe('PAID');
    expect((await y.post(`/api/krediler/${c.body.id}/taksit/1/ode`).send({ date: today, accountId: bankOf(t, biz), idempotencyKey: key() })).status).toBe(201);

    // Devam eden kredi: açılış kaydı nakit hareketi oluşturmaz
    const ex = await y.post('/api/krediler').send({ businessId: biz, name: 'Taşıt kredisi', lender: 'Örnek Banka (sentetik)', principal: '5000', startDate: today, mode: 'EXISTING', installments: [{ dueDate: core.addDays(today, 20), principal: '5000', interest: '0' }] });
    expect(ex.status).toBe(201);
    const op = (await y.get(`/api/krediler/${ex.body.id}`)).body;
    const oj = (await y.get(`/api/hareketler/${op.disbursementJournalId}`)).body;
    expect(oj.lines.some((x: { kind: string }) => x.kind === 'BANK' || x.kind === 'CASH' || x.kind === 'REVENUE')).toBe(false);
  });
});
