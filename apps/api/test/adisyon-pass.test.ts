/**
 * Dijitai Pass ↔ Adisyon: entegrasyon anahtarı (yalnız merkez yöneticisi, bir kez gösterilir, özeti saklanır, şube
 * sınırlı, iptal edilebilir) ve kart (QR) + PIN doğrulaması. Oturum açılmaz, finansal kayıt oluşmaz; hatalı PIN kart
 * kilidine sayılır; başka müşterinin kartı ve anahtarı reddedilir; yanıt sır içermez. Gerçek PostgreSQL, sentetik veri.
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ QUICK_LOGIN_IP_PER_MIN: '100000' });
});
afterAll(async () => {
  await app?.close();
});

const ok = (r: request.Response, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const rk = () => randomBytes(16).toString('base64url');
const PW = 'Sube-Parola-2026!';
const PIN = '482915';
const tokenOf = (path: string) => path.split('#')[1].split('=')[1];
const SECRET_RE = /tokenHash|pinHash|activationHash|secretHash|djf_ad_|DJF1\./;
const H = 'x-dijitai-entegrasyon';

class Terminal {
  agent = request.agent(app.getHttpServer());
  priv: KeyObject;
  publicKey: string;
  constructor() {
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = kp.privateKey;
    this.publicKey = kp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  }
  async quickProof() {
    const n = ok(await this.agent.post('/api/auth/cihaz/sinama'));
    return { nonce: n.nonce as string, signature: sign('sha256', Buffer.from(n.nonce), { key: this.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
  }
}

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const A = t.businesses.A;
  const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: A, validTo: null } }))!.branchId;
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  ok(await y.put(`/api/sube-ayarlari/${br}/hizli-giris`).send({ quickLoginEnabled: true, cardShiftOnly: false, terminalLockMinutes: 2, terminalCloseMinutes: 15 }));
  const d = ok(await y.post('/api/sube-cihazlari').send({ branchId: br, label: 'Kasa tableti' }), 201);
  const term = new Terminal();
  ok(await term.agent.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d.path), publicKey: term.publicKey, platform: 'Test' }));
  const staff = async (name: string, cash: boolean) => {
    const emp = ok(await y.post('/api/personel').send({ businessId: A, branchId: br, fullName: name, title: 'Kasiyer', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id as string;
    const email = `k-${randomBytes(3).toString('hex')}@${t.slug}.test`;
    ok(await y.post(`/api/personel/${emp}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: false, cashAccess: cash, permissions: [] }), 201);
    const c = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [emp] }), 201).issued[0];
    const s = ok(await term.agent.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: rk(), proof: await term.quickProof() }));
    ok(await term.agent.post('/api/auth/kart/dogrula').send({ requestId: s.requestId, attemptKey: rk(), durationMs: 4000, activationCode: c.activationCode, newPin: PIN }));
    ok(await term.agent.post('/api/auth/cikis'));
    return { emp, qr: c.qr as string, cardId: c.cardId as string };
  };
  return { t, y, br, otherBr, staff };
}

describe('Dijitai Pass ↔ Adisyon', () => {
  it('anahtar yönetimi ve kart + PIN doğrulaması', async () => {
    const { t, y, br, otherBr, staff } = await setup('adisyon-pass');
    const a = await staff('Kasiyer Ayşe (sentetik)', true);
    const b = await staff('Garson Bora (sentetik)', false);
    // yalnız merkez yöneticisi anahtar üretir
    const f = await login(app, `finans1@${t.slug}.test`);
    expect((await f.post('/api/entegrasyon-istemcileri').send({ label: 'Adisyon', branchIds: [br] })).status).toBe(403);
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await o.get('/api/entegrasyon-istemcileri')).status).toBe(403);
    const c = ok(await y.post('/api/entegrasyon-istemcileri').send({ label: 'Adisyon kasa sunucusu', branchIds: [br] }), 201);
    expect(c.token).toMatch(/^djf_ad_[A-Za-z0-9_-]{43}$/);
    const list = ok(await y.get('/api/entegrasyon-istemcileri'));
    expect(JSON.stringify(list)).not.toMatch(SECRET_RE);
    expect(list.items[0]).toMatchObject({ label: 'Adisyon kasa sunucusu', tokenHint: c.token.slice(-4), active: true, branchIds: [br] });
    const row = await t.db.integrationClient.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.tokenHash).not.toContain(c.token);

    const api = request(app.getHttpServer());
    const verify = (body: Record<string, unknown>, token: string | null = c.token) => {
      const r = api.post('/api/entegrasyon/adisyon/pass/dogrula');
      return (token ? r.set(H, token) : r).send(body);
    };
    const journals = await t.db.journal.count({ where: { tenantId: t.tenantId } });
    const sessions = await t.db.loginSession.count({ where: { tenantId: t.tenantId } });
    // başarılı doğrulama: kimlik, şube ve kasa yetkisi; sır yok; oturum ve kayıt yok
    const v = ok(await verify({ branchId: br, card: { qr: a.qr }, pin: PIN, terminalRef: 'kasa-1' }));
    expect(v).toMatchObject({ subject: a.emp, name: 'Kasiyer Ayşe (sentetik)', branch: { id: br }, permissions: { cash: true, manager: false }, method: 'QR_PIN' });
    expect(JSON.stringify(v)).not.toMatch(SECRET_RE);
    expect(Object.keys(v).sort()).toEqual(['adisyonRole', 'branch', 'method', 'name', 'permissions', 'purpose', 'subject', 'verifiedAt']);
    expect(ok(await verify({ branchId: br, card: { qr: b.qr }, pin: PIN })).permissions).toEqual({ cash: false, manager: false });
    // işlem onayı: aynı doğrulama, denetim kaydında işlem adıyla
    expect(ok(await verify({ branchId: br, card: { qr: a.qr }, pin: PIN, purpose: 'ACTION', action: 'Adisyon iptali', actionRef: 'adisyon-1042' })).purpose).toBe('ACTION');
    expect((await verify({ branchId: br, card: { qr: a.qr }, pin: PIN, purpose: 'ACTION' })).status).toBe(400);
    const act = await t.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: 'integration.pass_verify' }, orderBy: { createdAt: 'desc' } });
    expect(act.data).toMatchObject({ purpose: 'ACTION', action: 'Adisyon iptali', actionRef: 'adisyon-1042' });
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(journals);
    expect(await t.db.loginSession.count({ where: { tenantId: t.tenantId } })).toBe(sessions);
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'integration.pass_verify' } })).toBe(3);
    // anahtarsız, bozuk anahtar, izinsiz şube, NFC, bilinmeyen kart
    expect((await verify({ branchId: br, card: { qr: a.qr }, pin: PIN }, null)).status).toBe(401);
    expect((await verify({ branchId: br, card: { qr: a.qr }, pin: PIN }, `djf_ad_${'x'.repeat(43)}`)).status).toBe(401);
    expect((await verify({ branchId: otherBr, card: { qr: a.qr }, pin: PIN })).body.code).toBe('BRANCH_NOT_ALLOWED');
    expect((await verify({ branchId: br, card: { nfc: 'DJN1.abc.1.x' }, pin: PIN })).body.code).toBe('NFC_NOT_READY');
    expect((await verify({ branchId: br, card: { qr: 'DJF1.bilinmeyenkartdenemesi' }, pin: PIN })).status).toBe(403);
    // hatalı PIN: kimlik dönmez, kalan deneme; 5 hatada kart kilitlenir (Finans'taki aynı sınır)
    const w = await verify({ branchId: br, card: { qr: b.qr }, pin: '000000' });
    expect(w.status).toBe(401);
    expect(w.body).toMatchObject({ code: 'VERIFY_FAILED', details: { attemptsLeft: 4 } });
    expect(JSON.stringify(w.body)).not.toContain('Garson');
    for (let i = 0; i < 4; i++) await verify({ branchId: br, card: { qr: b.qr }, pin: '000000' });
    expect((await verify({ branchId: br, card: { qr: b.qr }, pin: PIN })).body.code).toBe('CARD_LOCKED');
    // iptal: hemen geçersiz
    ok(await y.post(`/api/entegrasyon-istemcileri/${c.id}/iptal`));
    expect((await verify({ branchId: br, card: { qr: a.qr }, pin: PIN })).status).toBe(401);
  });

  it('başka müşterinin anahtarı bu müşterinin kartını doğrulayamaz', async () => {
    const one = await setup('adisyon-a');
    const two = await setup('adisyon-b');
    const a = await one.staff('Kasiyer (sentetik)', true);
    const key2 = ok(await two.y.post('/api/entegrasyon-istemcileri').send({ label: 'Adisyon B', branchIds: [two.br] }), 201).token;
    const api = request(app.getHttpServer());
    // kendi şubesini yazarak başka müşterinin kartını okutmak: kart bulunamaz
    const r = await api.post('/api/entegrasyon/adisyon/pass/dogrula').set(H, key2).send({ branchId: two.br, card: { qr: a.qr }, pin: PIN });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('CARD_REJECTED');
    // diğer müşterinin şubesi anahtarın izinli listesinde değil
    const r2 = await api.post('/api/entegrasyon/adisyon/pass/dogrula').set(H, key2).send({ branchId: one.br, card: { qr: a.qr }, pin: PIN });
    expect(r2.body.code).toBe('BRANCH_NOT_ALLOWED');
    // diğer müşterinin şubesiyle anahtar üretilemez
    expect((await two.y.post('/api/entegrasyon-istemcileri').send({ label: 'Hatalı', branchIds: [one.br] })).status).toBe(422);
  });

  it('v2: şube başına Adisyon rolü, doğrulama yanıtı ve personel listesi', async () => {
    const { t, y, br, otherBr, staff } = await setup('adisyon-v2');
    const a = await staff('Kasiyer Ayşe (sentetik)', true);
    const b = await staff('Garson Bora (sentetik)', false);
    const token = ok(await y.post('/api/entegrasyon-istemcileri').send({ label: 'Adisyon', branchIds: [br] }), 201).token as string;
    const api = request(app.getHttpServer());
    const list = (branchId = br, tk: string | null = token) => {
      const r = api.get('/api/entegrasyon/adisyon/personel').query({ branchId });
      return tk ? r.set(H, tk) : r;
    };
    const one = async (id: string) => ok(await list()).staff.find((x: { subject: string }) => x.subject === id);
    const verify = async (qr: string) => ok(await api.post('/api/entegrasyon/adisyon/pass/dogrula').set(H, token).send({ branchId: br, card: { qr }, pin: PIN }));
    const set = (id: string, role: string | null, branchId = br, who = y) => who.put(`/api/personel/${id}/adisyon-rol`).send({ branchId, role });

    // varsayılan: rol yok (kasa yetkisinden türetilmez)
    expect((await verify(a.qr)).adisyonRole).toBeNull();
    // yalnız merkez yöneticisi; geçersiz rol reddedilir
    const f = await login(app, `finans1@${t.slug}.test`);
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await set(a.emp, 'mudur', br, f)).status).toBe(403);
    expect((await set(a.emp, 'mudur', br, o)).status).toBe(403);
    expect((await f.get(`/api/personel/${a.emp}/adisyon-rol`)).status).toBe(403);
    expect((await set(a.emp, 'sahip')).status).toBe(400);
    ok(await set(a.emp, 'kasiyer'));
    ok(await set(b.emp, 'garson'));
    expect(ok(await y.get(`/api/personel/${a.emp}/adisyon-rol`)).items[0]).toMatchObject({ branchId: br, home: true, role: 'kasiyer' });
    expect((await verify(a.qr)).adisyonRole).toBe('kasiyer');
    const audits = () => t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'employee.adisyon_role' } });
    const n = await audits();
    ok(await set(a.emp, 'kasiyer'));
    expect(await audits()).toBe(n);

    // liste: yalnız dört alan, sır ve maaş yok; denetim kaydında anahtar, şube, sayı
    const res = ok(await list());
    expect(Object.keys(res).sort()).toEqual(['branchId', 'staff']);
    expect(res.branchId).toBe(br);
    for (const p of res.staff) expect(Object.keys(p).sort()).toEqual(['active', 'adisyonRole', 'name', 'subject']);
    expect(JSON.stringify(res)).not.toMatch(SECRET_RE);
    expect(await one(a.emp)).toEqual({ subject: a.emp, name: 'Kasiyer Ayşe (sentetik)', adisyonRole: 'kasiyer', active: true });
    const log = await t.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: 'integration.staff_list' }, orderBy: { createdAt: 'desc' } });
    expect(log.data).toEqual({ branchId: br, count: res.staff.length });
    expect(log.entityId).toBeTruthy();

    // hatalar
    expect((await list(br, null)).body.code).toBe('INTEGRATION_AUTH');
    expect((await list(br, `djf_ad_${'x'.repeat(43)}`)).status).toBe(401);
    expect((await list(otherBr)).body.code).toBe('BRANCH_NOT_ALLOWED');
    expect((await list('bozuk')).status).toBe(400);

    // rol kaldırılınca kişi listede null rolle kalır
    ok(await set(b.emp, null));
    expect(await one(b.emp)).toMatchObject({ adisyonRole: null, active: true });
    // hesabın askıya alınması
    const bu = (await t.db.employee.findUniqueOrThrow({ where: { id: b.emp } })).userId!;
    await t.db.user.update({ where: { id: bu }, data: { status: 'DISABLED' } });
    expect((await one(b.emp)).active).toBe(false);
    // şube değişince eski şubedeki rol kapanır, kişi listeden düşmez
    ok(await y.put(`/api/personel/${a.emp}/kart`).send({ branchId: null }));
    expect(await one(a.emp)).toMatchObject({ adisyonRole: null });
    // işten ayrılan: etkin değil; pasif kişiye rol verilmez
    ok(await y.put(`/api/personel/${a.emp}/kart`).send({ endDate: '2026-01-02' }));
    expect((await one(a.emp)).active).toBe(false);
    expect((await set(a.emp, 'garson')).body.code).toBe('INACTIVE');
  });

  it('v2: başka müşterinin personeli, şubesi ve listesi görünmez', async () => {
    const one = await setup('adisyon-v2a');
    const two = await setup('adisyon-v2b');
    const a = await one.staff('Kasiyer (sentetik)', true);
    ok(await one.y.put(`/api/personel/${a.emp}/adisyon-rol`).send({ branchId: one.br, role: 'kasiyer' }));
    expect((await two.y.get(`/api/personel/${a.emp}/adisyon-rol`)).status).toBe(404);
    expect((await two.y.put(`/api/personel/${a.emp}/adisyon-rol`).send({ branchId: two.br, role: 'mudur' })).status).toBe(404);
    expect((await one.y.put(`/api/personel/${a.emp}/adisyon-rol`).send({ branchId: two.br, role: 'mudur' })).status).toBeGreaterThanOrEqual(400);
    const c = ok(await two.y.post('/api/entegrasyon-istemcileri').send({ label: 'Adisyon B', branchIds: [two.br] }), 201);
    const api = request(app.getHttpServer());
    expect((await api.get('/api/entegrasyon/adisyon/personel').query({ branchId: one.br }).set(H, c.token)).body.code).toBe('BRANCH_NOT_ALLOWED');
    expect(JSON.stringify(ok(await api.get('/api/entegrasyon/adisyon/personel').query({ branchId: two.br }).set(H, c.token)))).not.toContain(a.emp);
    ok(await two.y.post(`/api/entegrasyon-istemcileri/${c.id}/iptal`));
    expect((await api.get('/api/entegrasyon/adisyon/personel').query({ branchId: two.br }).set(H, c.token)).status).toBe(401);
  });
});
