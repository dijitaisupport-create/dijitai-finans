import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp } from './helpers';

/** Pilot kuralı (21.12.2026): yeni şube personelinde kasa ve kritik izinler kapalı; yalnız merkez yöneticisi verir */
const PW = 'Sentetik-Parola-123';

describe('Yeni hesaplarda varsayılan izinler', () => {
  let app: NestExpressApplication;
  let t: Awaited<ReturnType<typeof freshTenant>>;
  beforeAll(async () => { app = await makeApp(); t = await freshTenant('izin'); });
  afterAll(async () => { await app.close(); });

  it('Kullanıcılar ekranından açılan şube personeli: izin yok, kasa açamaz ve kasa teslim alamaz', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const br = t.branches[0];
    const email = `kasa-yok-${t.slug}@ornek.test`;
    expect((await admin.post('/api/kullanicilar').send({ email, name: 'Ayşe (sentetik)', role: 'BRANCH_STAFF', password: PW, scopes: [{ branchId: br.id }] })).status).toBe(201);
    const u = await t.db.user.findFirstOrThrow({ where: { email } });
    expect(u.permissions).toEqual([]);
    const s = request.agent(app.getHttpServer());
    expect((await s.post('/api/auth/giris').send({ email, password: PW })).status).toBe(200);
    const open = await s.post('/api/sube/vardiya-ac').send({ counted: '100' });
    expect(open.status).toBe(403);
    expect(open.body.code).toBe('NO_CASH_PERMISSION');
    const recv = await s.post('/api/sube/devir/00000000-0000-4000-8000-000000000000/teslim-al').send({ counted: '0' });
    expect(recv.status).toBe(403);
  });

  it('personel kartından açılan şube personeli hesabı da izinsiz başlar', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const emp = await t.db.employee.findFirstOrThrow({ where: { tenantId: t.tenantId, userId: null, active: true, branchId: { not: null } } });
    const email = `kart-${t.slug}@ornek.test`;
    const r = await admin.post(`/api/personel/${emp.id}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW });
    expect(r.status).toBe(201);
    expect((await t.db.user.findFirstOrThrow({ where: { email } })).permissions).toEqual([]);
  });

  it('merkez yöneticisi açıkça verirse kasa ve şube yöneticisi izni verilir', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const email = `kasa-var-${t.slug}@ornek.test`;
    expect((await admin.post('/api/kullanicilar').send({ email, name: 'Can (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash', 'branch_manager'], scopes: [{ branchId: t.branches[0].id }] })).status).toBe(201);
    expect((await t.db.user.findFirstOrThrow({ where: { email } })).permissions.sort()).toEqual(['branch_cash', 'branch_manager']);
  });

  it('finans çalışanı kullanıcı yönetemez, finans çalışanına kullanıcı yönetimi izni verilemez', async () => {
    const fin = await login(app, `finans1@${t.slug}.test`);
    const r = await fin.post('/api/kullanicilar').send({ email: `x-${t.slug}@ornek.test`, name: 'X (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: t.branches[0].id }] });
    expect(r.status).toBe(403);
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f = await admin.post('/api/kullanicilar').send({ email: `y-${t.slug}@ornek.test`, name: 'Y (sentetik)', role: 'FINANCE_STAFF', password: PW, permissions: ['manage_users'], scopes: [{ branchId: t.branches[0].id }] });
    expect(f.status).toBeGreaterThanOrEqual(400);
    expect(f.body.code, JSON.stringify(f.body)).toBe('FINANCE_NO_MANAGE_USERS');
  });

  it('var olan hesapların izinleri kendiliğinden değişmez', async () => {
    const f1 = await t.db.user.findFirstOrThrow({ where: { email: `finans1@${t.slug}.test` } });
    const admin = await login(app, `yonetici@${t.slug}.test`);
    expect((await admin.put(`/api/kullanicilar/${f1.id}`).send({ name: f1.name })).status).toBe(200);
    expect((await t.db.user.findFirstOrThrow({ where: { id: f1.id } })).permissions).toEqual(f1.permissions);
  });
});
