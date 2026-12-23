/**
 * F10 (sistem zinciri) — tutar bazlı onay limiti. Limit yoksa sınırsız (geriye uyum). Limit üstü şube masrafı onaylanamaz,
 * masraf beklemede kalır ve daha yüksek limitli onaylayıcı kesinleştirir. Doğrudan gider/ödeme kaydı da limite tabidir.
 * Limiti yalnız merkez yöneticisi değiştirir, denetim kaydı tutulur; değişiklik eski oturumda hemen geçerlidir.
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

const PW = 'Onay-Limiti-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

describe('F10: onay limiti', () => {
  it('limit üstü şube masrafı beklemede kalır; yönetici onaylar; limit kaldırılınca sınırsız', async () => {
    const t = await freshTenant('f10-sube');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f = await login(app, `finans1@${t.slug}.test`);
    const br = t.branches.find((b) => b.code === 'KF-01')!;
    const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
    ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
    const email = `kasiyer-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Kasiyer (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
    const z = request.agent(app.getHttpServer());
    ok(await z.post('/api/auth/giris').send({ email, password: PW }), 200);
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    const cat = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Temizlik' } });
    const exp = (amount: string) => z.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', amount).field('categoryId', cat.id).field('description', 'Sentetik masraf').field('paidFrom', 'CASH');
    const small = ok(await exp('900'));
    const big = ok(await exp('1500'));
    const users = ok(await y.get('/api/kullanicilar'), 200);
    const fin = users.find((u: { email: string }) => u.email === `finans1@${t.slug}.test`);
    expect(fin.approvalLimit).toBeNull();
    // yalnız merkez yöneticisi ayarlar; geçersiz değer reddedilir; patrona verilmez
    expect((await f.put(`/api/kullanicilar/${fin.id}/onay-limiti`).send({ limit: '1000' })).status).toBe(403);
    expect((await y.put(`/api/kullanicilar/${fin.id}/onay-limiti`).send({ limit: '-5' })).status).toBe(400);
    const owner = users.find((u: { role: string }) => u.role === 'OWNER');
    expect((await y.put(`/api/kullanicilar/${owner.id}/onay-limiti`).send({ limit: '1000' })).status).toBe(422);
    ok(await y.put(`/api/kullanicilar/${fin.id}/onay-limiti`).send({ limit: '1000' }), 200);
    const list = ok(await f.get('/api/sube-onaylari'), 200);
    expect(list.approvalLimit).toBe('1000.00');
    // limit içi onaylanır, üstü reddedilir ve beklemede kalır
    ok(await f.post(`/api/sube-onaylari/${small.id}/onayla`).send({}), 200);
    const r = await f.post(`/api/sube-onaylari/${big.id}/onayla`).send({});
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: 'APPROVAL_LIMIT', details: { amount: '1500.00', limit: '1000.00' } });
    expect(r.body.message).toContain('1.500,00 TL');
    expect((await t.db.branchExpense.findUniqueOrThrow({ where: { id: big.id } })).status).toBe('PENDING');
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, idempotencyKey: { contains: big.id } } })).toBe(0);
    ok(await y.post(`/api/sube-onaylari/${big.id}/onayla`).send({}), 200);
    // denetim kaydı önce/sonra
    const audit = await t.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: 'user.approval_limit', entityId: fin.id } });
    expect(audit.data).toMatchObject({ before: null, after: '1000.00' });
    // limit kaldırılınca sınırsız (aynı oturum)
    const big2 = ok(await exp('5000'));
    ok(await y.put(`/api/kullanicilar/${fin.id}/onay-limiti`).send({ limit: null }), 200);
    ok(await f.post(`/api/sube-onaylari/${big2.id}/onayla`).send({}), 200);
  });

  it('doğrudan gider ve ödeme kaydı limite tabidir; satış ve tahsilat değildir', async () => {
    const t = await freshTenant('f10-kayit');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f = await login(app, `finans1@${t.slug}.test`);
    const fin = (ok(await y.get('/api/kullanicilar'), 200) as { id: string; email: string }[]).find((u) => u.email === `finans1@${t.slug}.test`)!;
    ok(await y.put(`/api/kullanicilar/${fin.id}/onay-limiti`).send({ limit: '2000' }), 200);
    const br = t.branches.find((b) => b.code === 'KF-01')!;
    const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
    const act = t.activities.find((a) => a.code === 'CAFE')!.id;
    const entry = (type: string, amount: string, extra: Record<string, unknown> = {}) => f.post('/api/hareketler').send({ type, idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, activityId: act, date: today, amount, accountId: cash.id, ...extra });
    ok(await entry('CASH_SALE', '10000'));
    ok(await entry('EXPENSE_PAID', '1500', { category: 'Temizlik' }));
    const over = await entry('EXPENSE_PAID', '2500', { category: 'Temizlik' });
    expect(over.status).toBe(403);
    expect(over.body.code).toBe('APPROVAL_LIMIT');
    expect((await entry('OWNER_DRAW', '3000')).status).toBe(403);
    // yönetici sınırsız
    expect((await y.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, activityId: act, date: today, amount: '2500', accountId: cash.id, category: 'Temizlik' })).status).toBe(201);
  });
});
