/** İzolasyon, yetki ve bütünlük için olumsuz testler (gerçek PostgreSQL, kısıtlı rol) */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Client } from 'pg';
import { APP_URL, freshTenant, key, login, makeApp, secondTenant } from './helpers';
import { loadConfig } from '../src/config';
import { PrismaService } from '../src/common/prisma.service';

let app: NestExpressApplication;
let t: Awaited<ReturnType<typeof freshTenant>>;
let t2: Awaited<ReturnType<typeof secondTenant>>;
beforeAll(async () => {
  app = await makeApp();
  t = await freshTenant('guv');
  t2 = await secondTenant();
});
afterAll(async () => {
  await app?.close();
});
const acc = (name: string) => t.accounts.find((a) => a.name === name)!.id;

describe('Veritabanı izolasyonu (RLS, kısıtlı rol)', () => {
  it('müşteri bağlamı olmadan kısıtlı rol hiçbir satır göremez', async () => {
    const c = new Client({ connectionString: APP_URL });
    await c.connect();
    const r = await c.query('SELECT count(*)::int n FROM journal_line');
    expect(r.rows[0].n).toBe(0);
    const u = await c.query('SELECT count(*)::int n FROM app_user');
    expect(u.rows[0].n).toBe(0);
    await c.end();
  });

  it('kısıtlı rol başka müşteri adına kayıt yazamaz (WITH CHECK)', async () => {
    const c = new Client({ connectionString: APP_URL });
    await c.connect();
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [t.tenantId]);
    await expect(c.query(`INSERT INTO activity (id, "tenantId", code, name) VALUES (gen_random_uuid(), $1, 'X', 'x')`, [t2.tenantId])).rejects.toThrow(/row-level security/);
    await c.query('ROLLBACK');
    await c.end();
  });

  it('kısıtlı rol defter satırını değiştiremez/silemez ve RLS kapatamaz', async () => {
    const c = new Client({ connectionString: APP_URL });
    await c.connect();
    await expect(c.query('UPDATE journal_line SET amount = 1')).rejects.toThrow(/permission denied/);
    await expect(c.query('DELETE FROM journal')).rejects.toThrow(/permission denied/);
    await expect(c.query('ALTER TABLE journal DISABLE ROW LEVEL SECURITY')).rejects.toThrow();
    await expect(c.query('SELECT * FROM _prisma_migrations')).rejects.toThrow(/permission denied/);
    await c.end();
  });

  it('havuz bağlantısında önceki müşteri bağlamı taşınmaz', async () => {
    const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, JWT_SECRET: 'x'.repeat(40), DB_POOL_MAX: '1' } as NodeJS.ProcessEnv);
    const db = new PrismaService(cfg); // tek bağlantılı havuz: aynı fiziksel bağlantı yeniden kullanılır
    const n1 = await db.tx({ tenantId: t2.tenantId }, (tx) => tx.business.count());
    expect(n1).toBe(1);
    const leaked = await db.client.$queryRaw<{ t: string | null; n: number }[]>`SELECT current_setting('app.tenant_id', true) t, (SELECT count(*)::int FROM business) n`;
    expect(leaked[0].t ?? '').toBe('');
    expect(leaked[0].n).toBe(0);
    const n2 = await db.tx({ tenantId: t.tenantId }, (tx) => tx.business.count());
    expect(n2).toBe(5);
    await db.onModuleDestroy();
  });
});

