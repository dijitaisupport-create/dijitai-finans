import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp } from './helpers';
import { AllExceptionsFilter } from '../src/common/errors';

/**
 * Paket 10 — tüm API uçlarının otomatik yetki ve müşteri ayrımı taraması.
 *
 * Uç listesi uygulamanın kendi yönlendiricisinden okunur; yeni eklenen her uç kendiliğinden taramaya girer.
 * - Oturumsuz erişime açık uçlar açık bir listeyle karşılaştırılır: listede olmayan herkese açık uç testi düşürür.
 * - Patron ve şube personeli için başarılı yanıt veren uçlar açık listelerle karşılaştırılır.
 * - Hiçbir rol hiçbir uçta 5xx almaz.
 * - A müşterisinin merkez yöneticisi, B müşterisinin her tablodaki kayıt kimliğini her parametreli uca gönderir:
 *   başarılı yanıt B'nin kimliğini veya müşteri kimliğini içermez ve B'nin hiçbir tablosunda satır sayısı değişmez.
 * Yalnız test veritabanı (finans_test) kullanılır.
 */

type Agent = ReturnType<typeof request.agent>;
interface Route { m: 'get' | 'post' | 'put' | 'patch' | 'delete'; p: string }

/** Oturumu kapatan/kilitleyen uçlar oturumlu taramada atlanır (oturum sonraki istekleri etkilemesin) */
const SESSION_ENDERS = ['/api/auth/cikis', '/api/auth/cihaz/birak', '/api/auth/kilitle'];

/** Oturumsuz erişilebilen uçlar. Hepsi kendi içinde kimlik/cihaz/anahtar doğrular. Yeni ekleme gözden geçirilmeden yapılmaz. */
const PUBLIC = new Set([
  'GET /api/saglik',
  'POST /api/auth/giris',
  'GET /api/auth/cihaz',
  'POST /api/auth/cihaz/eslestir',
  'POST /api/auth/cihaz/birak',
  'POST /api/auth/cikis',
  'POST /api/auth/kart/okut',
  'POST /api/auth/kart/dogrula',
  'POST /api/auth/kart/vazgec',
  'POST /api/auth/kart/anahtar',
  'POST /api/auth/kart/anahtar/giris',
  'POST /api/auth/gecis-anahtari/secenekler',
  'POST /api/auth/gecis-anahtari/giris',
  'GET /api/auth/sube-baglantisi/:token',
  'GET /api/auth/davet/:token',
  'POST /api/auth/davet/:token',
  // Şube terminali: kayıtlı terminal cihazının imzası ve kart + PIN ile doğrulanır
  'POST /api/terminal/teslimat/kimlik',
  'POST /api/terminal/teslimat/bul',
  'POST /api/terminal/teslimat/:id/kabul',
  // Adisyon sunucusu: şube sınırlı entegrasyon anahtarı + kart + PIN (oturum açmaz)
  'POST /api/entegrasyon/adisyon/pass/dogrula',
  'GET /api/entegrasyon/adisyon/personel',
]);

/** Patronun başarılı yanıt alabildiği uçlar: yalnız kendi hesabı ve özet */
const PATRON_OK = new Set([
  'GET /api/saglik',
  'GET /api/auth/cihaz',
  'GET /api/auth/ben',
  'POST /api/auth/gecis-anahtari/secenekler',
  'POST /api/auth/gecis-anahtari/kayit-secenekleri',
  'GET /api/auth/gecis-anahtarlari',
  'GET /api/ozet',
  'GET /api/ozet/plan',
]);

/** Şube personelinin (yönetici izni yok) başarılı yanıt alabildiği uçlar */
const SUBE_OK = new Set([
  'GET /api/saglik',
  'GET /api/auth/cihaz',
  'GET /api/auth/ben',
  'GET /api/auth/kartim',
  'POST /api/auth/gecis-anahtari/secenekler',
  'GET /api/auth/gecis-anahtarlari',
  'GET /api/sube/durum',
  'GET /api/sube/gun-sonlarim',
  'GET /api/sube/taslaklar',
  'GET /api/sube/vardiyam',
  'GET /api/benim/panel',
  'GET /api/benim/yetkiler',
]);

const FAKE = '00000000-0000-4000-8000-000000000000';
const key = (r: Route) => `${r.m.toUpperCase()} ${r.p}`;
const fill = (p: string, id: string) => p.replace(/:[A-Za-z]+/g, id);

let app: NestExpressApplication;
let routes: Route[];

beforeAll(async () => {
  app = await makeApp();
  const inst = app.getHttpAdapter().getInstance();
  routes = [];
  for (const l of (inst.router ?? inst._router).stack as { route?: { path: string; methods: Record<string, boolean> } }[]) {
    if (!l.route) continue;
    for (const m of Object.keys(l.route.methods)) routes.push({ m: m as Route['m'], p: l.route.path });
  }
}, 120000);
afterAll(async () => app?.close());

async function sweep(agent: Agent, list: Route[]) {
  const out: { r: Route; status: number }[] = [];
  for (const r of list) {
    const res = await agent[r.m](fill(r.p, FAKE)).send({});
    out.push({ r, status: res.status });
  }
  return out;
}

