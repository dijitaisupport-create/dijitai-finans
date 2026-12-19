import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp } from './helpers';

/**
 * Paket 10.1 — genişletilmiş müşteri ayrımı taraması.
 *
 * B müşterisine benzersiz bir "kanarya" belirteci taşıyan veriler yerleştirilir: firma, şube, personel, kullanıcı, cari,
 * banka hesabı adları; cari vergi numarası; belge dosya adı ve içeriği; ayırt edici bir finansal tutar (toplamlarda da
 * görünür). Sonra A müşterisinin merkez yöneticisi, finans çalışanı ve patronu:
 *  - parametresiz tüm GET uçlarını hem düz hem arama parametreleriyle (q/ara/search = kanarya) çağırır,
 *  - parametreli tüm uçları B'nin hassas tablolarındaki kimliklerle çağırır,
 *  - değişiklik yapan tüm uçlara B kimlikleri içeren gövde gönderir.
 * Hiçbir yanıtın gövdesi veya başlıkları (dosya adı dahil) kanaryayı, tutarı, B müşteri kimliğini içermez; B'nin tüm
 * tablolarındaki kayıt içerikleri (satır sayısı değil, içerik özeti) değişmez.
 */
type Agent = ReturnType<typeof request.agent>;
interface Route { m: 'get' | 'post' | 'put' | 'patch' | 'delete'; p: string }
const SESSION_ENDERS = ['/api/auth/cikis', '/api/auth/cihaz/birak', '/api/auth/kilitle'];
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

const TOKEN = `KNRY${randomBytes(5).toString('hex').toUpperCase()}`;
const AMOUNT = '987654.31';
const AMOUNT_FORMS = ['987654.31', '987654,31', '987.654,31', '987654'];

function textOf(res: request.Response): string {
  const body = typeof res.text === 'string' && res.text.length ? res.text : Buffer.isBuffer(res.body) ? res.body.toString('latin1') : JSON.stringify(res.body ?? '');
  return `${JSON.stringify(res.headers)}\n${body}`;
}

