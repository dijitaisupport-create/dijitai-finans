import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, makeApp } from './helpers';
import { DEMO_PASSWORD } from '../src/seed/seed';

/** Kalıcı parola deneme sayacı (güvenlik çalışması, Paket 10.2 sonrası) */
const CFG = { PASSWORD_FAIL_LIMIT: '5', PASSWORD_FAIL_WINDOW_MIN: '15' };

describe('Kalıcı parola deneme sayacı', () => {
  let t: Awaited<ReturnType<typeof freshTenant>>;
  const apps: NestExpressApplication[] = [];
  const app = async () => { const a = await makeApp(CFG); apps.push(a); return a; };
  const post = (a: NestExpressApplication, email: string, password: string, ip?: string) => {
    const r = request(a.getHttpServer()).post('/api/auth/giris');
    return (ip ? r.set('X-Forwarded-For', ip) : r).send({ email, password });
  };
  const fails = async (email: string, reason = 'PASSWORD_WRONG') => {
    const u = await t.db.user.findFirstOrThrow({ where: { email } });
    return t.db.loginEvent.count({ where: { userId: u.id, kind: 'LOGIN_FAIL', reason } });
  };

  beforeAll(async () => { t = await freshTenant('pw'); });
  afterAll(async () => { for (const a of apps) await a.close(); });

  it('API yeniden başlatılınca hatalar sıfırlanmaz; doğru parola da kilit süresince reddedilir', async () => {
    const email = `finans1@${t.slug}.test`;
    const a1 = await app();
    for (let i = 0; i < 5; i++) expect((await post(a1, email, 'yanlis-parola-1')).status).toBe(401);
    await a1.close(); apps.pop();
    const a2 = await app(); // yeni süreç: bellek sayacı boş
    const r = await post(a2, email, DEMO_PASSWORD);
    expect(r.status).toBe(429);
    expect(r.body.code).toBe('RATE_LIMIT');
    expect(JSON.stringify(r.body)).not.toMatch(/token|userId|tenantId/);
    expect(await fails(email)).toBe(5);
    expect(await fails(email, 'PASSWORD_LOCKED')).toBeGreaterThanOrEqual(1);
  });

  it('kilit geçicidir: pencere dolunca giriş açılır', async () => {
    const email = `finans1@${t.slug}.test`;
    const u = await t.db.user.findFirstOrThrow({ where: { email } });
    await t.db.loginEvent.updateMany({ where: { userId: u.id, kind: 'LOGIN_FAIL' }, data: { at: new Date(Date.now() - 16 * 60_000) } });
    const a = await app();
    expect((await post(a, email, DEMO_PASSWORD)).status).toBe(200);
  });

  it('eşzamanlı 20 hatalı deneme sınırı aşamaz', async () => {
    const email = `finans2@${t.slug}.test`;
    const a = await app();
    const rs = await Promise.all(Array.from({ length: 20 }, () => post(a, email, 'yanlis-parola-2')));
    const codes = rs.map((r) => r.status);
    expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(5);
    expect(codes.every((c) => c === 401 || c === 429)).toBe(true);
    expect(await fails(email)).toBe(5);
  });

  it('aynı internetteki başka kişi engellenmez', async () => {
    const a = await app();
    expect((await post(a, `yonetici@${t.slug}.test`, DEMO_PASSWORD)).status).toBe(200);
  });

  it('başarılı giriş pencereyi sıfırlar', async () => {
    const email = `patron@${t.slug}.test`;
    const a = await app();
    for (let i = 0; i < 4; i++) expect((await post(a, email, 'yanlis-parola-3')).status).toBe(401);
    expect((await post(a, email, DEMO_PASSWORD)).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await post(a, email, 'yanlis-parola-3')).status).toBe(401);
    expect((await post(a, email, DEMO_PASSWORD)).status).toBe(200);
  });

  it('bilinen ve bilinmeyen hesap aynı yanıtları alır', async () => {
    const a = await app();
    const known = `finans1@${t.slug}.test`;
    const unknown = `yok-${t.slug}@ornek.test`;
    const k1 = await post(a, known, 'yanlis'); const u1 = await post(a, unknown, 'yanlis');
    expect([k1.status, k1.body.code, k1.body.message]).toEqual([u1.status, u1.body.code, u1.body.message]);
    for (let i = 0; i < 6; i++) { await post(a, known, 'yanlis'); await post(a, unknown, 'yanlis'); }
    const k2 = await post(a, known, 'yanlis'); const u2 = await post(a, unknown, 'yanlis');
    expect(k2.status).toBe(429); expect(u2.status).toBe(429);
    expect(k2.body.code).toBe(u2.body.code);
    expect(Object.keys(k2.body).sort()).toEqual(Object.keys(u2.body).sort());
  });

  it('varsayılan sınır (15 dakikada 10): farklı IP adreslerinden gelen denemeler toplanır', async () => {
    const a = await makeApp(); apps.push(a); // PASSWORD_FAIL_LIMIT=10, PASSWORD_FAIL_WINDOW_MIN=15
    const email = `finans1@${t.slug}.test`;
    const u = await t.db.user.findFirstOrThrow({ where: { email } });
    await t.db.loginEvent.deleteMany({ where: { userId: u.id } });
    for (let i = 0; i < 10; i++) expect((await post(a, email, 'yanlis', `203.0.113.${i + 1}`)).status).toBe(401);
    const r = await post(a, email, DEMO_PASSWORD, '198.51.100.7'); // hiç denemesi olmayan yeni IP, doğru parola
    expect(r.status).toBe(429);
    expect(await fails(email)).toBe(10);
  });

  it('aynı IP + hesap için hızlı koruma (5 dakikada 5) korunur, başka IP bundan etkilenmez', async () => {
    const a = await makeApp(); apps.push(a);
    const email = `finans2@${t.slug}.test`;
    const u = await t.db.user.findFirstOrThrow({ where: { email } });
    await t.db.loginEvent.deleteMany({ where: { userId: u.id } });
    for (let i = 0; i < 5; i++) expect((await post(a, email, 'yanlis', '203.0.113.50')).status).toBe(401);
    expect((await post(a, email, DEMO_PASSWORD, '203.0.113.50')).status).toBe(429);
    expect((await post(a, email, DEMO_PASSWORD, '203.0.113.51')).status).toBe(200);
  });

  it('kötüye kullanım: kilitlenen hesap başka hesapları etkilemez; başka yöntemle başarılı giriş kilidi kaldırır', async () => {
    const a = await makeApp(); apps.push(a);
    const victim = `finans1@${t.slug}.test`;
    const u = await t.db.user.findFirstOrThrow({ where: { email: victim } });
    await t.db.loginEvent.deleteMany({ where: { userId: u.id } });
    for (let i = 0; i < 10; i++) await post(a, victim, 'yanlis', `192.0.2.${i + 1}`);
    expect((await post(a, victim, DEMO_PASSWORD, '192.0.2.200')).status).toBe(429);
    expect((await post(a, `finans2@${t.slug}.test`, DEMO_PASSWORD, '192.0.2.1')).status).toBe(200); // saldırgan IP'sinden başka hesap
    // Kişi geçiş anahtarı veya kartla girdiğinde (LOGIN_OK hareketi) eski hatalar sayılmaz
    await t.db.loginEvent.create({ data: { tenantId: u.tenantId, userId: u.id, kind: 'LOGIN_OK', method: 'PASSKEY' } });
    expect((await post(a, victim, DEMO_PASSWORD, '192.0.2.201')).status).toBe(200);
  });

  it('yeniden başlatmada kilit sürer, doğru parola kilitte belirteç veya çerez döndürmez', async () => {
    const email = `patron@${t.slug}.test`;
    const u = await t.db.user.findFirstOrThrow({ where: { email } });
    await t.db.loginEvent.deleteMany({ where: { userId: u.id } });
    const a1 = await makeApp(); apps.push(a1);
    for (let i = 0; i < 10; i++) await post(a1, email, 'yanlis', `198.18.0.${i + 1}`);
    const a2 = await makeApp(); apps.push(a2);
    const r = await post(a2, email, DEMO_PASSWORD, '198.18.1.1');
    expect(r.status).toBe(429);
    expect(r.headers['set-cookie']).toBeUndefined();
  });
});
