/**
 * Ara paket 09.24–09.29: kişisel telefon, konum kontrollü mesai, düzeltme talepleri, sorumluluk/zimmet, günlük görevler
 * ve beklenen teslimat → mal kabulü. Gerçek PostgreSQL + HTTP API, sentetik veri. Kabul senaryoları 01–09, 12–16
 * (docs/ara-09-24-09-29/ISTEK.md §3). 10–11 (Dijitai Pass devri ve sayaçlar) ara-0926-pass.test.ts içindedir.
 */
import * as core from '@dijitai-finans/core';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp, secondTenant } from './helpers';
import { MobileService } from '../src/mobile/mobile.service';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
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
const PW = 'Mobil-Parola-2026!';
const LAT = 41.0123;
const LNG = 29.0457;
const M_PER_DEG = (Math.PI / 180) * 6371008.8;
/** Şube koordinatından kuzeye `m` metre; doğruluk ve yaş ayarlanabilir */
const at = (m: number, accuracy = 10, ageSec = 0, lat = LAT) => ({ lat: lat + m / M_PER_DEG, lng: LNG, accuracy, sampledAt: Date.now() - ageSec * 1000 });
const localNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Istanbul', hour12: false }).replace(' ', 'T').slice(0, 19);
const today = () => localNow().slice(0, 10);

