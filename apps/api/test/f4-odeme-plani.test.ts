/**
 * F4 (sistem zinciri) — tedarikçi ödeme planı: 12.000 TL vadeli gider üç taksite bölünür; ödenecekler, nakit tahmini ve
 * yaşlandırma taksit vadelerini kullanır; ödeme en eski taksitten düşer; defter değişmez; doğrulama ve yetki.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const plus = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

describe('F4: ödeme planı', () => {
  it('borç taksitlere bölünür, ödeme FIFO düşer, plan kaldırılınca tek vade döner', async () => {
    const t = await freshTenant('f4-plan');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const cp = ok(await y.post('/api/cariler').send({ name: 'Taksitli Tedarikçi (sentetik)', kind: 'SUPPLIER' })).id;
    const inv = ok(await y.post('/api/hareketler').send({ type: 'EXPENSE_ACCRUED', idempotencyKey: key(), businessId: A, allocation: 'CENTER', date: today, dueDate: plus(10), amount: '12000', category: 'Diğer gider', counterpartyId: cp }));
    const journalId = inv.id ?? inv.journalId;
    const linesBefore = await t.db.journalLine.count({ where: { tenantId: t.tenantId } });
    const mine = async () => (ok(await y.get('/api/odenecekler').query({ businessId: A }), 200).payables as { journalId: string; dueDate: string; open: string; amount: string; memo: string; installment: { seq: number; count: number } | null }[]).filter((p) => p.journalId === journalId);
    expect((await mine()).map((p) => [p.dueDate, p.open])).toEqual([[plus(10), '12000.00']]);
    // doğrulama
    const put = (installments: { dueDate: string; amount: string }[]) => y.put(`/api/odeme-plani/${journalId}`).send({ installments });
    expect((await put([{ dueDate: plus(10), amount: '4000' }, { dueDate: plus(40), amount: '4000' }])).body.code).toBe('PLAN_SUM');
    expect((await put([{ dueDate: plus(40), amount: '6000' }, { dueDate: plus(10), amount: '6000' }])).body.code).toBe('PLAN_DATE');
    expect((await put([{ dueDate: plus(-1), amount: '6000' }, { dueDate: plus(10), amount: '6000' }])).body.code).toBe('PLAN_DATE');
    expect((await put([{ dueDate: plus(10), amount: '12000' }])).status).toBe(400);
    // yetki: onay izni olmayan finans çalışanı ve patron kuramaz
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.put(`/api/odeme-plani/${journalId}`).send({ installments: [{ dueDate: plus(10), amount: '6000' }, { dueDate: plus(40), amount: '6000' }] })).status).toBe(403);
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await o.get(`/api/odeme-plani/${journalId}`)).status).toBe(403);
    // satış kaydına plan kurulmaz
    const sale = ok(await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: A, allocation: 'CENTER', date: today, amount: '100', accountId: t.accounts.find((a) => a.businessId === A && a.kind === 'BANK')!.id }));
    expect((await y.put(`/api/odeme-plani/${sale.id ?? sale.journalId}`).send({ installments: [{ dueDate: plus(1), amount: '50' }, { dueDate: plus(2), amount: '50' }] })).body.code).toBe('NOT_PAYABLE');
    ok(await put([{ dueDate: plus(10), amount: '4000' }, { dueDate: plus(40), amount: '4000' }, { dueDate: plus(70), amount: '4000' }]), 200);
    const g = ok(await y.get(`/api/odeme-plani/${journalId}`), 200);
    expect(g).toMatchObject({ total: '12000.00', installments: [{ seq: 1, dueDate: plus(10), amount: '4000.00' }, { seq: 2 }, { seq: 3 }] });
    // defter değişmez
    expect(await t.db.journalLine.count({ where: { tenantId: t.tenantId } })).toBe(linesBefore + (await t.db.journalLine.count({ where: { tenantId: t.tenantId, journalId: sale.id ?? sale.journalId } })));
    let p = await mine();
    expect(p.map((x) => [x.dueDate, x.open, x.installment?.seq, x.installment?.count])).toEqual([[plus(10), '4000.00', 1, 3], [plus(40), '4000.00', 2, 3], [plus(70), '4000.00', 3, 3]]);
    expect(p[1].memo).toContain('Taksit 2/3');
    // ödeme en eski taksitten düşer
    ok(await y.post('/api/hareketler').send({ type: 'PAYABLE_PAYMENT', idempotencyKey: key(), businessId: A, date: today, amount: '5000', accountId: t.accounts.find((a) => a.businessId === A && a.kind === 'BANK')!.id, counterpartyId: cp }));
    p = await mine();
    expect(p.map((x) => [x.dueDate, x.open])).toEqual([[plus(40), '3000.00'], [plus(70), '4000.00']]);
    // nakit tahmini taksit vadelerinde
    const fc = ok(await y.get('/api/nakit-tahmini').query({ businessId: A }), 200);
    expect((fc.bySource as { source: string; count: number; total: string }[]).find((b) => b.source === 'PAYABLE')).toMatchObject({ count: 2, total: '-7000.00' });
    // cari bakiyesi değişmez (12.000 − 5.000)
    const c = ok(await y.get(`/api/cariler/${cp}`), 200);
    expect(JSON.stringify(c)).toContain('7000.00');
    // plan kaldırılır → tek vade
    ok(await y.delete(`/api/odeme-plani/${journalId}`), 200);
    expect((await mine()).map((x) => [x.dueDate, x.open])).toEqual([[plus(10), '7000.00']]);
    const audits = await t.db.auditLog.count({ where: { tenantId: t.tenantId, entityId: journalId, action: { in: ['payment_plan.set', 'payment_plan.remove'] } } });
    expect(audits).toBe(2);
  });
});
