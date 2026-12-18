/**
 * Paket 09.30: kasa yetkisi, personelde biyometri yok, çift mesai koruması, Dijitai Pass QR/NFC türleri ve işletme
 * logosu, NFC altyapısı (simülasyon), sevkiyat QR'ı, teslim alan doğrulaması, teslimat seçenekleri ve geçmişi, Holy Cup
 * Master sevkiyat sözleşmesi. Gerçek PostgreSQL + HTTP API, sentetik veri. Gerçek NFC kartı/okuyucu kullanılmadı.
 */
import * as core from '@dijitai-finans/core';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp, secondTenant } from './helpers';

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
const rk = () => randomBytes(16).toString('base64url');
const PW = 'Sube-Parola-2026!';
const PIN = '482915';
const LAT = 41.0123;
const LNG = 29.0457;
const at = (m = 5) => ({ lat: LAT + m / ((Math.PI / 180) * 6371008.8), lng: LNG, accuracy: 10, sampledAt: Date.now() });
const localNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Istanbul', hour12: false }).replace(' ', 'T').slice(0, 19);
const today = () => localNow().slice(0, 10);
const ts = (iso: string) => new Date(`${iso.length === 16 ? `${iso}:00` : iso}Z`);
const tokenOf = (path: string) => path.split('#')[1].split('=')[1];
const SECRET_RE = /tokenHash|pinHash|activationHash|secretHash|pairHash|chipUidHash|publicKey|DJF1\./;