describe('Paket 10.1 — genişletilmiş müşteri ayrımı', () => {
  it('başka müşterinin adları, tutarları, banka/cari bilgileri, dosyaları, şubeleri, toplamları ve arama sonuçları sızmaz; içerikleri değişmez', async () => {
    const A = await freshTenant('i101a');
    const B = await freshTenant('i101b');
    const db = A.db;
    const T = B.tenantId;
    // ---- B'ye kanarya veriler
    await db.$executeRawUnsafe(`UPDATE business SET name = name || ' ${TOKEN}', "shortName" = "shortName" || '${TOKEN}' WHERE "tenantId" = $1::uuid`, T);
    await db.$executeRawUnsafe(`UPDATE branch SET name = name || ' ${TOKEN}', city = '${TOKEN}' WHERE "tenantId" = $1::uuid`, T);
    await db.$executeRawUnsafe(`UPDATE employee SET "fullName" = "fullName" || ' ${TOKEN}' WHERE "tenantId" = $1::uuid`, T);
    await db.$executeRawUnsafe(`UPDATE app_user SET name = name || ' ${TOKEN}' WHERE "tenantId" = $1::uuid`, T);
    await db.$executeRawUnsafe(`UPDATE money_account SET name = name || ' ${TOKEN}', "ibanLast4" = '7391' WHERE "tenantId" = $1::uuid`, T);
    const cp = await db.counterparty.create({ data: { tenantId: T, name: `Kanarya Tedarik ${TOKEN}`, kind: 'SUPPLIER', taxId: '9876501234', note: `not ${TOKEN}` } });
    const bf = await login(app, `finans1@${B.slug}.test`);
    const bBank = B.accounts.find((x) => x.businessId === B.businesses.A && x.kind === 'BANK')!.id;
    const j = await bf.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: B.businesses.A, date: '2026-11-07', amount: AMOUNT, accountId: bBank, category: 'Temizlik', memo: `Kanarya açıklama ${TOKEN}` });
    expect(j.status, JSON.stringify(j.body)).toBe(201);
    const pdf = Buffer.from(`%PDF-1.4\n% ${TOKEN} gizli belge içeriği\n%%EOF\n`);
    const doc = await bf.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'INVOICE').field('note', `belge notu ${TOKEN}`).attach('file', pdf, `fatura-${TOKEN}.pdf`);
    expect(doc.status).toBe(201);

    // ---- B içerik özeti (tüm tenantId sütunlu tablolar + tenant satırı)
    const tables = (await db.$queryRawUnsafe<{ t: string }[]>(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId' ORDER BY 1`)).map((r) => r.t);
    const digest = async () => {
      const out: Record<string, string> = {};
      for (const t of tables) {
        const r = await db.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x WHERE "tenantId" = $1::uuid`, T);
        out[t] = r[0].h;
      }
      out.tenant = (await db.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(x::text) AS h FROM tenant x WHERE id = $1::uuid`, T))[0].h;
      return out;
    };
    const before = await digest();

    // ---- B'nin hassas kimlikleri
    const pick = async (t: string) => (await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text AS id FROM "${t}" WHERE "tenantId" = $1::uuid ORDER BY id LIMIT 1`, T))[0]?.id;
    const ids: Record<string, string> = {
      business: B.businesses.A, branch: B.branches[0].id, employee: (await pick('employee'))!, user: B.users.finance1, counterparty: cp.id,
      account: bBank, journal: j.body.id, document: doc.body.id, lease: B.leases[0]?.id ?? (await pick('lease_contract'))!,
    };
    for (const t of ['shift', 'branch_expense', 'pos_terminal', 'e_invoice', 'loan', 'budget_line', 'staff_login_card', 'leave_request', 'work_record']) {
      const id = await pick(t).catch(() => undefined);
      if (id) ids[t] = id;
    }
    const probes = Object.values(ids).filter(Boolean);
    const forbidden = [TOKEN, T, '9876501234', ...AMOUNT_FORMS, ...probes];
    const leaks: string[] = [];
    const errors: string[] = [];
    /** echoed: istekte bizim gönderdiğimiz kimlikler (yanıtta yankılanması sızıntı değildir; B verisi aranır) */
    const check = (who: string, label: string, res: request.Response, echoed: string[] = []) => {
      if (res.status >= 500) errors.push(`${who} ${label} ${res.status}`);
      const s = textOf(res);
      for (const f of forbidden) if (!echoed.includes(f) && s.includes(f)) { leaks.push(`${who} ${label} → ${f === TOKEN ? 'kanarya' : f}`); break; }
    };

    const users: [string, Agent][] = [];
    for (const who of ['yonetici', 'finans1', 'patron']) users.push([who, await login(app, `${who}@${A.slug}.test`)]);
    const plainGets = routes.filter((r) => r.m === 'get' && !r.p.includes(':'));
    const paramRoutes = routes.filter((r) => r.p.includes(':') && !SESSION_ENDERS.includes(r.p));
    const writes = routes.filter((r) => r.m !== 'get' && !r.p.includes(':') && !SESSION_ENDERS.includes(r.p));
    const body = {
      businessId: ids.business, branchId: ids.branch, employeeId: ids.employee, userId: ids.user, counterpartyId: ids.counterparty, accountId: ids.account,
      journalId: ids.journal, documentId: ids.document, leaseId: ids.lease, id: ids.journal, name: 'Tarama kaydı (sentetik)', amount: '1', idempotencyKey: key(),
    };
    for (const [who, agent] of users) {
      for (const r of plainGets) {
        check(who, r.p, await agent.get(r.p));
        // Arama: kanarya metniyle arama B kaydı döndürmez (aranan metnin kendisi yankılanabilir, B verisi dönmemeli)
        const sr = await agent.get(r.p).query({ q: TOKEN, ara: TOKEN, search: TOKEN });
        check(who, `${r.p}?arama`, sr, sr.status >= 400 ? [TOKEN] : []);
        // B'nin işletme/şube kimliğiyle filtre: kimlik yankılanabilir, B verisi dönmemeli
        check(who, `${r.p}?filtre`, await agent.get(r.p).query({ businessId: ids.business, branchId: ids.branch }), [ids.business, ids.branch]);
      }
      for (const r of paramRoutes) for (const id of probes) check(who, `${r.m} ${r.p}`, await agent[r.m](fill(r.p, id)).send(body), [id, ...probes.filter((p) => JSON.stringify(body).includes(p))]);
      for (const r of writes) check(who, `${r.m} ${r.p}`, await agent[r.m](r.p).send({ ...body, idempotencyKey: key() }), probes.filter((p) => JSON.stringify(body).includes(p)));
    }
    const total = users.length * (plainGets.length * 3 + paramRoutes.length * probes.length + writes.length);
    expect(total).toBeGreaterThan(5000);
    expect(errors).toEqual([]);
    expect(leaks).toEqual([]);
    const after = await digest();
    const changed = tables.concat('tenant').filter((t) => before[t] !== after[t]);
    expect(changed, 'B müşterisinin içeriği değişen tabloları').toEqual([]);
    // Kanarya gerçekten B tarafında görünür (testin kendisi doğru kurulmuş)
    const own = await bf.get('/api/cariler').query({ q: TOKEN });
    expect(JSON.stringify(own.body)).toContain(TOKEN);
    const dl = await bf.get(`/api/belgeler/${doc.body.id}/indir`);
    expect(textOf(dl)).toContain(TOKEN);
  }, 900000);
});

describe('Paket 10.1 — oturumsuz erişime açık uçlar', () => {
  const PUBLIC: [Route['m'], string][] = [
    ['get', '/api/saglik'], ['post', '/api/auth/giris'], ['get', '/api/auth/cihaz'], ['post', '/api/auth/cihaz/eslestir'], ['post', '/api/auth/cihaz/birak'],
    ['post', '/api/auth/cikis'], ['post', '/api/auth/kart/okut'], ['post', '/api/auth/kart/dogrula'], ['post', '/api/auth/kart/vazgec'], ['post', '/api/auth/kart/anahtar'],
    ['post', '/api/auth/kart/anahtar/giris'], ['post', '/api/auth/gecis-anahtari/secenekler'], ['post', '/api/auth/gecis-anahtari/giris'],
    ['get', '/api/auth/sube-baglantisi/:token'], ['get', '/api/auth/davet/:token'], ['post', '/api/auth/davet/:token'],
    ['post', '/api/terminal/teslimat/kimlik'], ['post', '/api/terminal/teslimat/bul'], ['post', '/api/terminal/teslimat/:id/kabul'],
  ];
  const JUNK = [{}, { email: 'yok@yok.test', password: 'x'.repeat(12) }, { token: 'x'.repeat(40), publicKey: 'AAAA', platform: 'x' }, { card: 'DJF1.' + 'A'.repeat(43), scanKey: 'k'.repeat(16), requestId: '00000000-0000-4000-8000-000000000000', pin: '123456' }, { password: 'Uzun-Parola-2026!' }];

  it('19 açık uç: geçersiz girdilerde 5xx yok; hata yanıtı iç ayrıntı, sır veya kayıt bilgisi içermez', async () => {
    const t = await freshTenant('i101p');
    const anon = request.agent(app.getHttpServer());
    const bad: string[] = [];
    for (const [m, p] of PUBLIC) {
      for (const b of JUNK) {
        const res = await anon[m](fill(p, p.includes(':id') ? '00000000-0000-4000-8000-000000000000' : 'x'.repeat(43))).send(b);
        if (res.status >= 500) bad.push(`${m} ${p} ${res.status}`);
        const s = `${JSON.stringify(res.headers)}\n${res.text}`;
        if (/tokenHash|pinHash|passwordHash|activationHash|secretHash|prisma|SELECT |\.ts:\d+|stack/i.test(s) || s.includes(t.tenantId)) bad.push(`${m} ${p} gövde`);
      }
    }
    expect(bad).toEqual([]);
    // Sağlık ucu yalnız durum bildirir (sürüm/ortam/veritabanı ayrıntısı yok)
    const h = await anon.get('/api/saglik');
    expect(Object.keys(h.body).sort()).toEqual(Object.keys(h.body).filter((k) => !/db|database|env|version|host/i.test(k)).sort());
  }, 120000);
});
