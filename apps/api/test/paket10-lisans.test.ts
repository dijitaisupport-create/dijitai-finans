import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { APP_URL, freshTenant, key, login, makeApp } from './helpers';
import { setTenantPlan, tenantPlanStatus } from '../src/admin/plan';

/** Paket 10 — müşteri lisansı ve kotaları: varsayılan sınırsız, sınır yalnız yeni kaydı engeller, uygulama rolü sınırı değiştiremez */

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
}, 120000);
afterAll(async () => app?.close());

const PW = 'Dijitai-Demo-2026!';
const PDF = Buffer.from('%PDF-1.4\n% sentetik lisans testi\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n');
type Item = { kind: string; used: number; limit: number | null; full: boolean };

describe('Paket 10 — lisans ve kotalar', () => {
  it('varsayılan sınırsız; merkez yöneticisi kullanımı görür; diğer roller göremez', async () => {
    const t = await freshTenant('lis1');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const r = await y.get('/api/kurulum/lisans');
    expect(r.status).toBe(200);
    expect(r.body.planName).toBeNull();
    const items = r.body.items as Item[];
    expect(items.map((i) => i.kind)).toEqual(['business', 'branch', 'activeUser', 'activeEmployee', 'documentMb']);
    expect(items.every((i) => i.limit === null && !i.full)).toBe(true);
    expect(items.find((i) => i.kind === 'branch')!.used).toBe(t.branches.length);
    for (const who of ['patron', 'finans1']) expect((await (await login(app, `${who}@${t.slug}.test`)).get('/api/kurulum/lisans')).status).toBe(403);
  });

  it('şube, işletme, kullanıcı ve personel sınırı yalnız yeni kaydı engeller; var olan kayıtlar değişmez; "yok" sınırı kaldırır', async () => {
    const t = await freshTenant('lis2');
    const other = await freshTenant('lis2b');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const branches = t.branches.length;
    await setTenantPlan(t.db, t.slug, { planName: 'Pilot', maxBranches: String(branches), maxBusinesses: '5', maxActiveEmployees: '0' });
    const bad = await y.post('/api/subeler').send({ name: 'Fazla Şube', code: 'FZ-01', businessId: t.businesses.A, validFrom: '2026-12-01' });
    expect(bad.status).toBe(422);
    expect(bad.body).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(bad.body.message).toContain(`${branches}/${branches}`);
    expect(await t.db.branch.count({ where: { tenantId: t.tenantId } })).toBe(branches);
    // Diğer müşteri etkilenmez
    const y2 = await login(app, `yonetici@${other.slug}.test`);
    expect((await y2.post('/api/subeler').send({ name: 'Diğer Şube', code: 'DG-01', businessId: other.businesses.A, validFrom: '2026-12-01' })).status).toBe(201);
    // İşletme sınırı
    expect((await y.post('/api/isletmeler').send({ name: 'Altıncı İşletme (sentetik)', shortName: 'Altıncı' })).body.code).toBe('QUOTA_EXCEEDED');
    // Personel sınırı 0: yeni personel açılamaz, var olan personel duruyor
    const emp = await y.post('/api/personel').send({ businessId: t.businesses.A, fullName: 'Yeni Personel', title: 'Barista', monthlySalary: '30000.00', startDate: '2026-12-01' });
    expect(emp.body.code).toBe('QUOTA_EXCEEDED');
    expect(await t.db.employee.count({ where: { tenantId: t.tenantId, active: true } })).toBeGreaterThan(0);
    // Sınır kaldırılınca açılır
    await setTenantPlan(t.db, t.slug, { maxBranches: 'yok', maxActiveEmployees: 'yok' });
    expect((await y.post('/api/subeler').send({ name: 'Yeni Şube', code: 'YN-01', businessId: t.businesses.A, validFrom: '2026-12-01' })).status).toBe(201);
    expect((await y.post('/api/personel').send({ businessId: t.businesses.A, fullName: 'Yeni Personel', title: 'Barista', monthlySalary: '30000.00', startDate: '2026-12-01' })).status).toBe(201);
    const items = (await y.get('/api/kurulum/lisans')).body.items as Item[];
    expect(items.find((i) => i.kind === 'business')).toMatchObject({ limit: 5, full: true });
    expect(items.find((i) => i.kind === 'branch')).toMatchObject({ limit: null, used: branches + 1 });
    // Denetim kaydı
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'tenant.plan' } })).toBe(2);
  });

  it('etkin kullanıcı sınırı: yeni hesap ve pasif hesabı etkinleştirme engellenir, pasife almak serbest', async () => {
    const t = await freshTenant('lis3');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const active = await t.db.user.count({ where: { tenantId: t.tenantId, status: 'ACTIVE' } });
    await setTenantPlan(t.db, t.slug, { maxActiveUsers: String(active) });
    const nu = await y.post('/api/kullanicilar').send({ email: `yeni-${key().slice(0, 6)}@${t.slug}.test`, name: 'Yeni (sentetik)', role: 'FINANCE_STAFF', password: PW, permissions: [], scopes: [{ businessId: t.businesses.A }] });
    expect(nu.body.code).toBe('QUOTA_EXCEEDED');
    const f2 = (await t.db.user.findFirst({ where: { tenantId: t.tenantId, email: `finans2@${t.slug}.test` } }))!;
    expect((await y.put(`/api/kullanicilar/${f2.id}`).send({ status: 'DISABLED' })).status).toBe(200);
    expect((await y.post('/api/kullanicilar').send({ email: `yeni-${key().slice(0, 6)}@${t.slug}.test`, name: 'Yeni (sentetik)', role: 'FINANCE_STAFF', password: PW, permissions: [], scopes: [{ businessId: t.businesses.A }] })).status).toBe(201);
    const re = await y.put(`/api/kullanicilar/${f2.id}`).send({ status: 'ACTIVE' });
    expect(re.body.code).toBe('QUOTA_EXCEEDED');
    expect((await t.db.user.findUnique({ where: { id: f2.id } }))!.status).toBe('DISABLED');
  });

  it('belge alanı sınırı yüklemeyi engeller, var olan belgeler kalır', async () => {
    const t = await freshTenant('lis4');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!.id;
    const j = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '1250', accountId: bank, category: 'Temizlik' });
    expect(j.status).toBe(201);
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', PDF, 'dekont.pdf')).status).toBe(201);
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '0' });
    const up = await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', Buffer.concat([PDF, Buffer.from('ikinci')]), 'dekont2.pdf');
    expect(up.status).toBe(422);
    expect(up.body.code).toBe('QUOTA_EXCEEDED');
    expect(await t.db.document.count({ where: { tenantId: t.tenantId } })).toBe(1);
  });

  it('uygulama rolü sınırı okuyabilir ama yazamaz; başka müşterinin planını göremez; komut doğrulaması', async () => {
    const t = await freshTenant('lis5');
    const o = await freshTenant('lis5b');
    await setTenantPlan(t.db, t.slug, { maxBranches: '3' });
    await setTenantPlan(o.db, o.slug, { maxBranches: '7' });
    const c = new Client({ connectionString: APP_URL });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [t.tenantId]);
      const seen = await c.query(`SELECT "maxBranches" FROM tenant_plan`);
      expect(seen.rows).toEqual([{ maxBranches: 3 }]);
      await expect(c.query(`UPDATE tenant_plan SET "maxBranches" = NULL`)).rejects.toThrow(/permission denied/);
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
    await expect(setTenantPlan(t.db, t.slug, { maxBranches: '-1' })).rejects.toThrow(/sayı/);
    await expect(setTenantPlan(t.db, 'olmayan-musteri', { maxBranches: '1' })).rejects.toThrow(/müşteri yok/);
    const st = await tenantPlanStatus(t.db, t.slug);
    expect(st.find((x) => x.key === 'maxBranches')).toMatchObject({ limit: 3, used: t.branches.length });
  });
});
