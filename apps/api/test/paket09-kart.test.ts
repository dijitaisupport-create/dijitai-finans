/**
 * Paket 09.23: kişisel QR kart + kısa PIN, yetkili şube cihazı, geçiş anahtarı, kart yönetimi ve giriş istatistikleri.
 * Gerçek PostgreSQL + HTTP API, sentetik veri. Güvenlik (olumsuz) senaryoları ağırlıktadır.
 */
import * as core from '@dijitai-finans/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp } from './helpers';
import { SoftAuthenticator } from './webauthn-soft';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ QUICK_LOGIN_IP_PER_MIN: '100000' });
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const today = core.todayInTz('Europe/Istanbul');
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const branchOf = async (t: T, businessId: string) => (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId, validTo: null } }))!.branchId;
const tokenOf = (path: string) => path.split('#')[1].split('=')[1];
const SECRET_RE = /tokenHash|pinHash|activationHash|secretHash|pairHash|scrypt\$/;

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const A = t.businesses.A;
  const br = await branchOf(t, A);
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  const mkEmp = async (name: string, branchId = br, businessId = A) => ok(await y.post('/api/personel').send({ businessId, branchId, fullName: name, title: 'Personel', monthlySalary: '30000.00', startDate: '2026-01-01' })).id as string;
  const pairDevice = async (branchId = br, label = 'Kasa tableti') => {
    const d = ok(await y.post('/api/sube-cihazlari').send({ branchId, label }));
    const agent = request.agent(app.getHttpServer());
    const p = await agent.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d.path), platform: 'Test' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    return { agent, id: d.id as string, pairToken: tokenOf(d.path) };
  };
  const issue = async (employeeId: string, createAccount = true) => {
    const r = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [employeeId], createAccount }));
    expect(r.skipped).toEqual([]);
    return { ...r.issued[0], token: tokenOf(r.issued[0].path) } as { cardId: string; cardNo: string; activationCode: string; token: string; path: string };
  };
  return { t, y, A, br, otherBr, mkEmp, pairDevice, issue };
}

describe('09.23 yetkili şube cihazı', () => {
  it('eşleştirme tek kullanımlık ve 15 dk; iptal edilen cihaz tanınmaz', async () => {
    const { t, y, br } = await setup('kart-cihaz');
    const d = ok(await y.post('/api/sube-cihazlari').send({ branchId: br, label: 'Kasa tableti' }));
    expect(d.path).toMatch(/^\/sube\/cihaz#e=/);
    const dev = request.agent(app.getHttpServer());
    expect((await dev.get('/api/auth/cihaz')).body).toEqual({ trusted: false });
    const p = ok(await dev.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d.path) }), 200);
    expect(p.branchName).toBeTruthy();
    expect(JSON.stringify(p)).not.toMatch(SECRET_RE);
    expect((await dev.get('/api/auth/cihaz')).body).toMatchObject({ trusted: true, label: 'Kasa tableti' });
    // ikinci kullanım reddedilir
    const again = request.agent(app.getHttpServer());
    expect((await again.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d.path) })).status).toBe(401);
    // süresi dolmuş bağlantı
    const d2 = ok(await y.post('/api/sube-cihazlari').send({ branchId: br, label: 'Eski bağlantı' }));
    await t.db.branchDevice.update({ where: { id: d2.id }, data: { pairExpiresAt: new Date(Date.now() - 1000) } });
    expect((await again.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d2.path) })).body.code).toBe('PAIR_INVALID');
    // iptal
    ok(await y.post(`/api/sube-cihazlari/${d.id}/iptal`), 200);
    expect((await dev.get('/api/auth/cihaz')).body).toEqual({ trusted: false });
    // liste gizli değer içermez
    const list = ok(await y.get('/api/giris-kartlari'), 200);
    expect(JSON.stringify(list)).not.toMatch(SECRET_RE);
    expect(list.devices.find((x: { id: string }) => x.id === d.id).status).toBe('REVOKED');
  });
});

