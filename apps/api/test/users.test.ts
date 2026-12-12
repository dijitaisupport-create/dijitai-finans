/**
 * Kullanıcı yönetimi — gerçek PostgreSQL + HTTP API. Hesaplar sentetiktir.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { freshTenant, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

describe('Kullanıcı yönetimi', () => {
  it('yönetici kendini kilitleyemez, son yönetici kaybedilmez; parola sıfırlama eski oturumu kapatır; patron rolü sabittir', async () => {
    const t = await freshTenant('kullanici');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const list = (await y.get('/api/kullanicilar')).body as { id: string; email: string; role: string }[];
    const meId = list.find((u) => u.email === `yonetici@${t.slug}.test`)!.id;
    expect((await y.put(`/api/kullanicilar/${meId}`).send({ status: 'DISABLED' })).body.code).toBe('SELF_LOCKOUT');
    expect((await y.put(`/api/kullanicilar/${meId}`).send({ role: 'FINANCE_STAFF' })).body.code).toBe('SELF_LOCKOUT');

    // İkinci yönetici açılır; ilk yönetici onu kapatabilir ama o tek kalınca kendi yetkisini kaldıramaz
    const email = `yonetici2-${randomUUID().slice(0, 6)}@${t.slug}.test`;
    const pw = 'Gecici-Parola-2026!';
    const c = await y.post('/api/kullanicilar').send({ email, name: 'İkinci Yönetici', role: 'CENTER_ADMIN', password: pw, permissions: ['manage_users'] });
    expect(c.status).toBe(201);
    expect((await y.post('/api/kullanicilar').send({ email, name: 'Aynı', role: 'FINANCE_STAFF', password: pw })).status).toBe(409);
    expect((await y.post('/api/kullanicilar').send({ email: `x-${email}`, name: 'Hatalı kapsam', role: 'FINANCE_STAFF', password: pw, scopes: [{ businessId: randomUUID() }] })).body.code).toBe('INVALID_REFERENCE');
    expect((await y.put(`/api/kullanicilar/${c.body.id}`).send({ status: 'DISABLED' })).status).toBe(200);

    // Parola sıfırlama: eski oturum düşer, yeni parolayla girilir
    const f = await login(app, `finans1@${t.slug}.test`);
    const fid = list.find((u) => u.email === `finans1@${t.slug}.test`)!.id;
    expect((await f.get('/api/kiralar')).status).toBe(200);
    expect((await y.put(`/api/kullanicilar/${fid}/parola`).send({ password: 'kısa' })).status).toBe(400);
    expect((await y.put(`/api/kullanicilar/${fid}/parola`).send({ password: 'Yeni-Gecici-Parola-1' })).status).toBe(200);
    expect((await f.get('/api/kiralar')).status).toBe(401);
    await login(app, `finans1@${t.slug}.test`, 'Yeni-Gecici-Parola-1');

    const pid = list.find((u) => u.role === 'OWNER')!.id;
    expect((await y.put(`/api/kullanicilar/${pid}`).send({ role: 'CENTER_ADMIN' })).body.code).toBe('OWNER_ROLE_FIXED');
    expect((await y.put(`/api/kullanicilar/${pid}`).send({ permissions: ['approve'] })).body.code).toBe('OWNER_NO_PERMISSIONS');
    // Finans çalışanı kullanıcı listesine erişemez
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.get('/api/kullanicilar')).status).toBe(403);
    expect((await f2.put(`/api/kullanicilar/${fid}/parola`).send({ password: 'Baska-Parola-12345' })).status).toBe(403);
  });
});
