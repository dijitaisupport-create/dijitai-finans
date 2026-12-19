import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { OWNER_URL, freshTenant, key, login, makeApp } from './helpers';
import { setTenantPlan } from '../src/admin/plan';

/**
 * Paket 10.1 — eşzamanlı kota kontrolü: kota kontrolü ve kayıt oluşturma atomik; aynı müşterinin eşzamanlı istekleri
 * sınırı aşamaz; pasif kaydı etkinleştirme aynı kontrole tabi; başarısız istek yarım kayıt bırakmaz; farklı müşteriler
 * birbirini beklemez; sınırsız müşteride davranış değişmez.
 */
let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
}, 120000);
afterAll(async () => app?.close());

const N = 24;
const PDF = (i: number, kb: number) => Buffer.concat([Buffer.from(`%PDF-1.4\n% sentetik eszamanli ${i} ${key()}\n`), Buffer.alloc(kb * 1024, 0x20), Buffer.from('\n%%EOF\n')]);

describe('Paket 10.1 — eşzamanlı kota', () => {
  it(`şube: tek boş yer varken ${N} eşzamanlı istekten yalnız biri kabul edilir; yarım kayıt yok`, async () => {
    const t = await freshTenant('k101a');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const before = await t.db.branch.count({ where: { tenantId: t.tenantId } });
    const linksBefore = await t.db.branchAssignment.count({ where: { tenantId: t.tenantId } });
    await setTenantPlan(t.db, t.slug, { maxBranches: String(before + 1) });
    const res = await Promise.all(Array.from({ length: N }, (_, i) => y.post('/api/subeler').send({ name: `Eşzamanlı Şube ${i}`, code: `EZ-${String(i).padStart(2, '0')}`, businessId: t.businesses.A, validFrom: '2026-12-01' })));
    const ok = res.filter((r) => r.status === 201);
    const rej = res.filter((r) => r.status === 422);
    expect(ok.length).toBe(1);
    expect(rej.length).toBe(N - 1);
    expect(rej.every((r) => r.body.code === 'QUOTA_EXCEEDED')).toBe(true);
    expect(await t.db.branch.count({ where: { tenantId: t.tenantId } })).toBe(before + 1);
    // Reddedilen isteklerin şube–işletme bağı da oluşmadı (yarım kayıt yok)
    expect(await t.db.branchAssignment.count({ where: { tenantId: t.tenantId } })).toBe(linksBefore + 1);
  });

  it(`şube: kota doluyken ${N} eşzamanlı isteğin hepsi reddedilir, kayıt sayısı değişmez`, async () => {
    const t = await freshTenant('k101b');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const before = await t.db.branch.count({ where: { tenantId: t.tenantId } });
    await setTenantPlan(t.db, t.slug, { maxBranches: String(before) });
    const res = await Promise.all(Array.from({ length: N }, (_, i) => y.post('/api/subeler').send({ name: `Dolu Kota ${i}`, code: `DK-${String(i).padStart(2, '0')}`, businessId: t.businesses.A, validFrom: '2026-12-01' })));
    expect(res.map((r) => r.status)).toEqual(Array(N).fill(422));
    expect(await t.db.branch.count({ where: { tenantId: t.tenantId } })).toBe(before);
  });

  it(`işletme ve kullanıcı: ${N} eşzamanlı istekte sınır aşılmaz`, async () => {
    const t = await freshTenant('k101c');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const biz = await t.db.business.count({ where: { tenantId: t.tenantId } });
    const users = await t.db.user.count({ where: { tenantId: t.tenantId, status: 'ACTIVE' } });
    await setTenantPlan(t.db, t.slug, { maxBusinesses: String(biz + 2), maxActiveUsers: String(users + 3) });
    const [b, u] = await Promise.all([
      Promise.all(Array.from({ length: N }, (_, i) => y.post('/api/isletmeler').send({ name: `Eşzamanlı İşletme ${i} (sentetik)`, shortName: `EZ${i}` }))),
      Promise.all(Array.from({ length: N }, (_, i) => y.post('/api/kullanicilar').send({ email: `ez${i}-${key().slice(0, 6)}@${t.slug}.test`, name: `Eşzamanlı ${i} (sentetik)`, role: 'FINANCE_STAFF', password: 'Dijitai-Demo-2026!', permissions: [], scopes: [{ businessId: t.businesses.A }] }))),
    ]);
    expect(b.filter((r) => r.status === 201).length).toBe(2);
    expect(u.filter((r) => r.status === 201).length).toBe(3);
    expect(await t.db.business.count({ where: { tenantId: t.tenantId } })).toBe(biz + 2);
    expect(await t.db.user.count({ where: { tenantId: t.tenantId, status: 'ACTIVE' } })).toBe(users + 3);
  });

  it(`pasif personeli etkinleştirme: ${N} eşzamanlı istekte yalnız boş yer kadarı etkinleşir`, async () => {
    const t = await freshTenant('k101d');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const pick = await t.db.employee.findMany({ where: { tenantId: t.tenantId, active: true }, select: { id: true }, take: N, orderBy: { id: 'asc' } });
    expect(pick.length).toBe(N);
    await t.db.employee.updateMany({ where: { id: { in: pick.map((p) => p.id) } }, data: { active: false } });
    const active = await t.db.employee.count({ where: { tenantId: t.tenantId, active: true } });
    await setTenantPlan(t.db, t.slug, { maxActiveEmployees: String(active + 2) });
    const res = await Promise.all(pick.map((p) => y.put(`/api/personel/${p.id}`).send({ active: true })));
    expect(res.filter((r) => r.status === 200).length).toBe(2);
    expect(res.filter((r) => r.status === 422 && r.body.code === 'QUOTA_EXCEEDED').length).toBe(N - 2);
    expect(await t.db.employee.count({ where: { tenantId: t.tenantId, active: true } })).toBe(active + 2);
  });

  it(`belge alanı: ${N} eşzamanlı yüklemede sınır aşılmaz, reddedilenler içerik bırakmaz ve başarısız yükleme olarak kaydedilir`, async () => {
    const t = await freshTenant('k101e');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!.id;
    const j = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '1250', accountId: bank, category: 'Temizlik' });
    expect(j.status).toBe(201);
    // 1 MB sınır, her dosya ~400 KB → en çok 2 dosya sığar
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '1' });
    const res = await Promise.all(Array.from({ length: N }, (_, i) => a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', PDF(i, 400), `dekont-${i}.pdf`)));
    expect(res.filter((r) => r.status === 201).length).toBe(2);
    expect(res.filter((r) => r.status === 422 && r.body.code === 'QUOTA_EXCEEDED').length).toBe(N - 2);
    expect(await t.db.document.count({ where: { tenantId: t.tenantId } })).toBe(2);
    expect(await t.db.documentContent.count({ where: { tenantId: t.tenantId } })).toBe(2);
    const failed = await t.db.auditLog.findMany({ where: { tenantId: t.tenantId, action: 'document.upload_failed' } });
    expect(failed.length).toBe(N - 2);
    expect(failed.every((f) => (f.data as { code: string }).code === 'QUOTA_EXCEEDED')).toBe(true);
    expect(JSON.stringify(failed.map((f) => f.data))).not.toContain('dekont-');
  });

  it('farklı müşteriler birbirini beklemez; aynı müşterinin isteği kilit bırakılana kadar bekler', async () => {
    const a = await freshTenant('k101f');
    const b = await freshTenant('k101g');
    await setTenantPlan(a.db, a.slug, { maxBranches: '100' });
    await setTenantPlan(b.db, b.slug, { maxBranches: '100' });
    const ya = await login(app, `yonetici@${a.slug}.test`);
    const yb = await login(app, `yonetici@${b.slug}.test`);
    const holder = new Client({ connectionString: OWNER_URL });
    await holder.connect();
    const HOLD = 1500;
    try {
      await holder.query('BEGIN');
      // A müşterisinin şube kota anahtarını tutan başka bir işlem
      await holder.query(`SELECT pg_advisory_xact_lock(hashtext('quota:' || $1::text), 2)`, [a.tenantId]);
      const t0 = Date.now();
      const pa = ya.post('/api/subeler').send({ name: 'A Bekleyen', code: 'AB-01', businessId: a.businesses.A, validFrom: '2026-12-01' }).then((r) => ({ r, ms: Date.now() - t0 }));
      const rb = await yb.post('/api/subeler').send({ name: 'B Serbest', code: 'BS-01', businessId: b.businesses.A, validFrom: '2026-12-01' });
      const bMs = Date.now() - t0;
      expect(rb.status).toBe(201);
      expect(bMs).toBeLessThan(HOLD);
      await new Promise((r) => setTimeout(r, HOLD - (Date.now() - t0)));
      await holder.query('COMMIT');
      const { r: ra, ms } = await pa;
      expect(ra.status).toBe(201);
      expect(ms).toBeGreaterThanOrEqual(HOLD - 50);
    } finally {
      await holder.end();
    }
  });

  it(`sınırsız müşteri: ${N} eşzamanlı isteğin hepsi kabul edilir ve kota kilidi alınmaz`, async () => {
    const t = await freshTenant('k101h');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const before = await t.db.branch.count({ where: { tenantId: t.tenantId } });
    const holder = new Client({ connectionString: OWNER_URL });
    await holder.connect();
    try {
      // Anahtar başka işlemde tutulsa bile sınırsız müşteri beklemez (kilit hiç istenmez)
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtext('quota:' || $1::text), 2)`, [t.tenantId]);
      const res = await Promise.all(Array.from({ length: N }, (_, i) => y.post('/api/subeler').send({ name: `Sınırsız ${i}`, code: `SN-${String(i).padStart(2, '0')}`, businessId: t.businesses.A, validFrom: '2026-12-01' })));
      expect(res.map((r) => r.status)).toEqual(Array(N).fill(201));
      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    expect(await t.db.branch.count({ where: { tenantId: t.tenantId } })).toBe(before + N);
  });
});