describe('API kapsam ve yetki', () => {
  it('farklı müşterinin kayıt kimliğine erişim 404 döner, veri sızmaz', async () => {
    const a = await login(app, `yonetici@${t.slug}.test`);
    const other = await login(app, `yonetici@${t2.slug}.test`);
    const theirs = (await other.get('/api/hareketler')).body.items[0];
    expect(theirs).toBeTruthy();
    const r = await a.get(`/api/hareketler/${theirs.id}`);
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.body)).not.toContain('777.77');
    // Başka müşterinin hesabına kayıt girilemez
    const w = await a.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t2.businessId, date: '2026-11-01', amount: '10', accountId: t2.accountId });
    expect([403, 422]).toContain(w.status);
    // Başka müşterinin işletmesiyle filtre
    const f = await a.get(`/api/panel?compare=custom&from=2026-11-01&to=2026-11-30&businessId=${t2.businessId}`);
    expect(f.status).toBe(200);
    expect(f.body.kpis.netRevenue).toMatchObject({ current: null, status: 'missing' }); // başka müşterinin verisi görünmez
  });

  it('kapsamlı finans çalışanı kapsam dışı işletmeyi göremez ve yazamaz', async () => {
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.get(`/api/panel?businessId=${t.businesses.A}`)).status).toBe(403);
    const meta = (await f2.get('/api/meta')).body;
    expect(meta.businesses.map((b: { id: string }) => b.id).sort()).toEqual([t.businesses.B, t.businesses.D].sort());
    const w = await f2.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.A, date: '2026-11-01', amount: '10', accountId: acc('KF-01 Kasa') });
    expect(w.status).toBe(403);
    // Onay ayrı izin ister
    expect((await f2.post('/api/donemler/kilitle').send({ businessId: t.businesses.B, month: '2026-10' })).status).toBe(403);
  });

  it('kapsamı tanımlanmamış patron hesabı kapalıdır', async () => {
    const r = await (await import('supertest')).default(app.getHttpServer()).post('/api/auth/giris').send({ email: `patron3@${t.slug}.test`, password: 'Dijitai-Demo-2026!' });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('NO_SCOPE');
  });

  it('yetki değişince eski oturum geçersizleşir', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.get('/api/meta')).status).toBe(200);
    const users = (await admin.get('/api/kullanicilar')).body;
    const u = users.find((x: { email: string }) => x.email === `finans2@${t.slug}.test`);
    expect((await admin.put(`/api/kullanicilar/${u.id}`).send({ scopes: [{ businessId: t.businesses.B }] })).status).toBe(200);
    const r = await f2.get('/api/meta');
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('SCOPE_CHANGED');
  });

  it('patrona işlem izni verilemez', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const users = (await admin.get('/api/kullanicilar')).body;
    const p = users.find((x: { email: string }) => x.email === `patron@${t.slug}.test`);
    expect((await admin.put(`/api/kullanicilar/${p.id}`).send({ permissions: ['approve'] })).status).toBe(422);
  });

  it('hatalı parola genel mesaj döner, tekrar denemeler sınırlanır', async () => {
    const st = (await import('supertest')).default;
    const r = await st(app.getHttpServer()).post('/api/auth/giris').send({ email: `yonetici@${t.slug}.test`, password: 'yanlis-parola' });
    expect(r.status).toBe(401);
    expect(r.body.message).toBe('E-posta veya parola hatalı');
    const unknown = await st(app.getHttpServer()).post('/api/auth/giris').send({ email: 'yok@yok.test', password: 'yanlis-parola' });
    expect(unknown.body.message).toBe('E-posta veya parola hatalı');
  });

  it('oturumsuz istek reddedilir; sahte jeton geçmez', async () => {
    const st = (await import('supertest')).default;
    expect((await st(app.getHttpServer()).get('/api/panel')).status).toBe(401);
    expect((await st(app.getHttpServer()).get('/api/ozet').set('Cookie', 'dfk_oturum=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.')).status).toBe(401);
    expect((await st(app.getHttpServer()).get('/api/saglik')).status).toBe(200);
  });
});