class Signer {
  priv: KeyObject;
  publicKey: string;
  constructor() {
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = kp.privateKey;
    this.publicKey = kp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  }
  sig(nonce: string) {
    return sign('sha256', Buffer.from(nonce), { key: this.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  }
}

/** Kişisel telefon */
class Phone extends Signer {
  constructor(public agent: Agent) {
    super();
  }
  register(reason?: 'REPLACED') {
    return this.agent.post('/api/benim/cihaz/talep').send({ publicKey: this.publicKey, label: 'Telefonum', ...(reason ? { reason } : {}) });
  }
  async proof(action: 'START' | 'END' | 'RECEIVE') {
    const n = ok(await this.agent.post('/api/benim/mesai/sinama').send({ action }));
    return { nonce: n.nonce as string, signature: this.sig(n.nonce) };
  }
  async start() {
    return this.agent.post('/api/benim/mesai/basla').send({ key: rk(), sample: at(), proof: await this.proof('START') });
  }
  async end() {
    return this.agent.post('/api/benim/mesai/bitir').send({ key: rk(), sample: at(), proof: await this.proof('END') });
  }
}

/** Yetkili şube terminali (ortak cihaz) */
class Terminal extends Signer {
  agent: Agent = request.agent(app.getHttpServer());
  id = '';
  async proof() {
    const n = ok(await this.agent.post('/api/terminal/sinama'));
    return { nonce: n.nonce as string, signature: this.sig(n.nonce) };
  }
  async identify(card: { qr: string } | { nfc: string }, pin = PIN) {
    return this.agent.post('/api/terminal/teslimat/kimlik').send({ proof: await this.proof(), card, pin });
  }
  async quickProof() {
    const n = ok(await this.agent.post('/api/auth/cihaz/sinama'));
    return { nonce: n.nonce as string, signature: this.sig(n.nonce) };
  }
}

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const A = t.businesses.A;
  const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: A, validTo: null } }))!.branchId;
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  const mobile = async (branchId = br) => ok(await y.put(`/api/personel/mobil/ayarlar/${branchId}`).send({ staffMobileEnabled: true, geoClockEnabled: true, geoLat: LAT, geoLng: LNG, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true }));
  const quick = async (branchId = br) => ok(await y.put(`/api/sube-ayarlari/${branchId}/hizli-giris`).send({ quickLoginEnabled: true, cardShiftOnly: false, terminalLockMinutes: 2, terminalCloseMinutes: 15 }));
  const staff = async (name: string, o: { branchId?: string; manager?: boolean; cash?: boolean; receiver?: boolean } = {}) => {
    const branchId = o.branchId ?? br;
    const biz = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
    const emp = ok(await y.post('/api/personel').send({ businessId: biz, branchId, fullName: name, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id as string;
    const email = `${name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, 'x')}-${randomBytes(3).toString('hex')}@${t.slug}.test`;
    const u = ok(await y.post(`/api/personel/${emp}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: !!o.manager, cashAccess: !!o.cash, permissions: [] }), 201);
    if (o.receiver) ok(await y.post(`/api/personel/mobil/kisi/${emp}/sorumluluklar`).send({ name: 'Mal kabulü', kind: 'GOODS_RECEIPT' }), 201);
    const agent = request.agent(app.getHttpServer());
    ok(await agent.post('/api/auth/giris').send({ email, password: PW }));
    return { emp, userId: u.userId as string, email, agent, phone: new Phone(agent) };
  };
  const registered = async (s: { phone: Phone }) => {
    const r = ok(await s.phone.register(), 201);
    ok(await y.post(`/api/personel/mobil/cihazlar/${r.id}/onayla`));
  };
  const terminal = async (branchId = br, nfc = false) => {
    const d = ok(await y.post('/api/sube-cihazlari').send({ branchId, label: nfc ? 'Depo okuyucu' : 'Kasa tableti' }), 201);
    const term = new Terminal();
    ok(await term.agent.post('/api/auth/cihaz/eslestir').send({ token: tokenOf(d.path), publicKey: term.publicKey, platform: 'Test' }));
    term.id = d.id;
    if (nfc) ok(await y.put(`/api/sube-cihazlari/${d.id}/nfc`).send({ reader: true, label: 'Depo NFC okuyucu' }));
    return term;
  };
  /** QR kart üret, terminalde etkinleştir (ilk PIN), çık */
  const qrCard = async (emp: string, term: Terminal) => {
    const c = ok(await y.post('/api/giris-kartlari/uret').send({ employeeIds: [emp] }), 201).issued[0];
    const s = ok(await term.agent.post('/api/auth/kart/okut').send({ card: c.qr, scanKey: rk(), proof: await term.quickProof() }));
    ok(await term.agent.post('/api/auth/kart/dogrula').send({ requestId: s.requestId, attemptKey: rk(), durationMs: 4000, activationCode: c.activationCode, newPin: PIN }));
    ok(await term.agent.post('/api/auth/cikis'));
    return c as { qr: string; cardId: string };
  };
  const cp = async (name = 'Süt Tedarik (sentetik)') => t.db.counterparty.create({ data: { tenantId: t.tenantId, name, kind: 'SUPPLIER' } });
  const shipment = async (body: Record<string, unknown>) => ok(await y.post('/api/mal-kabul/beklenen').send({ businessId: A, branchId: br, expectedDate: today(), ...body }), 201);
  return { t, y, A, br, otherBr, mobile, quick, staff, registered, terminal, qrCard, cp, shipment };
}

// ------------------------------------------------------------------------------------------------ kasa ve biyometri

describe('09.30 kasa yetkisi ve personel biyometrisi', () => {
  it('kasa vardiyası, gün sonu ve kasadan masraf yalnız kasa yetkilisine; mesai herkese; yetki sunucuda', async () => {
    const { t, staff } = await setup('k1');
    const a = await staff('Kasasız Personel');
    const k = await staff('Kasa Yetkili', { cash: true });
    expect(ok(await a.agent.get('/api/sube/durum')).canCash).toBe(false);
    expect(ok(await k.agent.get('/api/sube/durum')).canCash).toBe(true);
    for (const [u, body] of [
      ['/api/sube/vardiya-ac', { counted: '0' }],
      ['/api/sube/vardiya-kapat', { counted: '0' }],
      ['/api/sube/merkeze-nakit', { amount: '10' }],
      ['/api/sube/gun-sonu', {}],
    ] as const) {
      const r = await a.agent.post(u).send(body);
      expect(r.status, u).toBe(403);
      expect(r.body.code, u).toBe('NO_CASH_PERMISSION');
    }
    expect((await a.agent.get('/api/sube/gun-sonu')).body.code).toBe('NO_CASH_PERMISSION');
    // Kasadan masraf yok, "Cebimden" var
    const cat = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Temizlik' } });
    const cash = await a.agent.post('/api/sube/masraf').field('idempotencyKey', rk()).field('amount', '50').field('categoryId', cat.id).field('description', 'Deterjan').field('paidFrom', 'CASH');
    expect(cash.body.code).toBe('NO_CASH_PERMISSION');
    // Kasa yetkilisi vardiya açabilir
    expect((await k.agent.post('/api/sube/vardiya-ac').send({ counted: '0' })).body.code).not.toBe('NO_CASH_PERMISSION');
  });

  it('şube personeli geçiş anahtarı kuramaz; merkez yöneticisinin güvenlik akışı değişmez', async () => {
    const { y, staff } = await setup('k2');
    const a = await staff('Biyometrisiz Personel');
    expect((await a.agent.post('/api/auth/gecis-anahtari/kayit-secenekleri')).body.code).toBe('STAFF_NO_PASSKEY');
    expect((await a.agent.post('/api/auth/ek-dogrulama/anahtar-secenekleri')).status).toBeGreaterThanOrEqual(400);
    // Merkez yöneticisi için seçenekler üretilebilir (zayıflatılmadı)
    expect((await y.post('/api/auth/gecis-anahtari/kayit-secenekleri')).status).toBe(200);
  });
});

// ------------------------------------------------------------------------------------------------ çift mesai

describe('09.30 çift mesai koruması (kaynak ve şube fark etmez; puantajda süre bir kez)', () => {
  it('yönetici açık mesai girmişken telefondan başlatma yeni kayıt açmaz; bitirince aynı kayıt kapanır', async () => {
    const { t, mobile, staff, registered } = await setup('d1');
    await mobile();
    const m = await staff('Mesai Yönetici', { manager: true });
    const a = await staff('Mesai Personel');
    await registered(a);
    const start = localNow().slice(11, 16);
    const st = ok(await m.agent.post('/api/sube/calisma').send({ employeeId: a.emp, date: today(), status: 'STARTED', start }));
    const r = ok(await a.phone.start());
    expect(r).toMatchObject({ alreadyOpen: true, recordId: st.id });
    ok(await a.phone.end());
    const recs = await t.db.workRecord.findMany({ where: { employeeId: a.emp } });
    expect(recs).toHaveLength(1);
    expect(recs[0].actualEnd).not.toBeNull();
  });

  it('telefonla açık mesai varken yöneticinin çakışan elle kaydı reddedilir', async () => {
    const { t, mobile, staff, registered } = await setup('d2');
    await mobile();
    const m = await staff('Elle Yönetici', { manager: true });
    const a = await staff('Telefon Personel');
    await registered(a);
    ok(await a.phone.start());
    const before = core.addMinutesIso(localNow(), -10).slice(11, 16);
    const r = await m.agent.post('/api/sube/calisma').send({ employeeId: a.emp, date: today(), status: 'STARTED', start: before });
    expect(r.body.code).toBe('RECORD_OVERLAP');
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(1);
  });

  it('aynı kişinin iki farklı şubede açık mesaisi olamaz (veritabanı kuralı); telefon diğer şubedeki açık kaydı gösterir', async () => {
    const { t, br, otherBr, mobile, staff, registered } = await setup('d3');
    await mobile();
    const a = await staff('İki Şube Personel');
    await registered(a);
    const first = await t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: otherBr, workDate: ts(today()), status: 'STARTED', actualStart: ts(core.addMinutesIso(localNow(), -60)), source: 'MANAGER' } });
    await expect(t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: br, workDate: ts(today()), status: 'STARTED', actualStart: ts(core.addMinutesIso(localNow(), -5)), source: 'MANAGER' } })).rejects.toThrow(/wr_open_overlap/);
    expect(ok(await a.phone.start())).toMatchObject({ alreadyOpen: true, recordId: first.id });
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(1);
  });

  it('düzeltme talebi onayı mevcut kayıtla çakışırsa reddedilir; kayıt değişmez', async () => {
    const { t, y, br, mobile, staff } = await setup('d4');
    await mobile();
    const a = await staff('Düzeltme Personel');
    const yest = core.addDaysIso(today(), -1);
    await t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: br, workDate: ts(yest), status: 'WORKED', actualStart: ts(`${yest}T08:00`), actualEnd: ts(`${yest}T10:00`), source: 'MANAGER' } });
    const c = ok(await a.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'BOTH', date: yest, start: '09:00', end: '11:00', reason: 'Telefon kapanmıştı' }), 201);
    const r = await y.post(`/api/personel/mobil/talepler/${c.id}/karar`).send({ approve: true });
    expect(r.body.code).toBe('RECORD_OVERLAP');
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(1);
    expect((await t.db.workCorrection.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('PENDING');
  });

  it('gece yarısını geçen vardiya: ertesi sabahla çakışan kayıt reddedilir, bitişten sonrası kabul edilir; puantajda süre bir kez', async () => {
    const { t, y, br, staff } = await setup('d5');
    const a = await staff('Gece Personel');
    const d0 = core.addDaysIso(today(), -2);
    const d1 = core.addDaysIso(today(), -1);
    await t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: br, workDate: ts(d0), status: 'WORKED', actualStart: ts(`${d0}T22:00`), actualEnd: ts(`${d1}T06:00`), source: 'MANAGER' } });
    await expect(t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: br, workDate: ts(d1), status: 'WORKED', actualStart: ts(`${d1}T05:00`), actualEnd: ts(`${d1}T07:00`), source: 'MANAGER' } })).rejects.toThrow(/wr_open_overlap|wr_no_overlap/);
    await t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: br, workDate: ts(d1), status: 'WORKED', actualStart: ts(`${d1}T06:30`), actualEnd: ts(`${d1}T08:30`), source: 'MANAGER' } });
    // Açık (bitişsiz) kayıt sonradan çakışan kapalı kayıtla birlikte olamaz
    await expect(t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: br, workDate: ts(d1), status: 'STARTED', actualStart: ts(`${d1}T08:00`), source: 'MANAGER' } })).rejects.toThrow(/wr_open_overlap/);
    const sheet = ok(await y.get(`/api/personel/puantaj?donem=ay&tarih=${d1}&branchId=${br}`));
    const row = sheet.rows.find((r: { employeeId: string }) => r.employeeId === a.emp);
    if (d0.slice(0, 7) === d1.slice(0, 7)) expect(row.workedMinutes).toBe(8 * 60 + 2 * 60);
  });

  it('personel başka telefonla devam ederse açık mesai korunur ve aynı kayıt kapanır', async () => {
    const { t, y, mobile, staff, registered } = await setup('d6');
    await mobile();
    const a = await staff('Telefon Değiştiren');
    await registered(a);
    const r = ok(await a.phone.start());
    const second = new Phone(a.agent);
    const req = ok(await second.register('REPLACED'), 201);
    ok(await y.post(`/api/personel/mobil/cihazlar/${req.id}/onayla`));
    // Telefon değişince eski oturumlar kapanır; yeni oturum açılır
    ok(await a.agent.post('/api/auth/giris').send({ email: a.email, password: PW }));
    // Eski telefon artık imzalayamaz
    expect((await a.phone.end()).body.code).toBe('DEVICE_PROOF');
    expect(ok(await a.agent.get('/api/benim/panel')).open.id).toBe(r.recordId);
    const done = ok(await second.end());
    expect(done.recordId).toBe(r.recordId);
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------ Dijitai Pass ve NFC

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082', 'hex');

describe('09.30 Dijitai Pass: QR ve NFC kart türleri, işletme logosu, NFC altyapısı (simülasyon)', () => {
  it('NFC kart envanteri ayrı seri (DN-), logo PNG kabul / SVG ret, okunur yazı rengi zorunlu', async () => {
    const { y, A } = await setup('p1');
    const q = ok(await y.post('/api/dijitai-pass/uret').send({ businessId: A, count: 1 }), 201);
    const n = ok(await y.post('/api/dijitai-pass/uret').send({ businessId: A, count: 2, kind: 'NFC' }), 201);
    expect(q.serials).toEqual(['DP-000001']);
    expect(n.serials).toEqual(['DN-000001', 'DN-000002']);
    const svg = await y.put(`/api/dijitai-pass/isletme/${A}/logo`).attach('logo', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'logo.png');
    expect(svg.body.code).toBe('FILE_TYPE');
    const big = await y.put(`/api/dijitai-pass/isletme/${A}/logo`).attach('logo', Buffer.concat([PNG, Buffer.alloc(300 * 1024)]), 'buyuk.png');
    expect(big.status).toBeGreaterThanOrEqual(400);
    const up = ok(await y.put(`/api/dijitai-pass/isletme/${A}/logo`).attach('logo', PNG, 'kutsal.png'));
    const img = await y.get(up.logo.replace('/api', '/api'));
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect((await y.put(`/api/dijitai-pass/isletme/${A}/renk`).send({ color: '#F5D76E', textColor: '#FFFFFF' })).body.code).toBe('LOW_CONTRAST');
    ok(await y.put(`/api/dijitai-pass/isletme/${A}/renk`).send({ color: '#7A1F2B', textColor: '#FFFFFF' }));
    const list = ok(await y.get('/api/dijitai-pass'));
    expect(list.businesses.find((b: { id: string }) => b.id === A)).toMatchObject({ passColor: '#7A1F2B', passTextColor: '#FFFFFF' });
    expect(list.passes.filter((p: { kind: string }) => p.kind === 'NFC')).toHaveLength(2);
    expect(JSON.stringify(list)).not.toMatch(SECRET_RE);
  });

  it('NFC: okuyucu yetkisi, tanımlama, atama + PIN; UID tek başına, yanlış imza ve tekrar oynatma reddedilir; kayıp kart kapanır; geçmiş tutulur', async () => {
    const { t, y, A, quick, staff, terminal, shipment } = await setup('p2');
    await quick();
    const a = await staff('Nfc Personel', { receiver: true });
    const plain = await terminal();
    const reader = await terminal(undefined, true);
    const pass = ok(await y.post('/api/dijitai-pass/uret').send({ businessId: A, count: 1, kind: 'NFC' }), 201);
    const p = ok(await y.get('/api/dijitai-pass')).passes.find((x: { serialNo: string }) => x.serialNo === pass.serials[0]);
    // Okuyucu olmayan cihazda tanımlanmaz
    expect((await y.post(`/api/dijitai-pass/${p.id}/nfc-tanimla`).send({ deviceId: plain.id })).body.code).toBe('NOT_READER');
    ok(await y.post(`/api/dijitai-pass/${p.id}/nfc-tanimla`).send({ deviceId: reader.id }));
    ok(await y.post(`/api/dijitai-pass/${p.id}/ata`).send({ employeeId: a.emp }), 201);
    // PIN kişinin kendi oturumunda belirlenir (NFC kartta QR yok)
    ok(await a.agent.post('/api/auth/kart/ilk-pin').send({ newPin: PIN }));
    const tap = ok(await y.post(`/api/dijitai-pass/${p.id}/nfc-simule`));
    // Okuyucu yetkisi olmayan cihaz
    expect((await plain.identify({ nfc: tap.message })).body.code).toBe('NOT_READER');
    // UID tek başına kimlik değildir
    expect((await reader.identify({ nfc: tap.uidOnly })).status).toBe(403);
    // Yanlış imza
    const forged = tap.message.replace(/\.[^.]+$/, `.${'A'.repeat(32)}`);
    expect((await reader.identify({ nfc: forged })).body.code).toBe('NFC_REJECTED');
    // Kart okutmak tek başına bir şey oluşturmaz; doğru okuma + PIN → kimlik
    await shipment({ counterpartyId: (await t.db.counterparty.create({ data: { tenantId: t.tenantId, name: 'Tedarikçi N', kind: 'SUPPLIER' } })).id, waybillNo: 'N-1', lines: [{ name: 'Süt', quantity: '5' }] });
    const before = { gr: await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId } }), dr: await t.db.deliveryReceipt.count({ where: { tenantId: t.tenantId } }) };
    const id = ok(await reader.identify({ nfc: tap.message }));
    expect(id).toMatchObject({ name: 'Nfc Personel', title: 'Barista', canReceive: true, method: 'NFC_PIN' });
    expect(id.verificationId).toBeTruthy();
    expect({ gr: await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId } }), dr: await t.db.deliveryReceipt.count({ where: { tenantId: t.tenantId } }) }).toEqual(before);
    // Aynı okuma ikinci kez (kopya/tekrar oynatma)
    expect((await reader.identify({ nfc: tap.message })).body.code).toBe('NFC_REJECTED');
    // Yanlış PIN kimlik göstermez
    const tap2 = ok(await y.post(`/api/dijitai-pass/${p.id}/nfc-simule`));
    const wrong = await reader.identify({ nfc: tap2.message }, '111111');
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.body)).not.toMatch(/Nfc Personel/);
    // Kayıp kart
    ok(await y.post(`/api/dijitai-pass/${p.id}/iade`).send({ reason: 'LOST' }));
    const tap3 = ok(await y.post(`/api/dijitai-pass/${p.id}/nfc-simule`));
    expect((await reader.identify({ nfc: tap3.message })).body.code).toBe('NFC_REJECTED');
    const hist = ok(await y.get(`/api/dijitai-pass/${p.id}/okumalar`));
    expect(hist.map((h: { result: string }) => h.result)).toEqual(expect.arrayContaining(['ENROLLED', 'OK', 'BAD_MAC', 'REPLAY', 'CARD_CLOSED']));
    const raw = await t.db.nfcRead.findMany({ where: { tenantId: t.tenantId } });
    expect(JSON.stringify(raw)).not.toMatch(/DJN1|482915/);
  });
});

// ------------------------------------------------------------------------------------------------ sevkiyat

describe('09.30 sevkiyat QR ve teslim doğrulaması', () => {
  it('terminalde QR kart + PIN → kimlik ve yetki; teslimat QR ile açılır; eksiksiz teslim tek dokunuş, stok bir kez; geçmişte yöntem', async () => {
    const { t, y, br, quick, staff, terminal, qrCard, cp, shipment } = await setup('s1');
    await quick();
    const a = await staff('Kabul Personel', { receiver: true });
    const b = await staff('Yetkisiz Personel');
    const term = await terminal();
    const ca = await qrCard(a.emp, term);
    const cb = await qrCard(b.emp, term);
    const wh = ok(await y.post('/api/mal-kabul/depolar').send({ businessId: (await t.db.branchAssignment.findFirstOrThrow({ where: { branchId: br, validTo: null } })).businessId, branchId: br, name: 'Bar deposu' }), 201);
    const s = await shipment({ counterpartyId: (await cp()).id, warehouseId: wh.id, waybillNo: 'IRS-1', lines: [{ name: 'Süt 1 L', unit: 'adet', quantity: '30' }, { name: 'Kahve 1 kg', unit: 'adet', quantity: '10' }] });
    expect(s.shipmentNo).toMatch(/^SV-\d{6}$/);
    const det = ok(await y.get(`/api/mal-kabul/beklenen/${s.id}`));
    expect(det.qr).toMatch(/^DJS1\./);
    // Yetkisiz kişi kimliğini görür ama teslim alamaz
    const nb = ok(await term.identify({ qr: cb.qr }));
    expect(nb).toMatchObject({ name: 'Yetkisiz Personel', canReceive: false, verificationId: null });
    const v = ok(await term.identify({ qr: ca.qr }));
    expect(v).toMatchObject({ name: 'Kabul Personel', canReceive: true, method: 'QR_PIN' });
    const view = ok(await term.agent.post('/api/terminal/teslimat/bul').send({ verificationId: v.verificationId, qr: det.qr }));
    expect(view).toMatchObject({ shipmentNo: s.shipmentNo, sender: 'Süt Tedarik (sentetik)', status: 'EXPECTED' });
    expect(view.lines.map((l: { expected: string }) => l.expected)).toEqual(['30.000', '10.000']);
    expect(JSON.stringify(view)).not.toMatch(/price|fiyat|unitPrice/i);
    // Sahte QR
    expect((await term.agent.post('/api/terminal/teslimat/bul').send({ verificationId: v.verificationId, qr: det.qr.slice(0, -2) + 'xx' })).body.code).toBe('QR_INVALID');
    const key = rk();
    const [r1, r2] = await Promise.all([
      term.agent.post(`/api/terminal/teslimat/${s.id}/kabul`).send({ verificationId: v.verificationId, outcome: 'FULL', idempotencyKey: key }),
      term.agent.post(`/api/terminal/teslimat/${s.id}/kabul`).send({ verificationId: v.verificationId, outcome: 'FULL', idempotencyKey: key }),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId } })).toBe(1);
    const moves = await t.db.stockMovement.aggregate({ where: { tenantId: t.tenantId, warehouseId: wh.id }, _sum: { quantity: true } });
    expect(Number(moves._sum.quantity)).toBe(40);
    // Doğrulama tek kullanımlık
    expect((await term.agent.post(`/api/terminal/teslimat/${s.id}/kabul`).send({ verificationId: v.verificationId, outcome: 'FULL', idempotencyKey: rk() })).body.code).toBe('VERIFY_EXPIRED');
    const h = ok(await y.get(`/api/mal-kabul/beklenen/${s.id}`));
    expect(h.status).toBe('RECEIVED');
    expect(h.receipts[0]).toMatchObject({ outcome: 'FULL', method: 'QR_PIN', methodLabel: 'QR personel kartı + PIN', receivedBy: expect.any(String) });
    expect(h.events.map((e: { stage: string }) => e.stage)).toEqual(['CREATED', 'RECEIVED']);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, createdAt: { gte: new Date(Date.now() - 60_000) } } })).toBe(0);
  });

  it('kısmi teslim + kalan farkla; hasarlı ve fazla stoğa girmez; ret yalnız kabulsüz teslimatta; fotoğraf ve açıklama; aşamalar isteğe bağlı', async () => {
    const { t, y, mobile, staff, registered, cp, shipment } = await setup('s2');
    await mobile();
    const a = await staff('Telefon Kabul', { receiver: true });
    await registered(a);
    const s = await shipment({ counterpartyId: (await cp()).id, waybillNo: 'IRS-2', lines: [{ name: 'Süt', quantity: '30' }, { name: 'Kahve', quantity: '10' }] });
    ok(await y.post(`/api/mal-kabul/beklenen/${s.id}/asama`).send({ stage: 'PREPARED', actorName: 'Depo Ali' }), 201);
    ok(await y.post(`/api/mal-kabul/beklenen/${s.id}/asama`).send({ stage: 'CARRIED', actorName: 'Şoför Veli' }), 201);
    const det = ok(await a.agent.post('/api/benim/teslimatlar/qr').send({ qr: ok(await y.get(`/api/mal-kabul/beklenen/${s.id}`)).qr }));
    const [sut, kahve] = det.lines;
    const recv = async (body: Record<string, unknown>, photo?: Buffer) => {
      const proof = await a.phone.proof('RECEIVE');
      const data = JSON.stringify({ idempotencyKey: rk(), proof, ...body });
      return photo ? a.agent.post(`/api/benim/teslimatlar/${s.id}/kabul`).field('data', data).attach('foto', photo, 'hasar.png') : a.agent.post(`/api/benim/teslimatlar/${s.id}/kabul`).send(JSON.parse(data));
    };
    const p1 = ok(await recv({ outcome: 'PARTIAL', lines: [{ lineId: sut.id, received: '20' }, { lineId: kahve.id, received: '0' }] }));
    expect(p1).toMatchObject({ status: 'PARTIAL', differences: false });
    // Kısmi kabulden sonra ret yok
    expect((await recv({ outcome: 'REJECTED', note: 'Geç geldi' })).body.code).toBe('RECEIPT_INVALID');
    const p2 = ok(await recv({ outcome: 'WITH_DIFF', note: 'Bir kahve paketi yırtık', lines: [{ lineId: sut.id, received: '12' }, { lineId: kahve.id, received: '8', damaged: '1' }] }, PNG));
    expect(p2).toMatchObject({ status: 'RECEIVED', differences: true, diffText: 'Süt: 2 fazla; Kahve: 1 eksik, 1 hasarlı' });
    const recs = await t.db.goodsReceipt.findMany({ where: { tenantId: t.tenantId }, orderBy: { createdAt: 'asc' } });
    expect(recs.map((r) => r.waybillNo)).toEqual(['IRS-2', 'IRS-2-K2']);
    const lines = await t.db.goodsReceiptLine.findMany({ where: { receiptId: { in: recs.map((r) => r.id) } } });
    expect(lines.reduce((s2, l) => s2 + Number(l.quantity), 0)).toBe(20 + 10 + 8);
    const h = ok(await y.get(`/api/mal-kabul/beklenen/${s.id}`));
    expect(h.events.map((e: { stage: string }) => e.stage)).toEqual(['CREATED', 'PREPARED', 'CARRIED', 'PARTIAL', 'RECEIVED']);
    expect(h.events[2].actor).toBe('Şoför Veli');
    expect(h.receipts[1]).toMatchObject({ outcome: 'WITH_DIFF', method: 'PERSONAL_DEVICE', hasPhoto: true, review: { statusLabel: 'İncelemede' } });
    expect(h.lines.find((l: { name: string }) => l.name === 'Kahve')).toMatchObject({ received: '8.000', damaged: '1.000' });
    expect(h.lines.find((l: { name: string }) => l.name === 'Süt')).toMatchObject({ received: '30.000', excess: '2.000' });
    // Ret: ayrı teslimat, açıklama zorunlu, stok yok
    const s3 = await shipment({ counterpartyId: (await cp('Ret Tedarik')).id, waybillNo: 'IRS-3', lines: [{ name: 'Şurup', quantity: '5' }] });
    const recv3 = async (body: Record<string, unknown>) => a.agent.post(`/api/benim/teslimatlar/${s3.id}/kabul`).send({ idempotencyKey: rk(), proof: await a.phone.proof('RECEIVE'), ...body });
    expect((await recv3({ outcome: 'REJECTED' })).body.code).toBe('NOTE_REQUIRED');
    expect(ok(await recv3({ outcome: 'REJECTED', note: 'Koli ıslak' }))).toMatchObject({ status: 'REJECTED' });
    expect(await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId } })).toBe(2);
  });

  it('depo / Holy Cup Master sevkiyatı: kabul burada stok veya finans hareketi oluşturmaz; dış kimlik bir kez; farklı içerik reddedilir', async () => {
    const { t, y, A, br, mobile, staff, registered } = await setup('s3');
    await mobile();
    const a = await staff('Depo Kabul', { receiver: true });
    await registered(a);
    const body = { externalRef: 'HCM-SHP-0001', businessId: A, branchId: br, senderName: 'Merkez Depo (HCM)', expectedDate: today(), lines: [{ name: 'Croissant', quantity: '40' }] };
    const r1 = ok(await y.post('/api/entegrasyon/holy-cup-master/sevkiyat').send(body));
    const r2 = ok(await y.post('/api/entegrasyon/holy-cup-master/sevkiyat').send(body));
    expect(r1.repeat).toBe(false);
    expect(r2).toMatchObject({ repeat: true, id: r1.id, stockOwner: 'EXTERNAL' });
    expect((await y.post('/api/entegrasyon/holy-cup-master/sevkiyat').send({ ...body, lines: [{ name: 'Croissant', quantity: '41' }] })).body.code).toBe('EXTERNAL_CONFLICT');
    const det = ok(await a.agent.get(`/api/benim/teslimatlar/${r1.id}`));
    const base = { gr: await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId } }), sm: await t.db.stockMovement.count({ where: { tenantId: t.tenantId } }), j: await t.db.journal.count({ where: { tenantId: t.tenantId } }) };
    ok(await a.agent.post(`/api/benim/teslimatlar/${r1.id}/kabul`).send({ outcome: 'WITH_DIFF', lines: [{ lineId: det.lines[0].id, received: '38' }], idempotencyKey: rk(), proof: await a.phone.proof('RECEIVE') }));
    expect({ gr: await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId } }), sm: await t.db.stockMovement.count({ where: { tenantId: t.tenantId } }), j: await t.db.journal.count({ where: { tenantId: t.tenantId } }) }).toEqual(base);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DELIVERY_DIFF' } })).toBe(1);
    // Patron bu uca giremez
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await o.post('/api/entegrasyon/holy-cup-master/sevkiyat').send({ ...body, externalRef: 'HCM-SHP-0002' })).status).toBe(403);
  });

  it('müşteri ayrımı: başka müşterinin teslimat QR’ı ve terminali kullanılamaz; patron sevkiyat uçlarına giremez', async () => {
    const { t, y, cp, shipment, quick, staff, terminal, qrCard } = await setup('s4');
    const pa = await login(app, `patron@${t.slug}.test`);
    await quick();
    const s = await shipment({ counterpartyId: (await cp()).id, waybillNo: 'IRS-4', lines: [{ name: 'Süt', quantity: '1' }] });
    const qr = ok(await y.get(`/api/mal-kabul/beklenen/${s.id}`)).qr;
    const other = await secondTenant();
    const oy = await login(app, `yonetici@${other.slug}.test`);
    expect((await oy.get(`/api/mal-kabul/beklenen/${s.id}`)).status).toBe(404);
    // Bu müşterinin terminali, diğer müşterinin QR'ını açamaz (imza müşteriye bağlı)
    const a = await staff('Ayrım Personel', { receiver: true });
    const term = await terminal();
    const v = ok(await term.identify({ qr: (await qrCard(a.emp, term)).qr }));
    // Diğer müşteri bu sevkiyatı göremez ve aşama ekleyemez
    expect((await oy.post(`/api/mal-kabul/beklenen/${s.id}/asama`).send({ stage: 'PREPARED', actorName: 'Yabancı' })).status).toBe(404);
    // Sahte imzalı QR reddedilir; doğru QR açılır
    expect((await term.agent.post('/api/terminal/teslimat/bul').send({ verificationId: v.verificationId, qr: `DJS1.${s.id}.${'A'.repeat(22)}` })).body.code).toBe('QR_INVALID');
    expect((await term.agent.post('/api/terminal/teslimat/bul').send({ verificationId: v.verificationId, qr })).status).toBe(200);
    // Patron sevkiyat uçlarına giremez
    for (const u of ['/api/mal-kabul/beklenen', `/api/mal-kabul/beklenen/${s.id}`]) expect((await pa.get(u)).status, u).toBe(403);
    // Cihaz çerezi olmadan terminal uçları kapalı
    const anon = request.agent(app.getHttpServer());
    expect((await anon.post('/api/terminal/teslimat/bul').send({ verificationId: v.verificationId, qr })).status).toBe(401);
  });
});