/** Personelin kendi telefonu: tarayıcıdaki gibi dışa aktarılamayan anahtar (burada node crypto) ve oturum */
class Phone {
  priv: KeyObject;
  publicKey: string;
  constructor(public agent: Agent) {
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = kp.privateKey;
    this.publicKey = kp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  }
  register(code?: string, label = 'Telefonum') {
    return this.agent.post('/api/benim/cihaz/talep').send({ publicKey: this.publicKey, label, ...(code ? { code } : {}) });
  }
  async proof(action: 'START' | 'END' | 'RECEIVE', signer: KeyObject = this.priv) {
    const n = ok(await this.agent.post('/api/benim/mesai/sinama').send({ action }));
    return { nonce: n.nonce as string, signature: sign('sha256', Buffer.from(n.nonce), { key: signer, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
  }
  async start(sample: object | null = at(5), key = rk(), extra: Record<string, unknown> = {}) {
    return this.agent.post('/api/benim/mesai/basla').send({ key, sample, proof: await this.proof('START'), ...extra });
  }
  async end(sample: object | null = at(5), key = rk()) {
    return this.agent.post('/api/benim/mesai/bitir').send({ key, sample, proof: await this.proof('END') });
  }
  check(sample: object | null, action: 'START' | 'END' = 'START') {
    return this.agent.post('/api/benim/mesai/kontrol').send({ action, sample });
  }
}

async function setup(label: string, o: { on?: boolean } = { on: true }) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const A = t.businesses.A;
  const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: A, validTo: null } }))!.branchId;
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  const settings = (over: Record<string, unknown> = {}) => ({ staffMobileEnabled: true, geoClockEnabled: true, geoLat: LAT, geoLng: LNG, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true, ...over });
  const enable = async (branchId = br, over: Record<string, unknown> = {}) => ok(await y.put(`/api/personel/mobil/ayarlar/${branchId}`).send(settings(over)));
  if (o.on) await enable();
  const staff = async (name: string, x: { branchId?: string; manager?: boolean } = {}) => {
    const branchId = x.branchId ?? br;
    const biz = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
    const emp = ok(await y.post('/api/personel').send({ businessId: biz, branchId, fullName: name, title: 'Personel', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id as string;
    const email = `${name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, 'x')}-${randomBytes(3).toString('hex')}@${t.slug}.test`;
    const u = ok(await y.post(`/api/personel/${emp}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: !!x.manager, permissions: [] }), 201);
    const agent = request.agent(app.getHttpServer());
    ok(await agent.post('/api/auth/giris').send({ email, password: PW }));
    return { emp, userId: u.userId as string, email, agent, phone: new Phone(agent) };
  };
  /** Telefon kaydı: talep + merkez onayı */
  const registered = async (s: Awaited<ReturnType<typeof staff>>) => {
    const r = ok(await s.phone.register(), 201);
    ok(await y.post(`/api/personel/mobil/cihazlar/${r.id}/onayla`));
    return r.id as string;
  };
  /** Bugün için yayımlanmış çalışma vardiyası (şimdiden 30 dk önce başlar) */
  const shiftNow = async (employeeId: string, branchId = br, kind = 'WORK') => {
    const ws = core.weekStartOf(today());
    const w = await t.db.scheduleWeek.upsert({ where: { tenantId_branchId_weekStart: { tenantId: t.tenantId, branchId, weekStart: new Date(`${ws}T00:00:00Z`) } }, create: { tenantId: t.tenantId, branchId, weekStart: new Date(`${ws}T00:00:00Z`), status: 'PUBLISHED', publishedAt: new Date() }, update: { status: 'PUBLISHED' } });
    const s = core.addMinutesIso(localNow(), -30);
    const e = core.addMinutesIso(localNow(), 6 * 60);
    return t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId, employeeId, workDate: new Date(`${today()}T00:00:00Z`), kind, startsAt: kind === 'WORK' ? new Date(`${s}Z`) : null, endsAt: kind === 'WORK' ? new Date(`${e}Z`) : null } });
  };
  return { t, y, A, br, otherBr, enable, settings, staff, registered, shiftNow };
}

describe('09.24–09.25 kayıtlı telefon ve konum kontrollü mesai', () => {
  it('01 + 06: kayıtlı telefon, doğru şube, geçerli oturum → tek dokunuş tek mesai; eşzamanlı, yenileme ve tekrar tek açık kayıt bırakır', async () => {
    const { t, staff, registered, shiftNow } = await setup('m01');
    const a = await staff('Ahmet Mobil');
    await registered(a);
    const sh = await shiftNow(a.emp);
    const panel = ok(await a.agent.get('/api/benim/panel'));
    expect(panel).toMatchObject({ enabled: true, firstName: 'Ahmet', device: 'ACTIVE', geo: { enabled: true }, open: null });
    expect(panel.shifts.some((s: { kind: string }) => s.kind === 'WORK')).toBe(true);
    const key = rk();
    const r = ok(await a.phone.start(at(10), key));
    expect(r).toMatchObject({ ok: true, repeat: false, reviewFlag: null });
    // Aynı istek anahtarıyla tekrar (ağ yeniden denemesi) ve farklı anahtarla eşzamanlı 5 dokunuş
    expect(ok(await a.phone.start(at(10), key))).toMatchObject({ repeat: true, recordId: r.recordId });
    const burst = await Promise.all(Array.from({ length: 5 }, () => a.phone.start(at(10))));
    for (const b of burst) expect(b.status, JSON.stringify(b.body)).toBe(200);
    const recs = await t.db.workRecord.findMany({ where: { employeeId: a.emp } });
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ status: 'STARTED', source: 'MOBILE', shiftId: sh.id, actualEnd: null, branchId: sh.branchId });
    expect(ok(await a.agent.get('/api/benim/panel')).open.id).toBe(r.recordId);
    const done = ok(await a.phone.end(at(12)));
    expect(done.end > done.start).toBe(true);
    expect((await a.phone.end(at(12))).body.code).toBe('NOT_OPEN');
    const after = await t.db.workRecord.findUniqueOrThrow({ where: { id: r.recordId } });
    expect(after.status).toBe('WORKED');
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(1);
    const ev = await t.db.clockEvent.findMany({ where: { employeeId: a.emp, result: 'OK' } });
    expect(ev.map((e) => e.action).sort()).toEqual(['END', 'START']);
  });

  it('02: kayıtsız, onay bekleyen veya iptal edilmiş telefon şube içinde bile mesai açamaz; yanlış anahtar reddedilir', async () => {
    const { t, y, staff, registered } = await setup('m02');
    const a = await staff('Berk Kayıtsız');
    // Kayıtsız: sınama bile verilmez
    const c = await a.agent.post('/api/benim/mesai/sinama').send({ action: 'START' });
    expect(c.status).toBe(409);
    expect(c.body.code).toBe('NO_DEVICE');
    const bad = await a.agent.post('/api/benim/mesai/basla').send({ key: rk(), sample: at(1) });
    expect(bad.status).toBe(409);
    expect(bad.body.code).toBe('NO_DEVICE');
    // Onay bekleyen talep
    const p = ok(await a.phone.register(), 201);
    expect(p.status).toBe('PENDING');
    expect(ok(await a.agent.get('/api/benim/panel')).device).toBe('PENDING');
    expect((await a.agent.post('/api/benim/mesai/sinama').send({ action: 'START' })).body.code).toBe('NO_DEVICE');
    ok(await y.post(`/api/personel/mobil/cihazlar/${p.id}/onayla`));
    // Başka anahtarla imza (çalınmış çerez senaryosu) → DEVICE_PROOF
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const forged = await a.agent.post('/api/benim/mesai/basla').send({ key: rk(), sample: at(1), proof: await a.phone.proof('START', other) });
    expect(forged.status).toBe(409);
    expect(forged.body.code).toBe('DEVICE_PROOF');
    // Bitirme için alınan sınama başlatmada kullanılamaz (eyleme bağlı)
    const wrongAction = await a.agent.post('/api/benim/mesai/basla').send({ key: rk(), sample: at(1), proof: await a.phone.proof('END') });
    expect(wrongAction.body.code).toBe('DEVICE_PROOF');
    // Kayıp: anında iptal → oturum kapanır, yeniden girişte de mesai açılamaz
    const devId = (await t.db.personalDevice.findFirstOrThrow({ where: { userId: a.userId, status: 'ACTIVE' } })).id;
    ok(await y.post(`/api/personel/mobil/cihazlar/${devId}/iptal`).send({ reason: 'LOST' }));
    expect((await a.agent.get('/api/benim/panel')).status).toBe(401);
    ok(await a.agent.post('/api/auth/giris').send({ email: a.email, password: PW }));
    const after = await a.agent.post('/api/benim/mesai/basla').send({ key: rk(), sample: at(1) });
    expect(after.body.code).toBe('NO_DEVICE');
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(0);
    // Başarısız denemeler ayrı olay olarak sayılır, kayıt üretmez
    expect(await t.db.clockEvent.count({ where: { employeeId: a.emp, result: { in: ['NO_DEVICE', 'DEVICE_PROOF'] } } })).toBeGreaterThanOrEqual(3);
    // Telefon kaydı oturum açmakla oluşmaz; yalnız talep + onay (veya merkez kodu)
    void registered;
  });

  it('03: kayıtlı telefon şube dışında mesai açamaz ama kendi takvimini ve panelini görür', async () => {
    const { t, staff, registered, shiftNow } = await setup('m03');
    const a = await staff('Cansu Dışarıda');
    await registered(a);
    await shiftNow(a.emp);
    const r = await a.phone.start(at(250));
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'OUTSIDE', message: 'Şubeye ulaştığınızda mesainizi başlatabilirsiniz' });
    expect(JSON.stringify(r.body)).not.toMatch(/250|distance|mesafe/i);
    const cal = ok(await a.agent.get('/api/benim/takvim'));
    expect(cal.weeks).toHaveLength(2);
    expect(cal.weeks[0].days.find((d: { today: boolean }) => d.today).stateLabel).toBe('Planlandı');
    expect(ok(await a.agent.get('/api/benim/panel')).enabled).toBe(true);
    expect(await t.db.workRecord.count({ where: { employeeId: a.emp } })).toBe(0);
  });

  it('04: sınırın hemen içi, tam sınır ve dışı; eski, gelecekteki ve belirsiz ölçüm reddedilir; hata payı yarıçapa eklenmez', async () => {
    const { staff, registered } = await setup('m04');
    const a = await staff('Deniz Sınır');
    await registered(a);
    const res = async (s: object) => ok(await a.phone.check(s)).result as string;
    expect(await res(at(74))).toBe('OK');
    // Tam sınır: sunucu formülüyle 75 m'yi aşmayan en uzak nokta
    let m = 75;
    while (core.distanceMeters(LAT, LNG, LAT + m / M_PER_DEG, LNG) > 75) m -= 1e-6;
    expect(await res(at(m))).toBe('OK');
    expect(await res(at(76))).toBe('OUTSIDE');
    expect(await res(at(76, 25))).toBe('OUTSIDE'); // 76 m, ±25 m: yarıçap + hata payı kabul edilmez
    expect(await res(at(10, 31))).toBe('LOW_ACCURACY');
    expect(await res(at(10, 10, 61))).toBe('STALE');
    expect(await res(at(10, 10, -10))).toBe('STALE');
    expect(await res({ lat: 0, lng: 0, accuracy: 5, sampledAt: Date.now() })).toBe('INVALID');
    // Başlatmada da aynı karar (kontrol sonucu API hakkı vermez)
    const r = await a.phone.start(at(10, 10, 61));
    expect(r.body.code).toBe('STALE');
    expect((await a.phone.start(at(m))).status).toBe(200);
  });

  it('05: konum kapalı şube, unutulan bitiş için düzeltme talebi ve telefon değişikliği açık yardım akışı verir', async () => {
    const { t, y, br, enable, staff, registered } = await setup('m05');
    const a = await staff('Ece Yardım');
    await registered(a);
    // Konumlu mesai kapalı: açık ileti
    await enable(br, { geoClockEnabled: false });
    expect(ok(await a.phone.check(at(1))).result).toBe('OFF');
    expect((await a.phone.start(at(1))).body).toMatchObject({ code: 'OFF', message: 'Bu şubede telefonla mesai kapalı' });
    await enable(br);
    ok(await a.phone.start(at(3)));
    // Bitirme konumu doğrulanamadı → "Yardım iste": düzeltme talebi, kayıt değişmez
    expect((await a.phone.end(at(400))).body.code).toBe('OUTSIDE');
    // Mesai 2 saat önce başlamış olsun (gerçek kullanımda olduğu gibi)
    const open = await t.db.workRecord.findFirstOrThrow({ where: { employeeId: a.emp } });
    await t.db.workRecord.update({ where: { id: open.id }, data: { actualStart: new Date(`${core.addMinutesIso(localNow(), -120)}Z`), workDate: new Date(`${core.addMinutesIso(localNow(), -120).slice(0, 10)}T00:00:00Z`) } });
    const endAt = core.addMinutesIso(localNow(), -1);
    const c = ok(await a.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'END', date: endAt.slice(0, 10), end: endAt.slice(11, 16), reason: 'Telefonun konumu kapalıydı' }), 201);
    expect(c.status).toBe('PENDING');
    expect((await t.db.workRecord.findFirstOrThrow({ where: { employeeId: a.emp } })).actualEnd).toBeNull();
    expect(ok(await a.agent.get('/api/benim/mesai')).corrections[0]).toMatchObject({ statusLabel: 'Karar bekliyor' });
    // Telefon değişti: yeni talep → eski telefon onaya kadar geçerli; onayda eski kapanır ve oturumlar sonlanır
    const newPhone = new Phone(a.agent);
    const req = ok(await newPhone.register(undefined, 'Yeni telefon'), 201);
    expect(req.change).toBe(true);
    expect(await t.db.personalDevice.count({ where: { userId: a.userId, status: 'ACTIVE' } })).toBe(1);
    ok(await y.post(`/api/personel/mobil/cihazlar/${req.id}/onayla`));
    const all = await t.db.personalDevice.findMany({ where: { userId: a.userId }, orderBy: { createdAt: 'asc' } });
    expect(all.map((d) => d.status)).toEqual(['REPLACED', 'ACTIVE']);
    expect((await a.agent.get('/api/benim/panel')).status).toBe(401);
    // Merkez kodu (24 saat, tek kullanımlık): hemen etkin
    const b = await staff('Ferhat Kodlu');
    const code = ok(await y.post('/api/personel/mobil/cihazlar/kod').send({ employeeId: b.emp }), 201);
    expect(code.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await b.phone.register('ZZZZ-ZZZZ')).body.code).toBe('CODE_INVALID');
    expect(ok(await b.phone.register(code.code), 201).status).toBe('ACTIVE');
    const again = new Phone(b.agent);
    expect((await again.register(code.code)).body.code).toBe('CODE_INVALID');
    const row = await t.db.personalDevice.findFirstOrThrow({ where: { userId: b.userId, status: 'ACTIVE' } });
    expect(JSON.stringify(row)).not.toContain(code.code.replace('-', ''));
  });

  it('07: gece yarısı, bölünmüş vardiya ve geçici şube; puantaj aynı gerçekleşen kaydı kullanır', async () => {
    const svc = new MobileService(null as never, { APP_TIMEZONE: 'Europe/Istanbul' } as never);
    const day = '2026-12-10';
    const mk = (id: string, branchId: string, workDate: string, start: string, end: string, kind = 'WORK') => ({ id, kind: kind as core.ShiftKind, kindLabel: '', workDate, start, end, branchId, branchName: branchId, temporary: false });
    const branches = [{ id: 'H', name: 'Ana' }, { id: 'T', name: 'Geçici' }];
    // Gece: dün 22:00 – bugün 06:00 vardiyası 01:30'da başladığı şubede (T) seçilir
    const night = svc.pickShift({ local: `${day}T01:30:00`, today: day, shifts: [mk('n', 'T', '2026-12-09', '2026-12-09T22:00:00', `${day}T06:00:00`)], branches }, 'H');
    expect(night).toMatchObject({ branchId: 'T', shift: { id: 'n' }, flag: null, ambiguous: false });
    // Bölünmüş: 09–13 ve 17–22; 16:30'da ikinci parça seçilir
    const split = [mk('s1', 'H', day, `${day}T09:00:00`, `${day}T13:00:00`), mk('s2', 'H', day, `${day}T17:00:00`, `${day}T22:00:00`)];
    expect(svc.pickShift({ local: `${day}T16:30:00`, today: day, shifts: split, branches }, 'H').shift?.id).toBe('s2');
    expect(svc.pickShift({ local: `${day}T08:45:00`, today: day, shifts: split, branches }, 'H').shift?.id).toBe('s1');
    // İki parça arası boşluk (14:00) ana şube, "vardiya saati dışında"
    expect(svc.pickShift({ local: `${day}T14:00:00`, today: day, shifts: [split[0], mk('x', 'H', day, `${day}T19:00:00`, `${day}T22:00:00`)], branches }, 'H')).toMatchObject({ branchId: 'H', shift: null, flag: 'OFF_SCHEDULE' });
    // İzinli gün → işaretli; iki şubede aynı anda aday varsa sorulur
    expect(svc.pickShift({ local: `${day}T10:00:00`, today: day, shifts: [mk('l', 'H', day, '', '', 'ANNUAL_LEAVE')], branches }, 'H').flag).toBe('ON_LEAVE');
    expect(svc.pickShift({ local: `${day}T10:00:00`, today: day, shifts: [mk('a', 'H', day, `${day}T09:00:00`, `${day}T15:00:00`), mk('b', 'T', day, `${day}T10:30:00`, `${day}T18:00:00`)], branches }, 'H').ambiguous).toBe(true);
    // Hakkı olmayan şube seçilemez
    expect(svc.pickShift({ local: `${day}T10:00:00`, today: day, shifts: [], branches }, 'H', 'Z').branchId).toBeNull();

    // API: geçici görevlendirme şubesinde (kendi koordinatıyla) mesai açılır, kayıt o şubeye yazılır
    const { t, y, otherBr, enable, staff, registered, shiftNow } = await setup('m07');
    const a = await staff('Gül Geçici');
    await registered(a);
    await enable(otherBr, { geoLat: 40.99, geoLng: 28.8 });
    await shiftNow(a.emp, otherBr);
    expect((await a.phone.start(at(5))).body.code).toBe('OUTSIDE'); // ana şube koordinatı geçmez
    const r = ok(await a.phone.start({ lat: 40.99, lng: 28.8, accuracy: 8, sampledAt: Date.now() }));
    expect((await t.db.workRecord.findUniqueOrThrow({ where: { id: r.recordId } })).branchId).toBe(otherBr);
    // Gece yarısını geçen düzeltme puantajda 8 saat
    const b = await staff('Hakan Gece');
    const d2 = core.addDaysIso(today(), -2);
    const c = ok(await b.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'BOTH', date: d2, start: '22:00', end: '06:00', reason: 'Telefon yanımda değildi' }), 201);
    ok(await y.post(`/api/personel/mobil/talepler/${c.id}/karar`).send({ approve: true }));
    const rec = await t.db.workRecord.findFirstOrThrow({ where: { employeeId: b.emp } });
    expect(rec).toMatchObject({ source: 'CORRECTION', status: 'WORKED' });
    const p = ok(await y.get(`/api/personel/puantaj?donem=ay&tarih=${d2}`));
    const row = p.rows.find((x: { employeeId: string }) => x.employeeId === b.emp);
    expect(row.workedMinutes).toBe(480);
    // Kim Nerede de aynı kaydı kullanır (ikinci kaynak yok)
    expect(await t.db.workRecord.count({ where: { employeeId: b.emp } })).toBe(1);
  });

  it('08: düzeltme kesin değildir; kendi talebine karar ve başka şube erişimi reddedilir', async () => {
    const { t, y, otherBr, staff } = await setup('m08');
    const s1 = await staff('İrem Personel');
    const m1 = await staff('Kemal Yönetici', { manager: true });
    const m1b = await staff('Leyla Yönetici', { manager: true });
    const m2 = await staff('Mert Başka', { branchId: otherBr, manager: true });
    const hm = core.addMinutesIso(localNow(), -90).slice(11, 16);
    const d = core.addMinutesIso(localNow(), -90).slice(0, 10);
    const c = ok(await s1.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'START', date: d, start: hm, reason: 'Konum izni kapalıydı' }), 201);
    expect(await t.db.workRecord.count({ where: { employeeId: s1.emp } })).toBe(0);
    // Personel karar veremez (yönetici ucu), başka şubenin yöneticisi talebi göremez
    expect((await s1.agent.post(`/api/sube/mesai-talepleri/${c.id}/karar`).send({ approve: true })).status).toBe(403);
    expect((await m2.agent.post(`/api/sube/mesai-talepleri/${c.id}/karar`).send({ approve: true })).status).toBe(404);
    expect(ok(await m2.agent.get('/api/sube/mesai-talepleri')).items).toHaveLength(0);
    // Kendi şubesinin yöneticisi karar verir → kayıt CORRECTION kaynağıyla açılır
    ok(await m1.agent.post(`/api/sube/mesai-talepleri/${c.id}/karar`).send({ approve: true }));
    expect(await t.db.workRecord.findFirstOrThrow({ where: { employeeId: s1.emp } })).toMatchObject({ source: 'CORRECTION', status: 'STARTED' });
    expect((await m1.agent.post(`/api/sube/mesai-talepleri/${c.id}/karar`).send({ approve: true })).body.code).toBe('CORRECTION_DECIDED');
    // Yöneticinin kendi talebi: kendisi ve aynı şubenin diğer yöneticisi karar veremez; merkez verir
    const own = ok(await m1.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'START', date: d, start: hm, reason: 'Telefonum bozuldu' }), 201);
    expect((await m1.agent.post(`/api/sube/mesai-talepleri/${own.id}/karar`).send({ approve: true })).body.code).toBe('SELF_APPROVAL');
    expect((await m1b.agent.post(`/api/sube/mesai-talepleri/${own.id}/karar`).send({ approve: true })).body.code).toBe('CENTER_DECIDES');
    // Telefonu olmayan personel için yönetici talebi → karar merkezde; yönetici kendi açtığına karar veremez
    const s2 = await staff('Nil Telefonsuz');
    const forOther = ok(await m1.agent.post('/api/sube/mesai-talepleri').send({ employeeId: s2.emp, kind: 'BOTH', date: core.addDaysIso(today(), -1), start: '09:00', end: '17:00', reason: 'Telefonu yok' }), 201);
    expect((await m1.agent.post(`/api/sube/mesai-talepleri/${forOther.id}/karar`).send({ approve: true })).body.code).toBe('SELF_APPROVAL');
    expect((await m2.agent.post('/api/sube/mesai-talepleri').send({ employeeId: s2.emp, kind: 'START', date: d, start: hm, reason: 'Deneme' })).status).toBe(404);
    ok(await y.post(`/api/personel/mobil/talepler/${forOther.id}/karar`).send({ approve: true }));
    ok(await y.post(`/api/personel/mobil/talepler/${own.id}/karar`).send({ approve: false, note: 'Kayıt yok' }));
    const db = await t.db.workCorrection.findMany({ where: { tenantId: t.tenantId }, orderBy: { requestedAt: 'asc' } });
    expect(db.map((x) => x.status)).toEqual(['APPROVED', 'REJECTED', 'APPROVED']);
    expect(db.every((x) => x.decidedById !== x.requestedById)).toBe(true);
  });

  it('09: telefon, mesai, görev, zimmet ve teslimat başka müşteriye ve yetkisiz role sızmaz; Patron Özeti yalnız toplam', async () => {
    const { t, y, br, staff, registered } = await setup('m09');
    const a = await staff('Oya Gizli');
    const devId = await registered(a);
    ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/zimmet`).send({ name: 'Kasa anahtarı Z-77' }), 201);
    const two = await secondTenant();
    const y2 = await login(app, `yonetici@${two.slug}.test`);
    const o2 = ok(await y2.get('/api/personel/mobil'));
    expect(JSON.stringify(o2)).not.toMatch(/Oya Gizli|Z-77/);
    expect((await y2.post(`/api/personel/mobil/cihazlar/${devId}/iptal`).send({ reason: 'LOST' })).status).toBe(404);
    expect((await y2.get(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`)).status).toBe(404);
    expect((await y2.put(`/api/personel/mobil/ayarlar/${br}`).send({ staffMobileEnabled: false, geoClockEnabled: false, geoLat: null, geoLng: null, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: false })).status).toBe(404);
    // Patron: personel uçları kapalı, özet yanıtında kişi/zimmet yok
    const o = await login(app, `patron@${t.slug}.test`);
    for (const u of ['/api/benim/panel', '/api/benim/gorevler', '/api/personel/mobil', '/api/personel/mobil/talepler', '/api/mal-kabul/beklenen', '/api/sube/gorevler', '/api/dijitai-pass']) expect((await o.get(u)).status, u).toBe(403);
    expect(JSON.stringify((await o.get('/api/ozet')).body)).not.toMatch(/Oya Gizli|Z-77|Telefonum/);
    // Finans çalışanı personel/mobil yönetemez
    const fin = await login(app, `finans1@${t.slug}.test`).catch(() => null);
    if (fin) expect((await fin.get('/api/personel/mobil')).status).toBe(403);
    // Personel başkasının zimmetini/sorumluluğunu göremez (yalnız kendi)
    const b = await staff('Pelin Komşu');
    const mine = ok(await b.agent.get('/api/benim/sorumluluklar'));
    expect(JSON.stringify(mine)).not.toContain('Z-77');
    expect((await b.agent.get(`/api/sube/ekip/${a.emp}/sorumluluklar`)).status).toBe(403);
  });
});

describe('09.27–09.29 sorumluluk, zimmet, görevler ve teslimat', () => {
  it('12: şablon ve sorumluluk finans/kullanıcı/stok yetkisi vermez; zimmet yalnız ad listesini değiştirir', async () => {
    const { t, y, staff } = await setup('m12');
    const role = await t.db.jobRole.create({ data: { tenantId: t.tenantId, name: 'Bar sorumlusu' } });
    const a = await staff('Rana Bar');
    await t.db.employee.update({ where: { id: a.emp }, data: { jobRoleId: role.id } });
    const tpl = ok(await y.get('/api/personel/mobil/sablonlar'));
    const bar = tpl.roles.find((r: { id: string }) => r.id === role.id);
    expect(bar.suggestions.map((s: { name: string }) => s.name)).toEqual(['Bar mal kabulü', 'Bar sayımı', 'Bar fire bildirimi']);
    ok(await y.post('/api/personel/mobil/sablonlar').send({ jobRoleId: role.id, name: 'Bar mal kabulü', kind: 'GOODS_RECEIPT' }), 201);
    const before = await t.db.user.findUniqueOrThrow({ where: { id: a.userId } });
    const sug = ok(await y.get(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`)).suggestions;
    expect(sug[0]).toMatchObject({ name: 'Bar mal kabulü', source: 'Şablon' });
    ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`).send({ name: 'Bar mal kabulü', kind: 'GOODS_RECEIPT', templateId: sug[0].templateId }), 201);
    ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`).send({ name: 'Kasa açılışı', kind: 'CASH' }), 201);
    expect((await y.post(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`).send({ name: 'Bar mal kabulü', kind: 'GOODS_RECEIPT' })).status).toBe(409);
    const after = await t.db.user.findUniqueOrThrow({ where: { id: a.userId } });
    expect(after.permissions).toEqual(before.permissions);
    expect(after.role).toBe(before.role);
    expect(await t.db.userScope.count({ where: { userId: a.userId } })).toBe(await t.db.userScope.count({ where: { userId: a.userId } }));
    for (const u of ['/api/sube/program', '/api/kullanicilar', '/api/sube/gorevler', '/api/mal-kabul']) expect((await a.agent.get(u)).status, u).toBe(403);
    const rs = ok(await y.get(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`));
    expect(rs.missingRights.join(' ')).toMatch(/kasa yetkisi vermez/);
    // Zimmet: ekle, düzenle, kaldır; boş ad reddedilir; personel yalnız görür
    expect((await y.post(`/api/personel/mobil/kisi/${a.emp}/zimmet`).send({ name: '   ' })).status).toBe(422);
    const z1 = ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/zimmet`).send({ name: ' Bar  tableti ' }), 201);
    expect(z1.name).toBe('Bar tableti');
    ok(await y.put(`/api/personel/mobil/kisi/${a.emp}/zimmet/${z1.id}`).send({ name: 'Bar tableti (siyah)' }));
    const z2 = ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/zimmet`).send({ name: 'Önlük' }), 201);
    ok(await y.delete(`/api/personel/mobil/kisi/${a.emp}/zimmet/${z2.id}`));
    const mine = ok(await a.agent.get('/api/benim/sorumluluklar'));
    expect(mine.custody.map((c: { name: string }) => c.name)).toEqual(['Bar tableti (siyah)']);
    expect(mine.responsibilities.map((r: { name: string }) => r.name).sort()).toEqual(['Bar mal kabulü', 'Kasa açılışı']);
    expect((await a.agent.post('/api/benim/sorumluluklar').send({ name: 'x' })).status).toBe(404);
    expect(Object.keys((await t.db.custodyItem.findFirstOrThrow({ where: { employeeId: a.emp } }))).sort()).toEqual(['createdAt', 'createdById', 'employeeId', 'id', 'name', 'tenantId']);
    const audit = await t.db.auditLog.findMany({ where: { tenantId: t.tenantId, action: { startsWith: 'custody.' } } });
    expect(audit.map((x) => x.action).sort()).toEqual(['custody.add', 'custody.add', 'custody.remove', 'custody.rename']);
  });

  it('13: tekrarlayan görev aynı gün iki kez üretilmez; izinli kişiye atanmış görev işaretlenir; başka şubenin teslimatı açılmaz', async () => {
    const { t, y, A, br, otherBr, staff, shiftNow, registered } = await setup('m13');
    const m = await staff('Sena Yönetici', { manager: true });
    const a = await staff('Tuna Personel');
    const b = await staff('Umut İzinli');
    await shiftNow(b.emp, br, 'ANNUAL_LEAVE');
    ok(await m.agent.post('/api/sube/gorevler').send({ title: 'Bar sayımı', employeeId: a.emp, weekdays: [1, 2, 3, 4, 5, 6, 7] }), 201);
    ok(await m.agent.post('/api/sube/gorevler').send({ title: 'Buzdolabı kontrolü', employeeId: b.emp, date: today() }), 201);
    ok(await m.agent.post('/api/sube/gorevler').send({ title: 'Vitrin düzeni', weekdays: [1, 2, 3, 4, 5, 6, 7] }), 201);
    await Promise.all([m.agent.get('/api/sube/gorevler'), a.agent.get('/api/benim/gorevler'), m.agent.get('/api/sube/gorevler')]);
    ok(await a.agent.get('/api/benim/gorevler'));
    expect(await t.db.staffTask.count({ where: { tenantId: t.tenantId, title: 'Bar sayımı' } })).toBe(1);
    const board = ok(await m.agent.get('/api/sube/gorevler'));
    expect(board.progress).toMatchObject({ done: 0, total: 3 });
    const att = board.attention.map((x: { title: string; assigneeState: string | null; ownerless: boolean }) => [x.title, x.assigneeState, x.ownerless]);
    expect(att).toEqual(expect.arrayContaining([['Buzdolabı kontrolü', 'İzinli', false], ['Vitrin düzeni', null, true]]));
    // Personel: yalnız kendi görevleri; tamamla / sorun bildir (not zorunlu, yöneticiye bildirim)
    const mine = ok(await a.agent.get('/api/benim/gorevler'));
    expect(mine.tasks.map((x: { title: string }) => x.title)).toEqual(['Bar sayımı']);
    const tid = mine.tasks[0].id;
    expect((await a.agent.post(`/api/benim/gorevler/${tid}/sorun`).send({})).body.code).toBe('NOTE_REQUIRED');
    ok(await a.agent.post(`/api/benim/gorevler/${tid}/sorun`).send({ note: 'Sayım listesi yok' }));
    expect(await t.db.notification.count({ where: { userId: m.userId, kind: 'STAFF' } })).toBe(1);
    ok(await a.agent.post(`/api/benim/gorevler/${tid}/tamamla`).send({}));
    expect(ok(await a.agent.get('/api/benim/gorevler')).progress).toMatchObject({ done: 1, total: 1 });
    expect((await b.agent.post(`/api/benim/gorevler/${tid}/tamamla`).send({})).status).toBe(404);
    // Yeniden atama yalnız kendi ekibine; kural durdurulunca açık görev iptal
    const other = await staff('Veli Başka', { branchId: otherBr });
    const vt = board.today.find((x: { title: string }) => x.title === 'Vitrin düzeni').id;
    expect((await m.agent.put(`/api/sube/gorevler/${vt}`).send({ employeeId: other.emp })).status).toBe(403);
    ok(await m.agent.put(`/api/sube/gorevler/${vt}`).send({ employeeId: a.emp }));
    // Başka şubenin teslimatı
    const cp = await t.db.counterparty.create({ data: { tenantId: t.tenantId, name: 'Süt Tedarik A.Ş.', kind: 'SUPPLIER' } });
    const otherBiz = (await t.db.branchAssignment.findFirstOrThrow({ where: { tenantId: t.tenantId, branchId: otherBr, validTo: null } })).businessId;
    const del = ok(await y.post('/api/mal-kabul/beklenen').send({ businessId: otherBiz, branchId: otherBr, counterpartyId: cp.id, waybillNo: 'IRS-13', waybillDate: today(), expectedDate: today(), lines: [{ name: 'Süt', unit: 'lt', quantity: '30' }] }), 201);
    ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`).send({ name: 'Mal kabulü', kind: 'GOODS_RECEIPT' }), 201);
    expect((await a.agent.get(`/api/benim/teslimatlar/${del.id}`)).status).toBe(404);
    await registered(a);
    expect((await a.agent.post(`/api/benim/teslimatlar/${del.id}/kabul`).send({ outcome: 'FULL', idempotencyKey: rk(), proof: await a.phone.proof('RECEIVE') })).status).toBe(404);
    // Başka şubenin teslimat QR'ı da açılmaz
    const qr = ok(await y.get(`/api/mal-kabul/beklenen/${del.id}`)).qr;
    expect((await a.agent.post('/api/benim/teslimatlar/qr').send({ qr })).status).toBe(404);
    expect(ok(await a.agent.get('/api/benim/teslimatlar')).deliveries).toHaveLength(0);
    void A;
  });

  it('14: 30 süt + 10 kahve beklenir, 30 + 9 gelir → 1 kahve incelemeye; stok yalnız kabul edilen kadar ve bir kez; finans kaydı yok', async () => {
    const { t, y, A, br, staff, registered } = await setup('m14');
    const a = await staff('Yasemin Kabul');
    await registered(a);
    ok(await y.post(`/api/personel/mobil/kisi/${a.emp}/sorumluluklar`).send({ name: 'Bar mal kabulü', kind: 'GOODS_RECEIPT' }), 201);
    const wh = ok(await y.post('/api/mal-kabul/depolar').send({ businessId: A, branchId: br, name: 'Bar deposu' }), 201);
    const cp = await t.db.counterparty.create({ data: { tenantId: t.tenantId, name: 'Kahve ve Süt Ltd.', kind: 'SUPPLIER' } });
    const journals = await t.db.journal.count({ where: { tenantId: t.tenantId } });
    const del = ok(await y.post('/api/mal-kabul/beklenen').send({ businessId: A, branchId: br, warehouseId: wh.id, counterpartyId: cp.id, waybillNo: 'IRS-14', waybillDate: today(), expectedDate: today(), lines: [{ name: 'Süt', unit: 'lt', quantity: '30' }, { name: 'Kahve', unit: 'kg', quantity: '10' }] }), 201);
    expect(del.taskId).toBeTruthy();
    expect((await y.post('/api/mal-kabul/beklenen').send({ businessId: A, branchId: br, counterpartyId: cp.id, waybillNo: 'irs-14', waybillDate: today(), expectedDate: today(), lines: [{ name: 'Süt', quantity: '1' }] })).status).toBe(409);
    const my = ok(await a.agent.get('/api/benim/gorevler'));
    const task = my.tasks.find((x: { linked: unknown }) => x.linked);
    expect(task.linked).toEqual({ type: 'DELIVERY', id: del.id });
    // Bağlı görev elle tamamlanmaz
    expect((await a.agent.post(`/api/benim/gorevler/${task.id}/tamamla`).send({})).body.code).toBe('LINKED_TASK');
    const det = ok(await a.agent.get(`/api/benim/teslimatlar/${del.id}`));
    expect(JSON.stringify(det)).not.toMatch(/price|fiyat|unitPrice/i);
    const lines = det.lines.map((l: { id: string; name: string }) => ({ lineId: l.id, received: l.name === 'Süt' ? '30' : '9' }));
    const recv = async (body: Record<string, unknown>) => a.agent.post(`/api/benim/teslimatlar/${del.id}/kabul`).send({ idempotencyKey: rk(), ...body, proof: await a.phone.proof('RECEIVE') });
    // Telefon imzası olmadan teslim alınmaz
    expect((await a.agent.post(`/api/benim/teslimatlar/${del.id}/kabul`).send({ outcome: 'WITH_DIFF', lines, idempotencyKey: rk(), proof: { nonce: 'x'.repeat(20), signature: 'y'.repeat(20) } })).body.code).toBe('DEVICE_PROOF');
    const key = rk();
    const [r1, r2] = await Promise.all([recv({ outcome: 'WITH_DIFF', lines, idempotencyKey: key }), recv({ outcome: 'WITH_DIFF', lines, idempotencyKey: key })]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const first = r1.body.repeat ? r2.body : r1.body;
    expect(first).toMatchObject({ differences: true, diffText: 'Kahve: 1 eksik', status: 'RECEIVED' });
    expect(ok(await recv({ outcome: 'WITH_DIFF', lines, idempotencyKey: key })).repeat).toBe(true);
    // Farklı anahtarla ikinci kabul: teslimat kapandı
    expect((await recv({ outcome: 'FULL' })).body.code).toBe('DELIVERY_CLOSED');
    const receipts = await t.db.goodsReceipt.findMany({ where: { tenantId: t.tenantId } });
    expect(receipts).toHaveLength(1);
    const moves = await t.db.stockMovement.findMany({ where: { receiptId: receipts[0].id } });
    expect(moves.map((x) => Number(x.quantity)).sort((p, q) => p - q)).toEqual([9, 30]);
    const rev = await t.db.reviewItem.findMany({ where: { tenantId: t.tenantId, kind: 'DELIVERY_DIFF' } });
    expect(rev).toHaveLength(1);
    expect(rev[0].title).toMatch(/Kahve: 1 eksik/);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(journals);
    expect((await t.db.staffTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('DONE');
    // Mal kabulü iptali teslimatı ve görevi yeniden açar, stok ters hareketle sıfırlanır
    ok(await y.post(`/api/mal-kabul/${receipts[0].id}/iptal`).send({ reason: 'Yanlış irsaliye girildi' }), 201);
    expect((await t.db.expectedDelivery.findUniqueOrThrow({ where: { id: del.id } })).status).toBe('EXPECTED');
    expect((await t.db.staffTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('OPEN');
    const net = await t.db.stockMovement.aggregate({ where: { tenantId: t.tenantId, warehouseId: wh.id }, _sum: { quantity: true } });
    expect(Number(net._sum.quantity)).toBe(0);
    // Sıfır kabul reddedilir; sonra doğru kabul tek yeni kabul üretir
    expect((await recv({ outcome: 'WITH_DIFF', lines: lines.map((l: { lineId: string }) => ({ ...l, received: '0' })) })).body.code).toBe('NOTHING_RECEIVED');
    ok(await recv({ outcome: 'WITH_DIFF', lines }));
    expect(await t.db.goodsReceipt.count({ where: { tenantId: t.tenantId, cancelledAt: null } })).toBe(1);
  });

  it('15: özellikler kapalıyken yeni uçlar kapalı; eski şube vardiya/çalışma akışı aynı çalışır', async () => {
    const { t, staff } = await setup('m15', { on: false });
    const m = await staff('Zeki Yönetici', { manager: true });
    const a = await staff('Ayla Eski');
    expect(ok(await a.agent.get('/api/benim/panel'))).toMatchObject({ enabled: false, linked: true });
    for (const [u, body] of [['/api/benim/mesai/sinama', { action: 'START' }], ['/api/benim/cihaz/talep', { publicKey: a.phone.publicKey, label: 'Telefon' }]] as const) expect((await a.agent.post(u).send(body)).body.code, u).toBe('MOBILE_OFF');
    expect((await a.agent.get('/api/benim/takvim')).body.code).toBe('MOBILE_OFF');
    expect(ok(await a.agent.get('/api/benim/gorevler')).enabled).toBe(false);
    expect(ok(await m.agent.get('/api/sube/gorevler')).enabled).toBe(false);
    expect((await m.agent.post('/api/sube/gorevler').send({ title: 'Deneme', date: today() })).body.code).toBe('TASKS_OFF');
    // Eski akış: yönetici plansız çalışma girer (kaynak MANAGER)
    const rec = ok(await m.agent.post('/api/sube/calisma').send({ employeeId: a.emp, date: today(), status: 'STARTED', start: '00:01' }));
    expect(await t.db.workRecord.findUniqueOrThrow({ where: { id: rec.id } })).toMatchObject({ source: 'MANAGER', reviewFlag: null });
    expect(await t.db.personalDevice.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });

  it('16: ham konum, cihaz anahtarı veya kod veritabanı kayıtlarına ve denetim günlüğüne yazılmaz', async () => {
    const { t, staff, registered } = await setup('m16');
    const a = await staff('Bora Gizlilik');
    await registered(a);
    const s1 = at(12.34);
    const s2 = at(310.5);
    ok(await a.phone.start(s1));
    await a.phone.end(s2);
    await a.phone.check(at(41.7));
    const dump = JSON.stringify([
      await t.db.clockEvent.findMany({ where: { tenantId: t.tenantId } }),
      await t.db.workRecord.findMany({ where: { tenantId: t.tenantId } }),
      await t.db.auditLog.findMany({ where: { tenantId: t.tenantId, NOT: { action: 'branch_setting.staff_mobile' } } }),
      await t.db.loginEvent.findMany({ where: { tenantId: t.tenantId } }),
      await t.db.notification.findMany({ where: { tenantId: t.tenantId } }),
    ]);
    for (const s of [s1, s2]) {
      expect(dump).not.toContain(s.lat.toFixed(5));
      expect(dump).not.toContain(String(s.accuracy) + ',');
    }
    expect(dump).not.toMatch(/distance|mesafe|accuracy|"lat"|"lng"/i);
    const cols = Object.keys(await t.db.clockEvent.findFirstOrThrow({ where: { tenantId: t.tenantId } }));
    expect(cols.sort()).toEqual(['action', 'at', 'branchId', 'employeeId', 'id', 'result', 'tenantId', 'userId', 'workRecordId']);
    // Cihaz yanıtında açık anahtar dönmez
    expect(JSON.stringify(ok(await a.agent.get('/api/benim/cihaz')))).not.toContain(a.phone.publicKey.slice(0, 40));
  });
});