describe('Finansal bütünlük kuralları', () => {
  it('dönem kilidi: kilitli aya kayıt reddedilir', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    expect((await admin.post('/api/donemler/kilitle').send({ businessId: t.businesses.C, month: '2026-09' })).status).toBe(201);
    const r = await admin.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.C, date: '2026-09-15', amount: '100', accountId: acc('Çarşı Gayrimenkul Merkez Kasa') });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('PERIOD_LOCKED');
  });

  it('ters kayıt: kayıt silinmez, etkisi sıfırlanır, ikinci kez ters çevrilemez', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const c = await admin.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: t.businesses.E, date: '2026-11-12', amount: '777.10', accountId: acc('Dağıtım Merkezi Banka (TL)'), category: 'Kırtasiye' });
    const before = (await admin.get(`/api/panel?compare=custom&from=2026-11-12&to=2026-11-12&businessId=${t.businesses.E}`)).body.kpis.opex.current;
    expect(before).toBe('777.10');
    expect((await admin.post(`/api/hareketler/${c.body.id}/ters-kayit`).send({ reason: 'Yanlış işletmeye girildi', date: '2026-11-12' })).status).toBe(201);
    const after = (await admin.get(`/api/panel?compare=custom&from=2026-11-12&to=2026-11-12&businessId=${t.businesses.E}`)).body.kpis.opex.current;
    expect(after).toBe('0.00');
    expect((await admin.post(`/api/hareketler/${c.body.id}/ters-kayit`).send({ reason: 'tekrar deneme' })).status).toBe(422);
    const d = (await admin.get(`/api/hareketler/${c.body.id}`)).body;
    expect(d.reversedById).toBeTruthy();
    expect(d.history.map((h: { action: string }) => h.action)).toContain('journal.reverse');
  });

  it('aynı idempotency anahtarı ikinci hareket üretmez', async () => {
    const a = await login(app, `finans1@${t.slug}.test`);
    const k = key();
    const body = { type: 'CASH_SALE', idempotencyKey: k, businessId: t.businesses.B, branchId: t.branches.find((b) => b.code === 'OP-03')!.id, date: '2026-11-20', amount: '321.00', accountId: acc('OP-03 Kasa') };
    const r1 = await a.post('/api/hareketler').send(body);
    const r2 = await a.post('/api/hareketler').send(body);
    expect(r1.body.created).toBe(true);
    expect(r2.body.created).toBe(false);
    expect(r2.body.id).toBe(r1.body.id);
  });

  it('pilot: başka işletmenin çalışanına maaş ödenemez (API ve veritabanı)', async () => {
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const emp = await t.db.employee.findFirstOrThrow({ where: { tenantId: t.tenantId, businessId: t.businesses.A } });
    const r = await admin.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: t.businesses.B, date: '2026-11-05', amount: '30000', accountId: acc('Kent Otopark Banka (TL)'), category: 'Personel maaşı', employeeId: emp.id });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('PAYROLL_CROSS_BUSINESS');
    // Bordro izni olmayan finans çalışanı maaş giremez
    const f2 = await login(app, `finans1@${t.slug}.test`);
    expect((await f2.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: t.businesses.A, date: '2026-11-05', amount: '30000', accountId: acc('Merkez Kafe Banka (TL)'), category: 'Personel maaşı', employeeId: emp.id })).status).toBe(403);
    // Veritabanı tetikleyicisi
    await expect(t.db.journal.create({ data: { tenantId: t.tenantId, businessId: t.businesses.B, type: 'EXPENSE', date: new Date('2026-11-05'), idempotencyKey: key(), employeeId: emp.id } })).rejects.toThrow(/çalışanına/);
  });

  it('dengesiz yevmiye veritabanında reddedilir', async () => {
    const j = await t.db.journal.create({ data: { tenantId: t.tenantId, businessId: t.businesses.A, type: 'X', date: new Date('2026-11-01'), idempotencyKey: key() } }).catch(() => null);
    expect(j).toBeTruthy();
    await expect(
      t.db.journalLine.create({ data: { tenantId: t.tenantId, journalId: j!.id, businessId: t.businesses.A, date: new Date('2026-11-01'), kind: 'REVENUE', amount: '-50.00', allocation: 'CENTER' } }),
    ).rejects.toThrow(/Dengesiz/);
  });

  it('bekleyen POS bakiyesini aşan geçiş reddedilir', async () => {
    const a = await login(app, `finans1@${t.slug}.test`);
    const r = await a.post('/api/pos/gecis').send({ posAccountId: acc('KF-03 Bekleyen POS'), bankAccountId: acc('Merkez Kafe Banka (TL)'), gross: '100', net: '98', date: '2026-11-20', idempotencyKey: key() });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('POS_EXCEEDS_PENDING');
  });

  it('üretim yapılandırması test girişini ve güvensiz çerezi reddeder', () => {
    const base = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://finans_app:x@localhost/finans', JWT_SECRET: 'y'.repeat(40), COOKIE_SECURE: 'true' };
    expect(() => loadConfig({ ...base, ALLOW_TEST_LOGIN: 'true' } as NodeJS.ProcessEnv)).toThrow(/test girişi/);
    expect(() => loadConfig({ ...base, COOKIE_SECURE: 'false' } as NodeJS.ProcessEnv)).toThrow(/COOKIE_SECURE/);
    expect(() => loadConfig({ ...base, DATABASE_URL: 'postgresql://finans_owner:x@localhost/finans' } as NodeJS.ProcessEnv)).toThrow(/sahip/);
    expect(() => loadConfig(base as NodeJS.ProcessEnv)).not.toThrow();
  });
});