describe('09.23 kişisel kart + PIN', () => {
  it('ilk etkinleştirme, PIN, kilit, kilit açma; oturum yalnız şube paneli', async () => {
    const { t, y, mkEmp, pairDevice, issue } = await setup('kart-pin');
    const emp = await mkEmp('Ayşe Kartlı Yılmaz');
    const card = await issue(emp);
    expect(card.cardNo).toMatch(/^DK-/);
    expect(card.activationCode).toMatch(/^\d{6}$/);
    // Kart ve kod veritabanında açık tutulmaz, denetim kaydına yazılmaz
    const row = await t.db.staffLoginCard.findUniqueOrThrow({ where: { id: card.cardId } });
    expect(row.tokenHash).not.toContain(card.token);
    expect(row.activationHash).not.toContain(card.activationCode);
    const audits = JSON.stringify(await t.db.auditLog.findMany({ where: { tenantId: t.tenantId } }));
    expect(audits).not.toContain(card.token);
    expect(audits).not.toContain(card.activationCode);

    // Yetkili cihaz olmadan kart kullanılamaz ve kişi bilgisi dönmez
    const anon = request.agent(app.getHttpServer());
    const noDev = await anon.post('/api/auth/kart/kontrol').send({ token: card.token });
    expect(noDev.status).toBe(401);
    expect(noDev.body.code).toBe('DEVICE_REQUIRED');
    expect(JSON.stringify(noDev.body)).not.toContain('Ayşe');
    expect((await anon.post('/api/auth/kart').send({ token: card.token, pin: '4826' })).body.code).toBe('DEVICE_REQUIRED');

    const { agent: dev } = await pairDevice();
    const pv = ok(await dev.post('/api/auth/kart/kontrol').send({ token: card.token }), 200);
    expect(pv).toMatchObject({ name: 'Ayşe Y.', needsActivation: true, lockedUntil: null });
    expect(JSON.stringify(pv)).not.toMatch(/Kartlı|Yılmaz|maaş|salary/i);

    // Etkinleştirme: kod + yeni PIN zorunlu; zayıf PIN reddedilir (deneme sayılmaz)
    expect((await dev.post('/api/auth/kart').send({ token: card.token, pin: '4826' })).body.code).toBe('ACTIVATION_REQUIRED');
    expect((await dev.post('/api/auth/kart').send({ token: card.token, activationCode: card.activationCode, newPin: '1234' })).body.code).toBe('PIN_WEAK');
    const wrongCode = card.activationCode === '000000' ? '111111' : '000000';
    const wa = await dev.post('/api/auth/kart').send({ token: card.token, activationCode: wrongCode, newPin: '4826' });
    expect(wa.status).toBe(401);
    expect(wa.body).toMatchObject({ code: 'ACTIVATION_WRONG', details: { attemptsLeft: 4 } });
    const act = ok(await dev.post('/api/auth/kart').send({ token: card.token, activationCode: card.activationCode, newPin: '4826', durationMs: 5200 }), 200);
    expect(act.home).toBe('/sube');
    expect(act.user).toMatchObject({ role: 'BRANCH_STAFF', via: 'CARD', sharedDevice: true });
    expect(act.greeting).toBe('Ayşe Y.');
    // Ortak cihazda kişisel geçiş anahtarı eklenemez
    expect((await dev.post('/api/auth/gecis-anahtari/kayit-secenekleri')).body.code).toBe('SHARED_DEVICE');
    // Etkinleştirme kodu ikinci kez kullanılamaz (artık PIN istenir)
    expect((await dev.get('/api/sube/durum')).status).toBe(200);
    for (const p of ['/api/panel', '/api/hareketler', '/api/personel', '/api/giris-kartlari', '/api/giris-istatistikleri', '/api/ozet']) expect((await dev.get(p)).status, p).toBe(403);

    // Hatalı PIN: 4 hata → kalan 1, 5. hata kilitler; kilitliyken doğru PIN de reddedilir
    for (let i = 1; i <= 4; i++) {
      const r = await dev.post('/api/auth/kart').send({ token: card.token, pin: '7391' });
      expect(r.status).toBe(401);
      expect(r.body.details.attemptsLeft).toBe(5 - i);
    }
    const lock = await dev.post('/api/auth/kart').send({ token: card.token, pin: '7391' });
    expect(lock.status).toBe(423);
    expect(lock.body.code).toBe('CARD_LOCKED');
    expect((await dev.post('/api/auth/kart').send({ token: card.token, pin: '4826' })).status).toBe(423);
    ok(await y.post(`/api/giris-kartlari/${card.cardId}/kilidi-ac`), 200);
    const good = ok(await dev.post('/api/auth/kart').send({ token: card.token, pin: '4826', durationMs: 3100 }), 200);
    expect(good.user.via).toBe('CARD');

    // PIN değiştirme (mevcut PIN gerekir)
    expect((await dev.post('/api/auth/kart/pin').send({ currentPin: '9999', newPin: '5038' })).body.code).toBe('PIN_WRONG');
    expect((await dev.post('/api/auth/kart/pin').send({ currentPin: '4826', newPin: '1111' })).body.code).toBe('PIN_WEAK');
    ok(await dev.post('/api/auth/kart/pin').send({ currentPin: '4826', newPin: '5038' }), 200);
    ok(await dev.post('/api/auth/kart').send({ token: card.token, pin: '5038' }), 200);

    // PIN sıfırlama: yeni etkinleştirme kodu, eski PIN geçmez
    const rs = ok(await y.post(`/api/giris-kartlari/${card.cardId}/pin-sifirla`), 200);
    expect(rs.activationCode).toMatch(/^\d{6}$/);
    expect((await dev.post('/api/auth/kart').send({ token: card.token, pin: '5038' })).body.code).toBe('ACTIVATION_REQUIRED');
    ok(await dev.post('/api/auth/kart').send({ token: card.token, activationCode: rs.activationCode, newPin: '6142' }), 200);

    // Personel kartındaki bölüm ve istatistikler: yöntem, süre ortancası, kilit; gizli değer yok
    const pe = ok(await y.get(`/api/giris-kartlari/personel/${emp}`), 200);
    expect(pe.cards[0]).toMatchObject({ status: 'ACTIVE', needsActivation: false });
    const st = ok(await y.get('/api/giris-istatistikleri'), 200);
    const cardM = st.byMethod.find((m: { method: string }) => m.method === 'CARD');
    expect(cardM.ok).toBe(4);
    expect(cardM.medianMs).toBe(4150);
    expect(st.lockouts).toBe(1);
    expect(st.failReasons.map((r: { reason: string }) => r.reason)).toEqual(expect.arrayContaining(['PIN_WRONG', 'CARD_LOCKED_NOW', 'CARD_LOCKED', 'ACTIVATION_WRONG', 'ACTIVATION_REQUIRED']));
    expect(JSON.stringify(st)).not.toMatch(SECRET_RE);
    expect(JSON.stringify(st)).not.toMatch(/"ip"|::ffff|127\.0\.0\.1/);
    expect(JSON.stringify(st)).not.toContain(card.token);
  });

  it('iptal, kayıp ve yeni kart eski oturumu kapatır; cihaz iptali oturumu kapatır', async () => {
    const { y, mkEmp, pairDevice, issue } = await setup('kart-iptal');
    const emp = await mkEmp('Mehmet Kayıp');
    const c1 = await issue(emp);
    const { agent: dev, id: devId } = await pairDevice();
    ok(await dev.post('/api/auth/kart').send({ token: c1.token, activationCode: c1.activationCode, newPin: '4826' }), 200);
    expect((await dev.get('/api/sube/durum')).status).toBe(200);
    // Yeni kart: eski kart "yenisiyle değiştirildi", eski oturum kapanır
    const c2 = await issue(emp);
    const s = await dev.get('/api/sube/durum');
    expect(s.status).toBe(401);
    expect(s.body.code).toBe('CARD_REVOKED');
    expect((await dev.post('/api/auth/kart').send({ token: c1.token, pin: '4826' })).body.code).toBe('CARD_REVOKED');
    ok(await dev.post('/api/auth/kart').send({ token: c2.token, activationCode: c2.activationCode, newPin: '4826' }), 200);
    // Kayıp bildirimi
    ok(await y.post(`/api/giris-kartlari/${c2.cardId}/iptal`).send({ status: 'LOST' }), 200);
    expect((await dev.get('/api/sube/durum')).status).toBe(401);
    const lost = await dev.post('/api/auth/kart/kontrol').send({ token: c2.token });
    expect(lost.status).toBe(401);
    expect(lost.body.message).toContain('kayıp');
    // Cihaz iptali: o cihazdan açılmış oturum kapanır
    const c3 = await issue(emp);
    ok(await dev.post('/api/auth/kart').send({ token: c3.token, activationCode: c3.activationCode, newPin: '4826' }), 200);
    ok(await y.post(`/api/sube-cihazlari/${devId}/iptal`), 200);
    const r = await dev.get('/api/sube/durum');
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('DEVICE_REVOKED');
    expect((await dev.post('/api/auth/kart').send({ token: c3.token, pin: '4826' })).body.code).toBe('DEVICE_REQUIRED');
  });

  it('başka şubenin cihazı, başka müşteri, pasif personel, merkez rolü ve yetkisiz roller reddedilir', async () => {
    const { t, y, otherBr, mkEmp, pairDevice, issue } = await setup('kart-sinir');
    const emp = await mkEmp('Zümrüt Sınırtest');
    const card = await issue(emp);
    // Başka şubenin cihazı
    const { agent: other } = await pairDevice(otherBr, 'Diğer şube');
    const r = await other.post('/api/auth/kart').send({ token: card.token, activationCode: card.activationCode, newPin: '4826' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('BRANCH_NOT_ALLOWED');
    // Başka müşterinin cihazı: kart tanınmaz, ad sızmaz
    const t2 = await freshTenant('kart-baska');
    const y2 = await login(app, `yonetici@${t2.slug}.test`);
    const b2 = await branchOf(t2, t2.businesses.A);
    const d2 = ok(await y2.post('/api/sube-cihazlari').send({ branchId: b2, label: 'Başka müşteri' }));
    const dev2 = request.agent(app.getHttpServer());
    ok(await dev2.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d2.path) }), 200);
    const x = await dev2.post('/api/auth/kart/kontrol').send({ token: card.token });
    expect(x.status).toBe(401);
    expect(x.body.code).toBe('CARD_INVALID');
    expect(JSON.stringify(x.body)).not.toContain('Zümrüt');
    // İkinci müşteri yöneticisi birinci müşterinin kartını göremez/iptal edemez
    expect((await y2.post(`/api/giris-kartlari/${card.cardId}/iptal`).send({ status: 'REVOKED' })).status).toBe(404);
    expect(JSON.stringify(ok(await y2.get('/api/giris-kartlari'), 200))).not.toContain('Zümrüt');
    // Pasif personel
    const { agent: dev } = await pairDevice();
    await t.db.employee.update({ where: { id: emp }, data: { active: false } });
    expect((await dev.post('/api/auth/kart').send({ token: card.token, activationCode: card.activationCode, newPin: '4826' })).body.code).toBe('EMPLOYEE_INACTIVE');
    // Merkez rolündeki hesaba kart verilmez
    const fin = await mkEmp('Finans Kartsız');
    ok(await y.post(`/api/personel/${fin}/kullanici`).send({ email: `fk-${t.slug}@x.test`, role: 'FINANCE_STAFF', scopes: [{ businessId: t.businesses.A }], mode: 'PASSWORD', password: 'Finans-Gecici-2026!' }));
    const sk = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [fin] }));
    expect(sk.issued).toEqual([]);
    expect(sk.skipped[0].reason).toContain('şube personeli');
    // Hesabı olmayan personel için "hesap aç" seçilmezse kart üretilmez
    const nn = await mkEmp('Hesapsız Kişi');
    expect(ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [nn] })).skipped[0].reason).toContain('hesap');
    // Yetkisiz roller
    for (const u of [`finans1@${t.slug}.test`, `patron@${t.slug}.test`]) {
      const a = await login(app, u);
      for (const p of ['/api/giris-kartlari', '/api/giris-istatistikleri', `/api/giris-kartlari/personel/${emp}`]) expect((await a.get(p)).status, `${u} ${p}`).toBe(403);
      expect((await a.post('/api/giris-kartlari/uret').send({ employeeIds: [emp], createAccount: true })).status).toBe(403);
      expect((await a.post('/api/sube-cihazlari').send({ branchId: otherBr, label: 'Yetkisiz' })).status).toBe(403);
    }
    // Kart üretimi yönetici kapsamını aşamaz: sınırlı kapsamlı yönetici diğer işletmenin personeline kart üretemez
    const limited = `sinirli-${t.slug}@x.test`;
    ok(await y.post('/api/kullanicilar').send({ email: limited, name: 'Sınırlı Yönetici', role: 'CENTER_ADMIN', password: 'Sinirli-Yonetici-2026!', permissions: ['manage_users'], scopes: [{ businessId: t.businesses.B }] }));
    const l = await login(app, limited, 'Sinirli-Yonetici-2026!');
    expect(ok(await l.post('/api/giris-kartlari/uret').send({ employeeIds: [nn], createAccount: true })).skipped[0].reason).toBe('Personel bulunamadı');
  });

  it('şube yöneticisi yalnız kendi şubesinde kayıp bildirir; kart üretemez', async () => {
    const { t, y, br, otherBr, mkEmp, issue } = await setup('kart-mudur');
    const PW = 'Mudur-Sube-2026!';
    const email = `mgr-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Şube Müdürü', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_manager'], scopes: [{ branchId: br }] }));
    const m = request.agent(app.getHttpServer());
    ok(await m.post('/api/auth/giris').send({ email, password: PW }), 200);
    const mine = await mkEmp('Kendi Şubem');
    const theirs = await mkEmp('Öteki Şube', otherBr, (await t.db.branchAssignment.findFirst({ where: { branchId: otherBr, validTo: null } }))!.businessId);
    await issue(mine);
    await issue(theirs);
    const team = ok(await m.get('/api/sube/ekip'), 200);
    const row = team.people.find((p: { id: string }) => p.id === mine);
    expect(row.card).toMatchObject({ state: 'AWAITING_ACTIVATION', stateLabel: 'Etkinleştirilmedi' });
    expect(JSON.stringify(team)).not.toMatch(SECRET_RE);
    expect((await m.post(`/api/sube/ekip/${theirs}/kart-kayip`).send({})).status).toBe(403);
    ok(await m.post(`/api/sube/ekip/${mine}/kart-kayip`).send({}), 200);
    expect((await t.db.staffLoginCard.findFirstOrThrow({ where: { employeeId: mine }, orderBy: { createdAt: 'desc' } })).status).toBe('LOST');
    expect((await m.post('/api/giris-kartlari/uret').send({ employeeIds: [mine], createAccount: true })).status).toBe(403);
    expect((await m.get('/api/giris-kartlari')).status).toBe(403);
  });

  it('vardiya politikası: açıkken yalnız yayımlanmış vardiya penceresinde kartla giriş', async () => {
    const { t, y, br, mkEmp, pairDevice, issue } = await setup('kart-vardiya');
    const emp = await mkEmp('Vardiya Kartlı');
    const card = await issue(emp);
    const { agent: dev } = await pairDevice();
    ok(await y.put(`/api/sube-ayarlari/${br}/kart-politikasi`).send({ cardShiftOnly: true }), 200);
    const r = await dev.post('/api/auth/kart').send({ token: card.token, activationCode: card.activationCode, newPin: '4826' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('SHIFT_REQUIRED');
    // PIN doğruydu: deneme sayacı artmadı; etkinleştirme tamamlandı
    const row = await t.db.staffLoginCard.findUniqueOrThrow({ where: { id: card.cardId } });
    expect(row.failedCount).toBe(0);
    // Yayımlanmış vardiya (şu an ± pencere)
    const now = core.localNowIso('Europe/Istanbul');
    const ts = (iso: string) => new Date(`${iso}:00.000Z`);
    const add = (iso: string, m: number) => new Date(ts(iso).getTime() + m * 60_000);
    const w = await t.db.scheduleWeek.create({ data: { tenantId: t.tenantId, branchId: br, weekStart: new Date(`${core.weekStartOf(today)}T00:00:00.000Z`), status: 'DRAFT' } });
    const start = add(now, -30);
    await t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId: br, employeeId: emp, workDate: new Date(`${start.toISOString().slice(0, 10)}T00:00:00.000Z`), kind: 'WORK', startsAt: start, endsAt: add(now, 240) } });
    // Taslak program sayılmaz
    expect((await dev.post('/api/auth/kart').send({ token: card.token, pin: '4826' })).body.code).toBe('SHIFT_REQUIRED');
    await t.db.scheduleWeek.update({ where: { id: w.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } });
    const okr = ok(await dev.post('/api/auth/kart').send({ token: card.token, pin: '4826' }), 200);
    expect(okr.shift).toBeTruthy();
    const ev = await t.db.loginEvent.findFirstOrThrow({ where: { tenantId: t.tenantId, result: 'OK', method: 'CARD' } });
    expect(ev.withinShift).toBe(true);
    // Politika kapalıyken vardiya dışı giriş olur ve istatistikte "vardiya dışı" sayılır
    ok(await y.put(`/api/sube-ayarlari/${br}/kart-politikasi`).send({ cardShiftOnly: false }), 200);
    // Bugün, şu andan en az 90 dk uzak bir vardiya
    const far = now.slice(11) >= '02:00' ? `${today}T00:00` : `${today}T23:00`;
    await t.db.workShift.deleteMany({ where: { weekId: w.id } });
    await t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId: br, employeeId: emp, workDate: new Date(`${today}T00:00:00.000Z`), kind: 'WORK', startsAt: ts(far), endsAt: add(far, 30) } });
    ok(await dev.post('/api/auth/kart').send({ token: card.token, pin: '4826' }), 200);
    const st = ok(await y.get('/api/giris-istatistikleri'), 200);
    expect(st.byBranch.find((b: { branchId: string }) => b.branchId === br)).toMatchObject({ card: 2, outsideShift: 1 });
  });

  it('QR zorunlu şubede yetkili cihaz bağlantının yerine geçer (parola girişi)', async () => {
    const { t, y, br, pairDevice } = await setup('kart-qr');
    const PW = 'Qr-Zorunlu-2026!';
    const email = `qr-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Qr Personel', role: 'BRANCH_STAFF', password: PW, scopes: [{ branchId: br }] }));
    await t.db.branchSetting.upsert({ where: { tenantId_branchId: { tenantId: t.tenantId, branchId: br } }, create: { tenantId: t.tenantId, branchId: br, requireQr: true }, update: { requireQr: true } });
    const plain = request.agent(app.getHttpServer());
    expect((await plain.post('/api/auth/giris').send({ email, password: PW })).body.code).toBe('QR_REQUIRED');
    const { agent: dev } = await pairDevice();
    const r = ok(await dev.post('/api/auth/giris').send({ email, password: PW }), 200);
    expect(r.user).toMatchObject({ branchId: br, sharedDevice: true, via: 'PASSWORD' });
  });
});

