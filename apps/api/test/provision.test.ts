import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '../src/generated/prisma/client';
import { provisionTenant } from '../src/admin/provision';
import { APP_URL, login, makeApp, owner } from './helpers';

const PW = 'Gercek-Olmayan-Ama-Uzun-1';
const input = (s: string) => ({ tenantName: 'Kurulum Testi', slug: `kurulum-${s}`, groupName: 'Test Grubu', admin: { email: `yonetici-${s}@kurulum.ornek.tr`, name: 'İlk Yönetici', password: PW } });

describe('Müşteri ve ilk yönetici kurulumu (üretim betiği)', () => {
  let app: NestExpressApplication;
  const db = owner();
  beforeAll(async () => { app = await makeApp(); });
  afterAll(async () => { await app.close(); await db.$disconnect(); });

  it('müşteri, grup, faaliyetler ve yönetici açılır; yönetici giriş yapar, boş panel sıfır uydurmaz', async () => {
    const s = randomUUID().slice(0, 8);
    const r = await provisionTenant(db, input(s));
    expect(await db.activity.count({ where: { tenantId: r.tenantId } })).toBe(4);
    expect(await db.business.count({ where: { tenantId: r.tenantId } })).toBe(0);
    const a = await login(app, `yonetici-${s}@kurulum.ornek.tr`, PW);
    const me = (await a.get('/api/auth/ben')).body;
    expect(me.user.role).toBe('CENTER_ADMIN');
    expect(me.home).toBe('/panel');
    const p = await a.get('/api/panel?from=2026-11-01&to=2026-11-30');
    expect(p.status).toBe(200);
    expect(JSON.stringify(p.body)).not.toMatch(/sentetik/i);
    // Hiç kayıt yokken göstergeler sıfır değil "eksik"
    expect(p.body.coverage.noData).toBe(true);
    expect(p.body.kpis.netRevenue).toMatchObject({ current: null, status: 'missing' });
    expect(p.body.kpis.availableCash).toMatchObject({ current: null, status: 'missing' });
    expect(p.body.kpis.collections).toMatchObject({ current: null, status: 'missing' });
    const oz = await a.get('/api/ozet?compare=mtd');
    expect(oz.status).toBe(200);
    expect(oz.body.headline.netRevenue).toMatchObject({ value: null, status: 'missing', percent: null });
    const audit = await db.auditLog.findFirst({ where: { tenantId: r.tenantId, action: 'tenant.provision' } });
    expect(audit).not.toBeNull();
  });

  it('aynı kısa ad veya e-posta ikinci kez reddedilir ve yarım kayıt kalmaz', async () => {
    const s = randomUUID().slice(0, 8);
    await provisionTenant(db, input(s));
    await expect(provisionTenant(db, input(s))).rejects.toThrow(/zaten var/);
    const other = { ...input(randomUUID().slice(0, 8)), admin: input(s).admin };
    await expect(provisionTenant(db, other)).rejects.toThrow(/e-posta/);
    expect(await db.tenant.count({ where: { slug: other.slug } })).toBe(0);
  });

  it('test/sentetik kimlik, kısa parola ve geliştirme parolası reddedilir', async () => {
    const s = randomUUID().slice(0, 8);
    await expect(provisionTenant(db, { ...input(s), admin: { ...input(s).admin, email: `a-${s}@x.test` } })).rejects.toThrow(/sentetik/);
    await expect(provisionTenant(db, { ...input(s), admin: { ...input(s).admin, password: 'kisa' } })).rejects.toThrow();
    await expect(provisionTenant(db, { ...input(s), admin: { ...input(s).admin, password: 'Dijitai-Demo-2026!' } })).rejects.toThrow(/Geliştirme/);
    await expect(provisionTenant(db, { ...input(s), slug: 'Büyük Harf' })).rejects.toThrow();
    expect(await db.tenant.count({ where: { slug: `kurulum-${s}` } })).toBe(0);
  });

  it('uygulama rolü müşteri açamaz', async () => {
    const appDb = new PrismaClient({ adapter: new PrismaPg({ connectionString: APP_URL, max: 1 }) });
    try {
      await expect(provisionTenant(appDb, input(randomUUID().slice(0, 8)))).rejects.toThrow();
    } finally {
      await appDb.$disconnect();
    }
  });
});
