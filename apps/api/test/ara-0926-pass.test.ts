/**
 * Ara paket 09.26: Dijitai Pass fiziksel kart envanteri, kişiye atama, iade ile devir (A → B) ve sayaçların ayrılığı.
 * Kabul senaryoları 10–11 (docs/ara-09-24-09-29/ISTEK.md §3). Kart güvenliği 09.23 akışının aynısıdır.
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


describe('09.26 Dijitai Pass', () => {
  it('10: kart A → B devrinde eski QR ve oturumlar geçersiz olur; yeni kişi bağımsız PIN alır; geçmiş değişmez', async () => {
    const { t, y, A, enable, staff, device } = await setup('pass10');
    await enable();
    const a = await staff('Ali Pass Birinci');
    const b = await staff('Banu Pass İkinci');
    const dev = await device();
    const gen = ok(await y.post('/api/dijitai-pass/uret').send({ businessId: A, count: 2 }), 201);
    expect(gen.serials).toEqual(['DP-000001', 'DP-000002']);
    const list0 = ok(await y.get('/api/dijitai-pass'));
    const p1 = list0.passes.find((p: { serialNo: string }) => p.serialNo === 'DP-000001');
    expect(p1).toMatchObject({ status: 'IN_STOCK', statusLabel: 'Boşta', holder: null });
    // A'ya ata, etkinleştir, giriş yap
    const ca = ok(await y.post(`/api/dijitai-pass/${p1.id}/ata`).send({ employeeId: a.emp }), 201);
    expect(ca.serialNo).toBe('DP-000001');
    expect((await y.post(`/api/dijitai-pass/${p1.id}/ata`).send({ employeeId: b.emp })).body.code).toBe('PASS_STATE');
    const sa = ok(await dev.scan(ca.qr));
    ok(await dev.verify(sa.requestId, { activationCode: ca.activationCode, newPin: PIN }));
    const sessionsA = await t.db.loginSession.count({ where: { userId: a.userId!, endedAt: null } });
    expect(sessionsA).toBe(1);
    // İade: oturum kapanır, eski QR reddedilir
    const ret = ok(await y.post(`/api/dijitai-pass/${p1.id}/iade`).send({ reason: 'RETURNED' }));
    expect(ret).toMatchObject({ status: 'IN_STOCK', endedSessions: 1 });
    expect((await dev.agent.get('/api/auth/ben')).status).toBe(401);
    const oldScan = await dev.scan(ca.qr);
    expect(oldScan.body.mode).toBeUndefined();
    expect(oldScan.body.requestId).toBeUndefined();
    // B'ye ata: yeni gizli QR, yeni etkinleştirme, B'nin kendi PIN'i
    const cb = ok(await y.post(`/api/dijitai-pass/${p1.id}/ata`).send({ employeeId: b.emp }), 201);
    expect(cb.qr).not.toBe(ca.qr);
    expect(cb.cardId).not.toBe(ca.cardId);
    expect((await dev.scan(ca.qr)).body.requestId).toBeUndefined();
    const sb = ok(await dev.scan(cb.qr));
    expect(sb.mode).toBe('ACTIVATE');
    ok(await dev.verify(sb.requestId, { activationCode: cb.activationCode, newPin: PIN2 }));
    const me = ok(await dev.agent.get('/api/auth/ben'));
    expect(JSON.stringify(me)).toMatch(/Banu/);
    // Geçmiş: A'nın olayları A'da kalır, kart geçmişi sırayla
    const evA = await t.db.loginEvent.count({ where: { userId: a.userId!, cardId: ca.cardId } });
    expect(evA).toBeGreaterThan(0);
    expect(await t.db.loginEvent.count({ where: { userId: b.userId!, cardId: ca.cardId } })).toBe(0);
    const list1 = ok(await y.get('/api/dijitai-pass'));
    const h = list1.passes.find((p: { id: string }) => p.id === p1.id);
    expect(h.holder.name).toBe('Banu Pass İkinci');
    expect(h.history.map((x: { employeeName: string; endLabel: string | null }) => [x.employeeName, x.endLabel])).toEqual([['Banu Pass İkinci', null], ['Ali Pass Birinci', 'Kart teslim alındı']]);
    // Kayıp: oturum kapanır, kart yeniden atanamaz
    ok(await y.post(`/api/dijitai-pass/${p1.id}/iade`).send({ reason: 'LOST' }));
    expect((await y.post(`/api/dijitai-pass/${p1.id}/ata`).send({ employeeId: a.emp })).body.code).toBe('PASS_STATE');
    // Kartta ad/fotoğraf/görev yok: yanıt yalnız seri, QR ve etkinleştirme alanı içerir; veritabanında sır yok
    const row = await t.db.passCard.findUniqueOrThrow({ where: { id: p1.id } });
    expect(Object.keys(row).sort()).toEqual(['businessId', 'chipAuth', 'chipCounter', 'chipEnrolledAt', 'chipKeyVersion', 'chipUidHash', 'createdAt', 'createdById', 'id', 'kind', 'note', 'serialNo', 'status', 'tenantId', 'updatedAt']);
    expect(JSON.stringify(list1)).not.toMatch(SECRET_RE);
  });

  it('11: 2 okutma, 2 hatalı PIN, 1 başarılı giriş, 1 vazgeçme ayrı sayılır; mesai 0 kalır', async () => {
    const { y, A, enable, staff, device, moves } = await setup('pass11');
    await enable();
    const a = await staff('Cem Pass Sayaç');
    const dev = await device();
    const [serial] = ok(await y.post('/api/dijitai-pass/uret').send({ businessId: A, count: 1 }), 201).serials;
    const pass = ok(await y.get('/api/dijitai-pass')).passes.find((p: { serialNo: string }) => p.serialNo === serial);
    const c = ok(await y.post(`/api/dijitai-pass/${pass.id}/ata`).send({ employeeId: a.emp }), 201);
    const s0 = ok(await dev.scan(c.qr));
    ok(await dev.verify(s0.requestId, { activationCode: c.activationCode, newPin: PIN }));
    ok(await dev.logout());
    const before = (await moves(`&employeeId=${a.emp}`)).counters;
    const s1 = ok(await dev.scan(c.qr));
    expect((await dev.verify(s1.requestId, { pin: '111222' })).status).toBe(401);
    expect((await dev.verify(s1.requestId, { pin: '333444' })).status).toBe(401);
    ok(await dev.verify(s1.requestId, { pin: PIN }));
    // Kart oturumu mesai açamaz (kişisel telefon gerekir)
    expect((await dev.agent.post('/api/benim/mesai/sinama').send({ action: 'START' })).status).toBe(403);
    ok(await dev.logout());
    const s2 = ok(await dev.scan(c.qr));
    ok(await dev.agent.post('/api/auth/kart/vazgec').send({ requestId: s2.requestId }));
    const m = await moves(`&employeeId=${a.emp}`);
    const d = (k: string) => m.counters[k] - before[k];
    expect(d('scans')).toBe(2);
    expect(d('failedVerifications')).toBe(2);
    expect(d('cardLogins')).toBe(1);
    expect(d('abandoned')).toBe(1);
    expect(m.clockIns).toBe(0);
    expect(m.people[0].clockIns).toBe(0);
  });
});