describe('Paket 10 — uç taraması', () => {
  it('uç listesi okunur ve tüm uçlar /api altındadır', () => {
    expect(routes.length).toBeGreaterThan(400);
    expect(routes.filter((r) => !r.p.startsWith('/api/'))).toEqual([]);
  });

  it('oturumsuz erişim: yalnız gözden geçirilmiş uçlar açık, diğer her uç 401; hiçbir uç 5xx vermez', async () => {
    const res = await sweep(request.agent(app.getHttpServer()), routes);
    expect(res.filter((x) => x.status >= 500).map((x) => `${key(x.r)} ${x.status}`)).toEqual([]);
    const open = res.filter((x) => x.status !== 401).map((x) => key(x.r));
    expect(open.filter((k) => !PUBLIC.has(k))).toEqual([]);
    // Listede olup artık var olmayan uç kalmasın
    const all = new Set(routes.map(key));
    expect([...PUBLIC].filter((k) => !all.has(k))).toEqual([]);
  }, 300000);

  it('patron ve şube personeli: başarılı yanıt yalnız izinli uçlarda; diğerleri 4xx; hiçbir uç 5xx vermez', async () => {
    const A = await freshTenant('u10');
    const adm = (await A.db.user.findFirst({ where: { tenantId: A.tenantId, role: 'CENTER_ADMIN' } }))!;
    await A.db.user.create({ data: { tenantId: A.tenantId, email: `sube@${A.slug}.test`, name: 'Şube Personeli (sentetik)', role: 'BRANCH_STAFF', passwordHash: adm.passwordHash, permissions: [], scopes: { create: [{ branchId: A.branches[0].id }] } } });
    const list = routes.filter((r) => !SESSION_ENDERS.includes(r.p));
    for (const [who, allowed] of [['patron', PATRON_OK], ['sube', SUBE_OK]] as const) {
      const agent = await login(app, `${who}@${A.slug}.test`);
      const res = await sweep(agent, list);
      expect(res.filter((x) => x.status >= 500).map((x) => `${who} ${key(x.r)} ${x.status}`)).toEqual([]);
      // Oturum tarama boyunca açık kaldı (aksi halde 401'ler sonucu gizler)
      expect(res.filter((x) => x.status === 401 && !PUBLIC.has(key(x.r)) && !['GET /api/auth/kartim', 'POST /api/auth/kart/pin', 'POST /api/terminal/sinama', 'POST /api/auth/cihaz/sinama', 'POST /api/entegrasyon/holy-cup-master/gun-cirosu'].includes(key(x.r))).map((x) => `${who} ${key(x.r)}`)).toEqual([]);
      const ok = res.filter((x) => x.status >= 200 && x.status < 300).map((x) => key(x.r));
      expect(ok.filter((k) => !allowed.has(k)), `${who} için izinsiz başarılı yanıt`).toEqual([]);
    }
  }, 600000);

  it('müşteri ayrımı: A yöneticisi B müşterisinin hiçbir kaydını okuyamaz/değiştiremez; B satır sayıları değişmez', async () => {
    const A = await freshTenant('u10a');
    const B = await freshTenant('u10b');
    const db = A.db;
    // B'nin her tablosundan bir kayıt kimliği (tenantId + id sütunu olan tablolar)
    const tables = await db.$queryRawUnsafe<{ t: string }[]>(
      `SELECT c.table_name AS t FROM information_schema.columns c
         JOIN information_schema.columns i ON i.table_name = c.table_name AND i.table_schema = c.table_schema AND i.column_name = 'id' AND i.data_type = 'uuid'
        WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' ORDER BY 1`,
    );
    const probes: string[] = [];
    const countsBefore: Record<string, number> = {};
    for (const { t } of tables) {
      const rows = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text AS id FROM "${t}" WHERE "tenantId" = $1::uuid LIMIT 1`, B.tenantId);
      if (rows[0]) probes.push(rows[0].id);
      const c = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}" WHERE "tenantId" = $1::uuid`, B.tenantId);
      countsBefore[t] = Number(c[0].n);
    }
    expect(probes.length).toBeGreaterThan(15);
    const agent = await login(app, `yonetici@${A.slug}.test`);
    const paramRoutes = routes.filter((r) => r.p.includes(':') && !SESSION_ENDERS.includes(r.p));
    const leaks: string[] = [];
    const errors: string[] = [];
    for (const r of paramRoutes) {
      for (const id of probes) {
        const res = await agent[r.m](fill(r.p, id)).send({});
        if (res.status >= 500) errors.push(`${key(r)} ${res.status}`);
        if (res.status >= 200 && res.status < 300) {
          const body = JSON.stringify(res.body ?? res.text ?? '');
          if (body.includes(id) || body.includes(B.tenantId)) leaks.push(`${key(r)} → ${id}`);
        }
      }
    }
    expect(errors).toEqual([]);
    expect(leaks).toEqual([]);
    for (const { t } of tables) {
      const c = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}" WHERE "tenantId" = $1::uuid`, B.tenantId);
      expect(Number(c[0].n), `B tablosu ${t}`).toBe(countsBefore[t]);
    }
  }, 900000);

  it('güncellenecek kayıt bulunamazsa (Prisma P2025, ör. RLS gizledi) yanıt 500 değil 404', () => {
    let status = 0;
    let body: unknown;
    const res = { status: (n: number) => { status = n; return { json: (b: unknown) => { body = b; } }; } };
    const host = { switchToHttp: () => ({ getResponse: () => res }) };
    new AllExceptionsFilter().catch(Object.assign(new Error('No record was found for an update.'), { code: 'P2025' }), host as never);
    expect(status).toBe(404);
    expect(body).toMatchObject({ code: 'NOT_FOUND' });
  });
});
