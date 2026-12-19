/**
 * Paket 09.23: kişisel QR kart + 6 haneli PIN, yetkili şube cihazı (cihaz anahtarıyla), tek kullanımlık doğrulama isteği,
 * ortak cihaz oturumu (kilit, kapanış, personel değiştir), geçiş anahtarı, kart yönetimi ve Giriş hareketleri.
 * Gerçek PostgreSQL + HTTP API, sentetik veri. Kabul senaryoları 1–7 (docs/paket-09/09.23-QR-GIRIS-ISTEK.md).
 */
import * as core from '@dijitai-finans/core';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp } from './helpers';
import { AuthService, COOKIE_NAME } from '../src/auth/auth.service';
import { SoftAuthenticator } from './webauthn-soft';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ QUICK_LOGIN_IP_PER_MIN: '100000' });
});
afterAll(async () => {
  await app?.close();
});

type Agent = ReturnType<typeof request.agent>;
const ok = (r: request.Response, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const key = () => randomBytes(16).toString('base64url');
const tokenOf = (path: string) => path.split('#')[1].split('=')[1];
/** Yanıtlarda asla bulunmaması gereken gizli alanlar */
const SECRET_RE = /tokenHash|pinHash|activationHash|secretHash|pairHash|publicKey|scrypt\$|DJF1\./;
const PIN = '482915';
const PIN2 = '730158';

/** Yetkili şube cihazı: tarayıcıdaki gibi dışa aktarılamayan anahtar (burada node crypto) ve çerez */
class Device {
  agent: Agent;
  private priv: KeyObject;
  readonly publicKey: string;
  id = '';
  constructor() {
    this.agent = request.agent(app.getHttpServer());
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = kp.privateKey;
    this.publicKey = kp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  }
  async pair(token: string) {
    return this.agent.post('/api/auth/cihaz/eslestir').send({ token, publicKey: this.publicKey, platform: 'Test' });
  }
  async proof(signer: KeyObject = this.priv) {
    const n = ok(await this.agent.post('/api/auth/cihaz/sinama'));
    return { nonce: n.nonce as string, signature: sign('sha256', Buffer.from(n.nonce), { key: signer, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
  }
  async scan(card: string, scanKey = key(), signer?: KeyObject) {
    return this.agent.post('/api/auth/kart/okut').send({ card, scanKey, proof: await this.proof(signer) });
  }
  verify(requestId: string, body: { pin?: string; activationCode?: string; newPin?: string }, attemptKey = key()) {
    return this.agent.post('/api/auth/kart/dogrula').send({ requestId, attemptKey, durationMs: 4000, ...body });
  }
  /** Okut + PIN: tam kart girişi */
  async login(card: string, pin = PIN) {
    const s = ok(await this.scan(card));
    return ok(await this.verify(s.requestId, { pin }));
  }
  logout() {
    return this.agent.post('/api/auth/cikis');
  }
}

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const A = t.businesses.A;
  const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: A, validTo: null } }))!.branchId;
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  const enable = async (branchId = br, extra: Record<string, unknown> = {}) =>
    ok(await y.put(`/api/sube-ayarlari/${branchId}/hizli-giris`).send({ quickLoginEnabled: true, cardShiftOnly: false, terminalLockMinutes: 2, terminalCloseMinutes: 15, ...extra }));
  /** Etkin personel + şube personeli giriş hesabı (kart hesap açmaz; hesap ayrıca açılır) */
  const staff = async (name: string, o: { branchId?: string; manager?: boolean; account?: boolean } = {}) => {
    const branchId = o.branchId ?? br;
    const emp = ok(await y.post('/api/personel').send({ businessId: A, branchId, fullName: name, title: 'Personel', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id as string;
    if (o.account === false) return { emp, userId: null as string | null, email: '' };
    const email = `${name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, 'x')}-${randomBytes(3).toString('hex')}@${t.slug}.test`;
    const a = ok(await y.post(`/api/personel/${emp}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: 'Sube-Parola-2026!', branchManager: !!o.manager, permissions: [] }), 201);
    return { emp, userId: a.userId as string, email };
  };
  const issue = async (emp: string) => {
    const r = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [emp] }), 201);
    expect(r.skipped).toEqual([]);
    return r.issued[0] as { cardId: string; qr: string; cardNo: string; card: string; activationCode: string; displayName: string };
  };
  const device = async (branchId = br, label = 'Kasa tableti') => {
    const d = ok(await y.post('/api/sube-cihazlari').send({ branchId, label }), 201);
    const dev = new Device();
    ok(await dev.pair(tokenOf(d.path)));
    dev.id = d.id;
    return dev;
  };
  /** Kart üret + cihazda etkinleştir (ilk PIN) ve çıkış yap */
  const activeCard = async (emp: string, dev: Device, pin = PIN) => {
    const c = await issue(emp);
    const s = ok(await dev.scan(c.qr));
    expect(s.mode).toBe('ACTIVATE');
    ok(await dev.verify(s.requestId, { activationCode: c.activationCode, newPin: pin }));
    ok(await dev.logout());
    return c;
  };
  const moves = async (q = '') => ok(await y.get(`/api/giris-hareketleri?period=today${q}`));
  return { t, y, A, br, otherBr, enable, staff, issue, device, activeCard, moves };
}

describe('09.23 kart içeriği ve kart üretimi', () => {
  it('QR sürümlü opak kimliktir; kart yalnız etkin şube personeli hesabına; yanıt ve kayıtlar sır içermez', async () => {
    const { t, y, staff, issue } = await setup('kart-uret');
    const a = await staff('Ayşe Kartlı Yılmaz');
    const c = await issue(a.emp);
    // ≥128 bit, sürümlü, ad/kullanıcı adı/şube/PIN/adres içermez
    expect(c.qr).toMatch(/^DJF1\.[A-Za-z0-9_-]{43}$/);
    expect(c.qr).not.toMatch(/Ayşe|Yılmaz|http|sube|\/|@/i);
    expect(core.parseCardPayload(c.qr)).toBeTruthy();
    expect(c.card).toMatch(/^•••• [A-Z0-9]{4}$/);
    expect(c.displayName).toBe('Ayşe Y.');
    expect(c.activationCode).toMatch(/^\d{6}$/);
    const row = await t.db.staffLoginCard.findUniqueOrThrow({ where: { id: c.cardId } });
    expect(JSON.stringify(row)).not.toContain(c.qr.slice(5));
    expect(JSON.stringify(row)).not.toContain(c.activationCode);
    const logs = JSON.stringify([await t.db.auditLog.findMany({ where: { tenantId: t.tenantId } }), await t.db.loginEvent.findMany({ where: { tenantId: t.tenantId } })]);
    expect(logs).not.toContain(c.qr.slice(5));
    expect(logs).not.toContain(c.activationCode);
    // Geçerli kartı olan personele ikinci kart basılmaz (yeniden basım = yenile)
    const again = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [a.emp] }), 201);
    expect(again.issued).toEqual([]);
    expect(again.skipped[0].reason).toMatch(/Kartı yenile/);
    // Hesabı olmayan personele kart verilmez ve hesap açılmaz
    const n = await staff('Hesapsız Personel', { account: false });
    const r = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [n.emp] }), 201);
    expect(r.issued).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/giriş hesabı yok/i);
    expect((await t.db.employee.findUniqueOrThrow({ where: { id: n.emp } })).userId).toBeNull();
    // Merkez rolü hesabına kart verilmez
    const fin = ok(await y.post('/api/personel').send({ businessId: t.businesses.A, fullName: 'Finans Kişi', title: 'Finans', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id;
    ok(await y.post(`/api/personel/${fin}/kullanici`).send({ email: `fin-${t.slug}@x.test`, role: 'FINANCE_STAFF', mode: 'PASSWORD', password: 'Finans-Parola-2026!', scopes: [{ businessId: t.businesses.A }], permissions: [] }), 201);
    expect(ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [fin] }), 201).skipped[0].reason).toMatch(/yalnız şube personeli/);
    // Liste: kart içeriği, PIN veya anahtar dönmez
    const list = ok(await y.get('/api/giris-kartlari'));
    expect(JSON.stringify(list)).not.toMatch(SECRET_RE);
  });

  it('PIN tam 6 hane; kolay PIN reddedilir (deneme sayılmaz)', async () => {
    expect(core.pinProblem('12345')).toBeTruthy();
    expect(core.pinProblem('1234567')).toBeTruthy();
    for (const weak of ['000000', '123456', '654321', '121212', '123123', '112233', '199005', '202612', '311290']) expect(core.pinProblem(weak), weak).toBeTruthy();
    expect(core.pinProblem(PIN)).toBeNull();
    const { enable, staff, issue, device, t } = await setup('kart-pin-kural');
    await enable();
    const a = await staff('Pin Kural Personel');
    const c = await issue(a.emp);
    const dev = await device();
    const s = ok(await dev.scan(c.qr));
    const w = await dev.verify(s.requestId, { activationCode: c.activationCode, newPin: '123456' });
    expect(w.status).toBe(422);
    expect(w.body.code).toBe('PIN_WEAK');
    expect(await t.db.loginEvent.count({ where: { tenantId: t.tenantId, kind: 'VERIFY_FAIL' } })).toBe(0);
    expect((await dev.verify(s.requestId, { activationCode: c.activationCode, newPin: '48291' })).status).toBe(400);
  });
});

describe('09.23 kabul senaryosu 1: sayaçlar', () => {
  it('okut, 2 hatalı PIN, başarılı; sonra okut ve vazgeç → 2 okutma, 2 başarısız, 1 kart girişi, 1 yarım. Telefon girişi toplamı 2 yapar', async () => {
    const { y, enable, staff, device, activeCard, moves } = await setup('senaryo1');
    await enable();
    const a = await staff('Senaryo Bir Personel');
    const dev = await device();
    const c = await activeCard(a.emp, dev);
    // Etkinleştirme girişini sayaçlardan ayırmak için dönemi şimdiden başlatmak yerine kişi süzgeci ve göreli fark kullanılır
    const m0 = await moves(`&employeeId=${a.emp}`);
    const before = m0.counters;
    const card0 = m0.cards.find((x: { id: string }) => x.id === c.cardId);
    const person0 = m0.people[0];

    const s1 = ok(await dev.scan(c.qr));
    expect(s1.mode).toBe('PIN');
    const w1 = await dev.verify(s1.requestId, { pin: '111222' });
    expect(w1.status).toBe(401);
    expect(w1.body.details.attemptsLeft).toBe(4);
    const w2 = await dev.verify(s1.requestId, { pin: '333444' });
    expect(w2.status).toBe(401);
    expect(w2.body.details.attemptsLeft).toBe(3);
    ok(await dev.verify(s1.requestId, { pin: PIN }));
    ok(await dev.logout());
    const s2 = ok(await dev.scan(c.qr));
    ok(await dev.agent.post('/api/auth/kart/vazgec').send({ requestId: s2.requestId }));

    const after = (await moves(`&employeeId=${a.emp}`)).counters;
    const d = (k: string) => after[k] - before[k];
    expect(d('scans')).toBe(2);
    expect(d('failedVerifications')).toBe(2);
    expect(d('cardLogins')).toBe(1);
    expect(d('abandoned')).toBe(1);
    expect(d('rejectedCards')).toBe(0);
    expect(d('allLogins')).toBe(1);

    // Kişi ve kart bazında: okutma, başarılı/başarısız, hatalı PIN, son giriş, şube ve cihaz, kart geçmişi
    const m1 = await moves(`&employeeId=${a.emp}`);
    const card1 = m1.cards.find((x: { id: string }) => x.id === c.cardId);
    expect(card1.scans - card0.scans).toBe(2);
    expect(card1.cardLogins - card0.cardLogins).toBe(1);
    expect(card1.failed - card0.failed).toBe(2);
    expect(card1.wrongPin - card0.wrongPin).toBe(2);
    expect(card1.lastLoginAt).toBeTruthy();
    expect(card1.lastDevice).toBe('Kasa tableti');
    expect(card1.lastBranchName).toBeTruthy();
    expect(card1.history.map((h: { label: string }) => h.label)).toContain('Kart üretildi');
    expect(card1.card).toMatch(/^•+ ?[A-Z0-9]{4}$/);
    const person1 = m1.people[0];
    expect(person1.wrongPin - person0.wrongPin).toBe(2);
    expect(person1.lastDevice).toBe('Kasa tableti');
    expect(person1.devicesUsed).toEqual(['Kasa tableti']);
    // 2 hatalı PIN şüpheli sayılmaz (eşik 3); dönem filtreleri: bu hafta ve bu ay bugünü kapsar
    expect(m1.suspicious.filter((x: { rule: string }) => x.rule === 'REPEATED_FAIL').length).toBe(0);
    for (const period of ['week', 'month']) {
      const pm = ok(await y.get(`/api/giris-hareketleri?period=${period}&employeeId=${a.emp}`));
      expect(pm.counters.scans).toBeGreaterThanOrEqual(m1.counters.scans);
    }

    // Paket 09.30: şube personeli geçiş anahtarı (biyometri) kuramaz; parola girişi sayılır
    const phone = request.agent(app.getHttpServer());
    ok(await phone.post('/api/auth/giris').send({ email: a.email, password: 'Sube-Parola-2026!' }));
    expect((await phone.post('/api/auth/gecis-anahtari/kayit-secenekleri')).body.code).toBe('STAFF_NO_PASSKEY');
    const last = (await moves(`&employeeId=${a.emp}`)).counters;
    expect(last.scans - before.scans).toBe(2);
    // parola girişi + kart girişi
    expect(last.allLogins - before.allLogins).toBe(2);
    // "Uygulamada okutma" ifadesi sayaç açıklamasında
    expect(JSON.stringify((await moves()).counterNotes)).toMatch(/Uygulamada okutma/);
    expect(JSON.stringify(await moves())).not.toMatch(SECRET_RE);
  });
});

describe('09.23 kabul senaryosu 2: yalnız QR yetmez, kimlik sızmaz', () => {
  it('QR görüntüsü tek başına, kayıtsız cihaz, imzasız/yanlış imzalı cihaz, başka müşteri, başka şube, iptal kart ve süresi dolan istek reddedilir', async () => {
    const S = await setup('senaryo2');
    await S.enable();
    await S.enable(S.otherBr);
    const a = await S.staff('İkinci Senaryo Personel');
    const dev = await S.device();
    const c = await S.activeCard(a.emp, dev);
    const noName = (r: request.Response) => expect(JSON.stringify(r.body)).not.toMatch(/İkinci|Senaryo|Personel|DK-/);

    // Kayıtsız tarayıcı (QR ekran görüntüsü elinde olan kişi)
    const anon = request.agent(app.getHttpServer());
    const r1 = await anon.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: key(), proof: { nonce: 'x', signature: 'y' } });
    expect(r1.status).toBe(401);
    expect(r1.body.code).toBe('DEVICE_REQUIRED');
    noName(r1);
    // Çerezi kopyalanmış ama anahtarı olmayan cihaz: imza tutmaz
    const stolen = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const r2 = await dev.scan(c.qr, key(), stolen);
    expect(r2.status).toBe(401);
    expect(r2.body.code).toBe('DEVICE_PROOF');
    // Sınama tek kullanımlık
    const pr = await dev.proof();
    ok(await dev.agent.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: key(), proof: pr }));
    expect((await dev.agent.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: key(), proof: pr })).body.code).toBe('DEVICE_PROOF');
    // Bilinmeyen / bozuk kart
    for (const bad of ['DJF1.' + randomBytes(32).toString('base64url'), 'https://finans.dijitai.tr/sube/kart#t=abc', 'merhaba']) {
      const r = await dev.scan(bad);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('CARD_REJECTED');
    }
    // Başka şubenin cihazı
    const devB = await S.device(S.otherBr, 'Diğer şube');
    const r3 = await devB.scan(c.qr);
    expect(r3.body.code).toBe('CARD_REJECTED');
    noName(r3);
    // Başka müşterinin cihazı
    const O = await setup('senaryo2-diger');
    await O.enable();
    const devO = await O.device();
    const r4 = await devO.scan(c.qr);
    expect(r4.body.code).toBe('CARD_REJECTED');
    noName(r4);
    expect(await O.t.db.loginEvent.count({ where: { tenantId: O.t.tenantId, cardId: { not: null } } })).toBe(0);
    // Süresi dolan istek
    const s = ok(await dev.scan(c.qr));
    noName({ body: s } as request.Response);
    expect(Object.keys(s).sort()).toEqual(['branchName', 'card', 'expiresAt', 'mode', 'requestId']);
    await S.t.db.quickLoginRequest.update({ where: { id: s.requestId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const r5 = await dev.verify(s.requestId, { pin: PIN });
    expect(r5.status).toBe(410);
    // Başka cihazın isteği bu cihazdan doğrulanamaz
    const s2 = ok(await dev.scan(c.qr));
    const devA2 = await S.device(S.br, 'İkinci tablet');
    expect((await devA2.verify(s2.requestId, { pin: PIN })).body.code).toBe('VERIFY_FAILED');
    // İptal edilen kart
    ok(await S.y.post(`/api/giris-kartlari/${c.cardId}/iptal`).send({ reason: 'LOST' }));
    const r6 = await dev.scan(c.qr);
    expect(r6.body.code).toBe('CARD_REJECTED');
    noName(r6);
    // Şube özelliği kapalı: kart okutulamaz
    await S.enable(S.br, { quickLoginEnabled: false });
    expect((await dev.scan(c.qr)).body.code).toBe('QUICK_LOGIN_BRANCH_OFF');
    // İptal edilen kart yeniden etkinleştirilemez
    expect((await S.y.post(`/api/giris-kartlari/${c.cardId}/devam-ettir`)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('09.23 kabul senaryosu 3: tekrar, eşzamanlılık, kamera kareleri, bağlantı kesintisi', () => {
  it('aynı okutma 20 kez gelir → tek istek; aynı deneme tekrar → tek oturum; eşzamanlı doğrulama → tek oturum', async () => {
    const S = await setup('senaryo3');
    await S.enable();
    const a = await S.staff('Üçüncü Senaryo Personel');
    const dev = await S.device();
    const c = await S.activeCard(a.emp, dev);
    const before = (await S.moves(`&employeeId=${a.emp}`)).counters;
    // 20 kamera karesi aynı tarama anahtarıyla
    const sk = key();
    const ids = new Set<string>();
    for (let i = 0; i < 20; i++) ids.add(ok(await dev.scan(c.qr, sk)).requestId);
    expect(ids.size).toBe(1);
    const requestId = [...ids][0];
    // Bağlantı kesintisi: aynı deneme anahtarı iki kez → aynı oturum, ek sayaç yok
    const ak = key();
    const v1 = ok(await dev.verify(requestId, { pin: PIN }, ak));
    const v2 = ok(await dev.verify(requestId, { pin: PIN }, ak));
    expect(v2.user.id).toBe(v1.user.id);
    // Farklı deneme anahtarıyla aynı istek: kullanılmış
    expect((await dev.verify(requestId, { pin: PIN })).body.code).toBe('SCAN_USED');
    expect(await S.t.db.loginSession.count({ where: { requestId } })).toBe(1);
    ok(await dev.logout());
    // Eşzamanlı iki doğrulama (iki sekme): yalnız biri oturum açar
    const s = ok(await dev.scan(c.qr));
    const res = await Promise.all([dev.verify(s.requestId, { pin: PIN }), dev.verify(s.requestId, { pin: PIN })]);
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await S.t.db.loginSession.count({ where: { requestId: s.requestId } })).toBe(1);
    // Hatalı PIN'in ağ tekrarı ikinci hata saymaz
    ok(await dev.logout());
    const s3 = ok(await dev.scan(c.qr));
    const fk = key();
    await dev.verify(s3.requestId, { pin: '111222' }, fk);
    await dev.verify(s3.requestId, { pin: '111222' }, fk);
    expect(await S.t.db.loginEvent.count({ where: { requestId: s3.requestId, kind: 'VERIFY_FAIL' } })).toBe(1);
    const after = (await S.moves(`&employeeId=${a.emp}`)).counters;
    expect(after.scans - before.scans).toBe(3);
    expect(after.cardLogins - before.cardLogins).toBe(2);
    expect(after.failedVerifications - before.failedVerifications).toBe(1);
  });
});

describe('09.23 kabul senaryosu 4: kilit, sıfırlama, yenileme, cihaz iptali, ayrılma, rol değişikliği', () => {
  it('10 dk içinde 5 hata 15 dk bekletir (yeni okutma sıfırlamaz); merkez kilidi açar; tekrar kilitte merkeze tek uyarı', async () => {
    const S = await setup('senaryo4-kilit');
    await S.enable();
    const a = await S.staff('Kilit Senaryo Personel');
    const dev = await S.device();
    const c = await S.activeCard(a.emp, dev);
    let last: request.Response | null = null;
    for (let i = 0; i < 5; i++) {
      // Her denemede yeni okutma: tarayıcı yenilemek veya yeniden okutmak sınırı sıfırlamaz
      const s = await dev.scan(c.qr);
      if (s.status !== 200) {
        last = s;
        break;
      }
      last = await dev.verify(s.body.requestId, { pin: '111222' });
    }
    expect(last!.status).toBe(423);
    expect(last!.body.code).toBe('CARD_LOCKED');
    expect(JSON.stringify(last!.body)).not.toMatch(/Kilit Senaryo/);
    const s = await dev.scan(c.qr);
    expect(s.status).toBe(423);
    // Doğru PIN de bekleme süresinde açmaz
    const card = await S.t.db.staffLoginCard.findUniqueOrThrow({ where: { id: c.cardId } });
    expect(card.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    // Merkez kilidi açar
    ok(await S.y.post(`/api/giris-kartlari/${c.cardId}/kilidi-ac`));
    await dev.login(c.qr);
    ok(await dev.logout());
    // Aynı gün ikinci kilit → merkez yöneticisine tek uyarı
    for (let i = 0; i < 6; i++) {
      const x = await dev.scan(c.qr);
      if (x.status !== 200) break;
      await dev.verify(x.body.requestId, { pin: '111222' });
    }
    const notes = await S.t.db.notification.findMany({ where: { tenantId: S.t.tenantId, refKey: 'login-alert' } });
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(new Set(notes.map((n) => n.userId)).size).toBe(notes.length);
    expect(JSON.stringify(notes)).not.toMatch(/Kilit Senaryo|DK-/);
    // Şüpheli giriş hareketleri: deneme sınırı, tekrarlanan kilit ve aynı kartta 3+ hatalı deneme
    const mv = await S.moves(`&employeeId=${a.emp}`);
    const rules = new Set(mv.suspicious.map((x: { rule: string }) => x.rule));
    expect(rules.has('LOCKED')).toBe(true);
    expect(rules.has('REPEATED_FAIL')).toBe(true);
    const all = await S.moves();
    expect(all.suspicious.some((x: { rule: string }) => x.rule === 'REPEATED_LOCK')).toBe(true);
    expect(mv.suspicious.every((x: { ruleLabel: string; at: string }) => x.ruleLabel && x.at)).toBe(true);
    expect(JSON.stringify(mv)).not.toMatch(SECRET_RE);
  });

  it('PIN sıfırlama, yenileme, askıya alma, cihaz iptali, ayrılma ve rol değişikliği oturumları kapatır', async () => {
    const S = await setup('senaryo4-yonetim');
    await S.enable();
    const a = await S.staff('Yönetim Senaryo Personel');
    const dev = await S.device();
    const c = await S.activeCard(a.emp, dev);
    const alive = async () => (await dev.agent.get('/api/sube/vardiyam')).status;

    // PIN sıfırlama: oturum kapanır, eski PIN çalışmaz, yeni etkinleştirme kodu gerekir
    await dev.login(c.qr);
    expect(await alive()).toBe(200);
    const reset = ok(await S.y.post(`/api/giris-kartlari/${c.cardId}/pin-sifirla`));
    expect(reset.endedSessions).toBe(1);
    expect(await alive()).toBe(401);
    expect(JSON.stringify(reset)).not.toMatch(SECRET_RE);
    const s = ok(await dev.scan(c.qr));
    expect(s.mode).toBe('ACTIVATE');
    expect((await dev.verify(s.requestId, { pin: PIN })).body.code).toBe('ACTIVATION_REQUIRED');
    ok(await dev.verify(s.requestId, { activationCode: reset.activationCode, newPin: PIN2 }));
    expect(await alive()).toBe(200);

    // Askıya alma: tek dokunuş, oturum kapanır; devam ettirince kart yeniden çalışır
    const sus = ok(await S.y.post(`/api/giris-kartlari/${c.cardId}/askiya-al`));
    expect(sus.endedSessions).toBe(1);
    expect(await alive()).toBe(401);
    expect((await dev.scan(c.qr)).body.code).toBe('CARD_REJECTED');
    ok(await S.y.post(`/api/giris-kartlari/${c.cardId}/devam-ettir`));
    await dev.login(c.qr, PIN2);

    // Yenileme: eski kart kalıcı iptal (yenilendi), oturumu kapanır, yeni kart etkinleştirme bekler
    const rn = ok(await S.y.post(`/api/giris-kartlari/${c.cardId}/yenile`), 201);
    expect(await alive()).toBe(401);
    const old = await S.t.db.staffLoginCard.findUniqueOrThrow({ where: { id: c.cardId } });
    expect(old.status).toBe('REVOKED');
    expect(old.revokeReason).toBe('REPLACED');
    expect((await dev.scan(c.qr)).body.code).toBe('CARD_REJECTED');
    const nc = rn.issued[0];
    const s2 = ok(await dev.scan(nc.qr));
    ok(await dev.verify(s2.requestId, { activationCode: nc.activationCode, newPin: PIN }));
    expect(await alive()).toBe(200);

    // Cihaz iptali: oturum kapanır, cihaz okutamaz
    const rv = ok(await S.y.post(`/api/sube-cihazlari/${dev.id}/iptal`));
    expect(rv.endedSessions).toBe(1);
    expect(await alive()).toBe(401);
    expect((await dev.agent.post('/api/auth/cihaz/sinama')).body.code).toBe('DEVICE_REQUIRED');

    // Ayrılan personel: kart kalıcı iptal, oturumlar kapanır
    const dev2 = await S.device(S.br, 'Yeni tablet');
    await dev2.login(nc.qr);
    ok(await S.y.put(`/api/personel/${a.emp}`).send({ endDate: core.todayInTz('Europe/Istanbul') }));
    expect((await dev2.agent.get('/api/sube/vardiyam')).status).toBe(401);
    const left = await S.t.db.staffLoginCard.findUniqueOrThrow({ where: { id: nc.cardId } });
    expect(left.status).toBe('REVOKED');
    expect(left.revokeReason).toBe('LEFT');

    // Rol/yetki değişikliği ve hesap kapatma
    const b = await S.staff('Rol Değişen Personel');
    const cb = await S.activeCard(b.emp, dev2);
    await dev2.login(cb.qr);
    // Yetki değişikliği (şube yöneticisi izni verilir): açık oturum sunucuda kapanır, kart geçerli kalır
    ok(await S.y.put(`/api/kullanicilar/${b.userId}`).send({ permissions: ['branch_manager'] }));
    expect((await dev2.agent.get('/api/sube/vardiyam')).status).toBe(401);
    expect((await S.t.db.staffLoginCard.findUniqueOrThrow({ where: { id: cb.cardId } })).status).toBe('ACTIVE');
    // Hesap kapatılır: kart kalıcı iptal
    await dev2.login(cb.qr);
    ok(await S.y.put(`/api/kullanicilar/${b.userId}`).send({ status: 'DISABLED' }));
    expect((await dev2.agent.get('/api/sube/vardiyam')).status).toBe(401);
    expect((await S.t.db.staffLoginCard.findUniqueOrThrow({ where: { id: cb.cardId } })).status).toBe('REVOKED');
    // Geçmiş korunur: iptal edilen kartlar listede ve hareketlerde kalır
    const hist = ok(await S.y.get(`/api/giris-kartlari/personel/${a.emp}`));
    expect(hist.cards.length).toBeGreaterThanOrEqual(2);
    expect(ok(await S.y.get('/api/giris-hareketleri?period=today')).adminActions.length).toBeGreaterThan(0);
  });

  it('şube yöneticisi kayıp bildirir (askıya alır); kart üretemez, iptal veya PIN sıfırlayamaz; yalnız kendi ekibini görür', async () => {
    const S = await setup('senaryo4-yonetici');
    await S.enable();
    const m = await S.staff('Şube Müdürü Kişi', { manager: true });
    const a = await S.staff('Ekip Üyesi Kişi');
    const o = await S.staff('Başka Şube Kişi', { branchId: S.otherBr });
    const dev = await S.device();
    const c = await S.activeCard(a.emp, dev);
    const mgr = request.agent(app.getHttpServer());
    ok(await mgr.post('/api/auth/giris').send({ email: m.email, password: 'Sube-Parola-2026!' }));
    const team = ok(await mgr.get('/api/sube/ekip'));
    expect(team.people.map((p: { name: string }) => p.name)).not.toContain('Başka Şube Kişi');
    expect(JSON.stringify(team)).not.toMatch(SECRET_RE);
    expect(team.people.find((p: { id: string }) => p.id === a.emp).card.state).toBe('ACTIVE');
    for (const path of ['/api/giris-kartlari', '/api/giris-hareketleri']) expect((await mgr.get(path)).status).toBe(403);
    for (const path of ['/api/giris-kartlari/uret', `/api/giris-kartlari/${c.cardId}/iptal`, `/api/giris-kartlari/${c.cardId}/pin-sifirla`, `/api/giris-kartlari/${c.cardId}/kilidi-ac`]) expect((await mgr.post(path).send({ employeeIds: [a.emp], reason: 'MANUAL' })).status).toBe(403);
    expect((await mgr.post(`/api/sube/ekip/${o.emp}/kart-kayip`).send({})).status).toBe(403);
    await dev.login(c.qr);
    ok(await mgr.post(`/api/sube/ekip/${a.emp}/kart-kayip`).send({ note: 'Kartını kaybetti' }));
    expect((await dev.agent.get('/api/sube/vardiyam')).status).toBe(401);
    expect((await S.t.db.staffLoginCard.findUniqueOrThrow({ where: { id: c.cardId } })).status).toBe('SUSPENDED');
  });
});

describe('09.23 kabul senaryosu 5: ortak tablette personel değiştirme', () => {
  it('A çıkınca A’nın oturumu sunucuda kapanır; eski çerez/istek reddedilir; kart oturumu yönetim uçlarına giremez', async () => {
    const S = await setup('senaryo5');
    await S.enable();
    const a = await S.staff('Ali Tablet Bir');
    const b = await S.staff('Banu Tablet İki');
    const dev = await S.device();
    const ca = await S.activeCard(a.emp, dev);
    const cb = await S.activeCard(b.emp, dev);
    const la = await dev.login(ca.qr);
    expect(la.user).toMatchObject({ role: 'BRANCH_STAFF', via: 'CARD', sharedDevice: true });
    expect(la.greeting).toBe('Ali B.');
    // A'nın oturum çerezi kopyalanır (eski sekme / önbellekteki istek)
    const cookieA = (await S.t.db.loginSession.findFirstOrThrow({ where: { userId: a.userId!, endedAt: null } })).id;
    const jar = dev.agent as unknown as { jar: { getCookie: (n: string, o: unknown) => { value: string } | undefined } };
    const raw = jar.jar.getCookie('dfk_oturum', { domain: '127.0.0.1', path: '/', secure: false, script: false })?.value;
    ok(await dev.logout());
    // Çıkış sunucuda oturumu kapatır
    expect((await S.t.db.loginSession.findUniqueOrThrow({ where: { id: cookieA } })).endReason).toBe('LOGOUT');
    if (raw) {
      const replay = await request(app.getHttpServer()).get('/api/sube/vardiyam').set('Cookie', `dfk_oturum=${raw}`);
      expect(replay.status).toBe(401);
    }
    const lb = await dev.login(cb.qr);
    expect(lb.user.id).not.toBe(la.user.id);
    const me = ok(await dev.agent.get('/api/auth/ben'));
    expect(me.user.id).toBe(lb.user.id);
    expect(JSON.stringify(me)).not.toMatch(/Ali Tablet/);
    // Kart oturumu yönetim ve finans uçlarına giremez
    for (const p of ['/api/panel', '/api/kullanicilar', '/api/giris-kartlari', '/api/giris-hareketleri', '/api/personel', '/api/hesaplar']) {
      const r = await dev.agent.get(p);
      expect(r.status, p).toBe(403);
    }
    // Ortak cihazda geçiş anahtarı kaydı yapılamaz
    expect(['SHARED_DEVICE', 'STAFF_NO_PASSKEY']).toContain((await dev.agent.post('/api/auth/gecis-anahtari/kayit-secenekleri')).body.code);
  });

  it('ekran kilidi (2 dk) ve sunucu kapanışı (15 dk); PIN ile devam; ayarlanabilir süreler', async () => {
    const S = await setup('senaryo5-kilit');
    await S.enable(S.br, { terminalLockMinutes: 3, terminalCloseMinutes: 20 });
    const a = await S.staff('Kilit Ekran Personel');
    const dev = await S.device();
    const c = await S.activeCard(a.emp, dev);
    await dev.login(c.qr);
    const me = ok(await dev.agent.get('/api/auth/ben'));
    expect(me.terminal).toMatchObject({ lockMinutes: 3, closeMinutes: 20, canResume: true });
    const sid = (await S.t.db.loginSession.findFirstOrThrow({ where: { userId: a.userId!, endedAt: null } })).id;
    // 4 dk işlem yok → kilit
    await S.t.db.loginSession.update({ where: { id: sid }, data: { lastSeenAt: new Date(Date.now() - 4 * 60_000) } });
    const l = await dev.agent.get('/api/sube/vardiyam');
    expect(l.status).toBe(423);
    expect(l.body.code).toBe('SCREEN_LOCKED');
    expect(JSON.stringify(l.body)).not.toMatch(/Kilit Ekran/);
    expect(ok(await dev.agent.get('/api/auth/ben')).user.locked).toBe(true);
    // Yanlış PIN deneme sayar; doğru PIN açar
    expect((await dev.agent.post('/api/auth/kilit-ac').send({ pin: '111222' })).status).toBe(401);
    ok(await dev.agent.post('/api/auth/kilit-ac').send({ pin: PIN }));
    expect((await dev.agent.get('/api/sube/vardiyam')).status).toBe(200);
    // Elle kilitleme
    ok(await dev.agent.post('/api/auth/kilitle'));
    expect((await dev.agent.get('/api/sube/vardiyam')).status).toBe(423);
    // 21 dk işlem yok → sunucu oturumu kapatır
    await S.t.db.loginSession.update({ where: { id: sid }, data: { lastSeenAt: new Date(Date.now() - 21 * 60_000) } });
    const e = await dev.agent.get('/api/sube/vardiyam');
    expect(e.status).toBe(401);
    expect(e.body.code).toBe('SESSION_ENDED');
    expect((await S.t.db.loginSession.findUniqueOrThrow({ where: { id: sid } })).endReason).toBe('IDLE');
    // Süre sınırları
    expect((await S.y.put(`/api/sube-ayarlari/${S.br}/hizli-giris`).send({ quickLoginEnabled: true, cardShiftOnly: false, terminalLockMinutes: 10, terminalCloseMinutes: 5 })).status).toBe(400);
  });

  it('kart oturumunda şube yöneticisi yetkisi yok; parola ile ek doğrulama sonrası açılır, kilitte düşer', async () => {
    const S = await setup('senaryo5-yukselt');
    await S.enable();
    const m = await S.staff('Müdür Yükselt Kişi', { manager: true });
    const dev = await S.device();
    const c = await S.activeCard(m.emp, dev);
    const r = await dev.login(c.qr);
    expect(r.user.permissions).not.toContain('branch_manager');
    expect(r.user.stepUpAvailable).toBe(true);
    expect((await dev.agent.get('/api/sube/ekip')).status).toBe(403);
    expect((await dev.agent.post('/api/auth/yonetici-dogrula').send({ password: 'yanlis-parola' })).status).toBe(401);
    ok(await dev.agent.post('/api/auth/yonetici-dogrula').send({ password: 'Sube-Parola-2026!' }));
    expect((await dev.agent.get('/api/sube/ekip')).status).toBe(200);
    ok(await dev.agent.post('/api/auth/kilitle'));
    ok(await dev.agent.post('/api/auth/kilit-ac').send({ pin: PIN }));
    expect((await dev.agent.get('/api/sube/ekip')).status).toBe(403);
    // Patron/merkez/finans hesabı kartla açılamaz: bu rollerin kartı hiç üretilemez (yukarıda), ayrıca karttaki rol değişirse reddedilir
  });
});

describe('09.23 kabul senaryosu 6: geçiş anahtarı (WebAuthn)', () => {
  it('meydan okuma, köken, RP kimliği, kullanıcı doğrulaması, tekrar kullanım ve sayaç denetlenir', async () => {
    const t = await freshTenant('passkey');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const auth = new SoftAuthenticator();
    const o = ok(await y.post('/api/auth/gecis-anahtari/kayit-secenekleri'));
    expect(o.options.rp.id).toBe('localhost');
    expect(o.options.authenticatorSelection.userVerification).toBe('required');
    expect((await y.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o.challengeId, label: 'Telefonum', response: auth.register(o.options.challenge, { origin: 'https://saldirgan.example' }) })).status).toBe(400);
    const o2 = ok(await y.post('/api/auth/gecis-anahtari/kayit-secenekleri'));
    ok(await y.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o2.challengeId, label: 'Telefonum', response: auth.register(o2.options.challenge) }), 201);
    expect((await y.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o2.challengeId, label: 'Tekrar', response: auth.register(o2.options.challenge) })).status).toBe(401);
    const list = ok(await y.get('/api/auth/gecis-anahtarlari'));
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/publicKey|credentialId|counter/);
    const anon = request.agent(app.getHttpServer());
    const a = ok(await anon.post('/api/auth/gecis-anahtari/secenekler'));
    const lg = ok(await anon.post('/api/auth/gecis-anahtari/giris').send({ challengeId: a.challengeId, response: auth.assert(a.options.challenge), durationMs: 2100 }));
    expect(lg.user).toMatchObject({ role: 'CENTER_ADMIN', via: 'PASSKEY' });
    expect((await anon.get('/api/panel')).status).toBe(200);
    const fresh = () => request(app.getHttpServer());
    expect((await fresh().post('/api/auth/gecis-anahtari/giris').send({ challengeId: a.challengeId, response: auth.assert(a.options.challenge) })).status).toBe(401);
    // Yanlış RP kimliği
    const ar = ok(await fresh().post('/api/auth/gecis-anahtari/secenekler'));
    const wrongRp = new SoftAuthenticator('saldirgan.example');
    expect((await fresh().post('/api/auth/gecis-anahtari/giris').send({ challengeId: ar.challengeId, response: wrongRp.assert(ar.options.challenge) })).status).toBe(401);
    const a2 = ok(await fresh().post('/api/auth/gecis-anahtari/secenekler'));
    expect((await fresh().post('/api/auth/gecis-anahtari/giris').send({ challengeId: a2.challengeId, response: auth.assert(a2.options.challenge, { counter: 1 }) })).body.code).toBe('PASSKEY_INVALID');
    const a3 = ok(await fresh().post('/api/auth/gecis-anahtari/secenekler'));
    expect((await fresh().post('/api/auth/gecis-anahtari/giris').send({ challengeId: a3.challengeId, response: auth.assert(a3.options.challenge, { uv: false }) })).body.code).toBe('PASSKEY_INVALID');
    const admin = await t.db.user.findFirstOrThrow({ where: { tenantId: t.tenantId, email: `yonetici@${t.slug}.test` } });
    await t.db.user.update({ where: { id: admin.id }, data: { status: 'DISABLED' } });
    const a4 = ok(await fresh().post('/api/auth/gecis-anahtari/secenekler'));
    expect((await fresh().post('/api/auth/gecis-anahtari/giris').send({ challengeId: a4.challengeId, response: auth.assert(a4.options.challenge) })).body.code).toBe('ACCOUNT_DISABLED');
    await t.db.user.update({ where: { id: admin.id }, data: { status: 'ACTIVE' } });
    const y2 = await login(app, `yonetici@${t.slug}.test`);
    ok(await y2.post(`/api/auth/gecis-anahtarlari/${list[0].id}/kaldir`));
    const a5 = ok(await fresh().post('/api/auth/gecis-anahtari/secenekler'));
    expect((await fresh().post('/api/auth/gecis-anahtari/giris').send({ challengeId: a5.challengeId, response: auth.assert(a5.options.challenge) })).body.code).toBe('PASSKEY_INVALID');
  });

  it('09.30: şube personelinde biyometri yok — geçiş anahtarı kaydı, kart + anahtar ve anahtarla ek doğrulama reddedilir; parola ve kart + PIN çalışır', async () => {
    const S = await setup('passkey-kart');
    const a = await S.staff('Telefon Sahibi Kişi');
    const dev = await S.device();
    await S.enable();
    const ca = await S.activeCard(a.emp, dev);
    const p = request.agent(app.getHttpServer());
    ok(await p.post('/api/auth/giris').send({ email: a.email, password: 'Sube-Parola-2026!' }));
    expect((await p.post('/api/auth/gecis-anahtari/kayit-secenekleri')).body.code).toBe('STAFF_NO_PASSKEY');
    expect((await p.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: '00000000-0000-0000-0000-000000000000', label: 'Telefon', response: {} })).status).toBeGreaterThanOrEqual(400);
    const phone = request.agent(app.getHttpServer());
    const st = await phone.post('/api/auth/kart/anahtar').send({ card: ca.qr, scanKey: key() });
    expect(st.body.code).toBe('STAFF_NO_PASSKEY');
    expect(JSON.stringify(st.body)).not.toMatch(/Telefon Sahibi/);
    expect(await S.t.db.passkeyCredential.count({ where: { tenantId: S.t.tenantId } })).toBe(0);
    // Kart + PIN girişi (ortak cihaz) etkilenmez
    await dev.login(ca.qr);
    expect(ok(await dev.agent.get('/api/auth/ben')).user.role).toBe('BRANCH_STAFF');
  });
});

describe('09.23 kabul senaryosu 7: girişler puantaj ve kasayı değiştirmez; özellik kapalıyken eski akışlar', () => {
  it('kart girişi çalışma, kasa veya teslim kaydı oluşturmaz; özellik kapalıyken parola ve şube bağlantısı çalışır', async () => {
    const S = await setup('senaryo7');
    const a = await S.staff('Puantaj Kontrol Kişi');
    // Özellik kapalı (varsayılan): parola girişi çalışır, kart okutulamaz
    const pw = request.agent(app.getHttpServer());
    const lg = ok(await pw.post('/api/auth/giris').send({ email: a.email, password: 'Sube-Parola-2026!' }));
    expect(lg.home).toBe('/sube');
    expect((await pw.get('/api/sube/vardiyam')).status).toBe(200);
    const dev = await S.device();
    const c = await S.issue(a.emp);
    expect((await dev.scan(c.qr)).body.code).toBe('QUICK_LOGIN_BRANCH_OFF');
    expect(ok(await S.y.get('/api/giris-kartlari')).branches.find((b: { id: string }) => b.id === S.br).quickLoginEnabled).toBe(false);
    // Açılınca kart girişi; sayılar değişmez
    await S.enable();
    const count = async () => ({
      work: await S.t.db.workRecord.count({ where: { tenantId: S.t.tenantId } }),
      cash: await S.t.db.cashCount.count({ where: { tenantId: S.t.tenantId } }),
      hand: await S.t.db.cashHandover.count({ where: { tenantId: S.t.tenantId } }),
      journal: await S.t.db.journal.count({ where: { tenantId: S.t.tenantId } }),
    });
    const before = await count();
    const s = ok(await dev.scan(c.qr));
    ok(await dev.verify(s.requestId, { activationCode: c.activationCode, newPin: PIN }));
    ok(await dev.logout());
    await dev.login(c.qr);
    ok(await dev.agent.post('/api/auth/kilitle'));
    ok(await dev.agent.post('/api/auth/kilit-ac').send({ pin: PIN }));
    ok(await dev.logout());
    expect(await count()).toEqual(before);
    // QR okutma, oturum ve çalışma kaydı bağımsız: yalnız okutma oturum açmaz; parola girişi okutma yazmaz
    const rows = async () => ({
      req: await S.t.db.quickLoginRequest.count({ where: { tenantId: S.t.tenantId, userId: a.userId! } }),
      ses: await S.t.db.loginSession.count({ where: { tenantId: S.t.tenantId, userId: a.userId! } }),
      work: await S.t.db.workRecord.count({ where: { tenantId: S.t.tenantId } }),
    });
    const r0 = await rows();
    const only = ok(await dev.scan(c.qr));
    ok(await dev.agent.post('/api/auth/kart/vazgec').send({ requestId: only.requestId }));
    const r1 = await rows();
    expect(r1).toEqual({ ...r0, req: r0.req + 1 });
    ok(await request.agent(app.getHttpServer()).post('/api/auth/giris').send({ email: a.email, password: 'Sube-Parola-2026!' }));
    const r2 = await rows();
    expect(r2).toEqual({ ...r1, ses: r1.ses + 1 });
    // Oturum kapanınca okutma kaydı ve çalışma kaydı değişmez
    await dev.login(c.qr);
    const r3 = await rows();
    ok(await dev.logout());
    expect(await rows()).toEqual(r3);
    // Yayından önce açılmış oturumlar (oturum kimliği olmayan çerez) çalışmaya devam eder
    const u = await S.t.db.user.findUniqueOrThrow({ where: { id: a.userId! } });
    const legacy = app.get(AuthService).issue(S.t.tenantId, u.id, u.scopeVersion, undefined, undefined as unknown as string);
    expect(JSON.parse(Buffer.from(legacy.split('.')[1], 'base64url').toString()).sid).toBeUndefined();
    const lm = await request(app.getHttpServer()).get('/api/auth/ben').set('Cookie', `${COOKIE_NAME}=${legacy}`);
    expect(lm.status).toBe(200);
    // Ortam anahtarı kapalıysa hızlı giriş tümden kapanır, parola girişi sürer
    const off = await makeApp({ QUICK_LOGIN: 'off', QUICK_LOGIN_IP_PER_MIN: '100000' });
    try {
      const d2 = request.agent(off.getHttpServer());
      expect((await d2.post('/api/auth/cihaz/sinama')).status).toBe(503);
      ok(await request.agent(off.getHttpServer()).post('/api/auth/giris').send({ email: a.email, password: 'Sube-Parola-2026!' }));
    } finally {
      await off.close();
    }
  });
});

describe('Paket 10.1: kart ve cihaz doğrulama uçları sır açığa çıkarmaz', () => {
  it('eşleştirme, sınama, okutma, hatalı/doğru PIN, vazgeç, tekrar ve geçiş anahtarı seçenekleri: yanıt gövdesi ve başlıkları sır içermez; tekrar kullanım reddedilir', async () => {
    const { t, enable, staff, issue, device, activeCard } = await setup('p101-sir');
    await enable();
    const seen: request.Response[] = [];
    const rec = (r: request.Response) => (seen.push(r), r);
    const a = await staff('Sır Testi Personeli');
    const dev = await device();
    const c = await activeCard(a.emp, dev);
    const n = rec(await dev.agent.post('/api/auth/cihaz/sinama'));
    expect(n.status).toBe(200);
    const s = rec(await dev.scan(c.qr));
    expect(s.status).toBe(200);
    rec(await dev.verify(s.body.requestId, { pin: '000000' }));
    const okv = rec(await dev.verify(s.body.requestId, { pin: PIN }));
    expect(okv.status).toBe(200);
    // Aynı doğrulama isteği ikinci kez kullanılamaz
    const replay = rec(await dev.verify(s.body.requestId, { pin: PIN }));
    expect(replay.status).toBeGreaterThanOrEqual(400);
    rec(await dev.logout());
    // Aynı sınama (nonce) ikinci kez kullanılamaz
    const proof = await dev.proof();
    rec(await dev.agent.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: key(), proof }));
    const reuse = rec(await dev.agent.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: key(), proof }));
    expect(reuse.status).toBeGreaterThanOrEqual(400);
    const s2 = rec(await dev.scan(c.qr));
    rec(await dev.agent.post('/api/auth/kart/vazgec').send({ requestId: s2.body.requestId }));
    rec(await dev.agent.get('/api/auth/cihaz'));
    rec(await request.agent(app.getHttpServer()).post('/api/auth/gecis-anahtari/secenekler'));
    // Bilinmeyen kart ve cihazsız istek
    rec(await dev.scan(`DJF1.${randomBytes(32).toString('base64url')}`));
    rec(await request.agent(app.getHttpServer()).post('/api/auth/kart/okut').send({ card: c.qr, scanKey: key() }));
    const all = seen.map((r) => `${JSON.stringify(r.headers)}\n${r.text}`).join('\n');
    expect(all).not.toMatch(SECRET_RE);
    expect(all).not.toContain(c.qr.slice(5));
    expect(all).not.toContain(c.activationCode);
    expect(all).not.toContain(PIN);
    expect(all).not.toMatch(/passwordHash|prisma|SELECT |\.ts:\d+/i);
    expect(all).not.toContain(t.tenantId);
    // Okutma yanıtında kart numarası maskeli
    expect(s.body.card).toMatch(/^•••• [A-Z0-9]{4}$/);
    void issue;
  });
});