describe('09.23 geçiş anahtarı', () => {
  it('kayıt, giriş, sayaç, yanlış köken, tek kullanımlık meydan okuma, kaldırma ve kapalı hesap', async () => {
    const t = await freshTenant('passkey');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const auth = new SoftAuthenticator();
    const o = ok(await y.post('/api/auth/gecis-anahtari/kayit-secenekleri'), 200);
    expect(o.options.rp.id).toBe('localhost');
    expect(o.options.authenticatorSelection.userVerification).toBe('required');
    // Yanlış köken reddedilir
    const bad = await y.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o.challengeId, label: 'Telefonum', response: auth.register(o.options.challenge, { origin: 'https://saldirgan.example' }) });
    expect(bad.status).toBe(400);
    const o2 = ok(await y.post('/api/auth/gecis-anahtari/kayit-secenekleri'), 200);
    ok(await y.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o2.challengeId, label: 'Telefonum', response: auth.register(o2.options.challenge) }));
    // aynı meydan okuma ikinci kez kullanılamaz
    expect((await y.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o2.challengeId, label: 'Tekrar', response: auth.register(o2.options.challenge) })).status).toBe(401);
    const list = ok(await y.get('/api/auth/gecis-anahtarlari'), 200);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/publicKey|credentialId|counter/);

    // Giriş
    const anon = request.agent(app.getHttpServer());
    const a = ok(await anon.post('/api/auth/gecis-anahtari/secenekler'), 200);
    expect(a.options.allowCredentials ?? []).toEqual([]);
    const lg = ok(await anon.post('/api/auth/gecis-anahtari/giris').send({ challengeId: a.challengeId, response: auth.assert(a.options.challenge), durationMs: 2100 }), 200);
    expect(lg.user).toMatchObject({ role: 'CENTER_ADMIN', via: 'PASSKEY' });
    expect(lg.home).toBe('/panel');
    expect((await anon.get('/api/panel')).status).toBe(200);
    // Meydan okuma tekrar kullanılamaz
    expect((await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/giris').send({ challengeId: a.challengeId, response: auth.assert(a.options.challenge) })).status).toBe(401);
    // Sayaç geri giderse (kopyalanmış anahtar) reddedilir
    const a2 = ok(await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/secenekler'), 200);
    expect((await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/giris').send({ challengeId: a2.challengeId, response: auth.assert(a2.options.challenge, { counter: 1 }) })).body.code).toBe('PASSKEY_INVALID');
    // Kullanıcı doğrulaması (UV) zorunlu
    const a3 = ok(await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/secenekler'), 200);
    expect((await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/giris').send({ challengeId: a3.challengeId, response: auth.assert(a3.options.challenge, { uv: false }) })).body.code).toBe('PASSKEY_INVALID');
    // Hesap kapatılırsa geçiş anahtarı da açmaz
    const admin = await t.db.user.findFirstOrThrow({ where: { tenantId: t.tenantId, email: `yonetici@${t.slug}.test` } });
    await t.db.user.update({ where: { id: admin.id }, data: { status: 'DISABLED' } });
    const a4 = ok(await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/secenekler'), 200);
    expect((await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/giris').send({ challengeId: a4.challengeId, response: auth.assert(a4.options.challenge) })).body.code).toBe('ACCOUNT_DISABLED');
    await t.db.user.update({ where: { id: admin.id }, data: { status: 'ACTIVE' } });
    // Kaldırılan anahtar tanınmaz
    const y2 = await login(app, `yonetici@${t.slug}.test`);
    ok(await y2.post(`/api/auth/gecis-anahtarlari/${list[0].id}/kaldir`), 200);
    const a5 = ok(await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/secenekler'), 200);
    expect((await request(app.getHttpServer()).post('/api/auth/gecis-anahtari/giris').send({ challengeId: a5.challengeId, response: auth.assert(a5.options.challenge) })).body.code).toBe('PASSKEY_UNKNOWN');
    const ev = await t.db.loginEvent.findMany({ where: { tenantId: t.tenantId, method: 'PASSKEY' } });
    expect(ev.filter((e) => e.result === 'OK')).toHaveLength(1);
  });

  it('şube personeli geçiş anahtarıyla yetkili cihazda o şubeye girer; QR zorunluysa cihazsız giremez', async () => {
    const t = await freshTenant('passkey-sube');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: t.businesses.A, validTo: null } }))!.branchId;
    const PW = 'Gecis-Sube-2026!';
    const email = `gs-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Geçiş Personel', role: 'BRANCH_STAFF', password: PW, scopes: [{ branchId: br }] }));
    const s = request.agent(app.getHttpServer());
    ok(await s.post('/api/auth/giris').send({ email, password: PW }), 200);
    const auth = new SoftAuthenticator();
    const o = ok(await s.post('/api/auth/gecis-anahtari/kayit-secenekleri'), 200);
    ok(await s.post('/api/auth/gecis-anahtari/kayit').send({ challengeId: o.challengeId, label: 'Telefon', response: auth.register(o.options.challenge) }));
    await t.db.branchSetting.upsert({ where: { tenantId_branchId: { tenantId: t.tenantId, branchId: br } }, create: { tenantId: t.tenantId, branchId: br, requireQr: true }, update: { requireQr: true } });
    const anon = request.agent(app.getHttpServer());
    const a = ok(await anon.post('/api/auth/gecis-anahtari/secenekler'), 200);
    expect((await anon.post('/api/auth/gecis-anahtari/giris').send({ challengeId: a.challengeId, response: auth.assert(a.options.challenge) })).body.code).toBe('QR_REQUIRED');
    const d = ok(await y.post('/api/sube-cihazlari').send({ branchId: br, label: 'Kasa' }));
    const dev = request.agent(app.getHttpServer());
    ok(await dev.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d.path) }), 200);
    const b = ok(await dev.post('/api/auth/gecis-anahtari/secenekler'), 200);
    const r = ok(await dev.post('/api/auth/gecis-anahtari/giris').send({ challengeId: b.challengeId, response: auth.assert(b.options.challenge) }), 200);
    expect(r.user).toMatchObject({ role: 'BRANCH_STAFF', branchId: br, via: 'PASSKEY', sharedDevice: true });
    expect(r.home).toBe('/sube');
  });
});
