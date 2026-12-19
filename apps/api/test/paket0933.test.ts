/**
 * Paket 09.33: personel operasyonlarının tamamlanması. Gerçek mola (mesai kaydına bağlı), personel mobil izin merkezi,
 * vardiya grubu elle seçimi, vardiya değişimi ve yayınlı programda tekil bildirim, personel detayı, uyarı önem
 * seviyeleri, merkez şube takibi; şube/müşteri izolasyonu, hassas alanlar, eşzamanlı istekler ve finans/stok/bordro
 * tablolarına etki olmaması. Gerçek PostgreSQL + HTTP API, sentetik veri (kabul senaryoları: istek §12).
 */
import * as core from '@dijitai-finans/core';
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp, secondTenant } from './helpers';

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
const PW = 'Mola-Parola-2026!';
const LAT = 41.0123;
const LNG = 29.0457;
const here = () => ({ lat: LAT, lng: LNG, accuracy: 10, sampledAt: Date.now() });
const localNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Istanbul', hour12: false }).replace(' ', 'T').slice(0, 19);
const today = () => localNow().slice(0, 10);
const ts = (local: string) => new Date(`${local.slice(0, 19)}Z`);
const SENSITIVE = /monthlySalary|officialSalary|sgk|grossSalary|iban|payChannel|bonusMonthly|mealAllowance|tckn|nationalId|phone|email/i;

class Phone {
  priv: KeyObject;
  publicKey: string;
  constructor(public agent: Agent) {
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = kp.privateKey;
    this.publicKey = kp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  }
  async proof(action: 'START' | 'END' | 'BREAK') {
    const n = ok(await this.agent.post('/api/benim/mesai/sinama').send({ action }));
    return { nonce: n.nonce as string, signature: sign('sha256', Buffer.from(n.nonce), { key: this.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
  }
  async start() {
    return this.agent.post('/api/benim/mesai/basla').send({ key: rk(), sample: here(), proof: await this.proof('START') });
  }
  async end(extra: Record<string, unknown> = {}) {
    return this.agent.post('/api/benim/mesai/bitir').send({ key: rk(), sample: here(), proof: await this.proof('END'), ...extra });
  }
  async breakStart(key = rk()) {
    return this.agent.post('/api/benim/mola/basla').send({ key, proof: await this.proof('BREAK') });
  }
  async breakEnd(key = rk()) {
    return this.agent.post('/api/benim/mola/bitir').send({ key, proof: await this.proof('BREAK') });
  }
}

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: t.businesses.A, validTo: null } }))!.branchId;
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  const enable = async (branchId = br, over: Record<string, unknown> = {}) =>
    ok(await y.put(`/api/personel/mobil/ayarlar/${branchId}`).send({ staffMobileEnabled: true, geoClockEnabled: true, geoLat: LAT, geoLng: LNG, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true, ...over }));
  await enable();
  const staff = async (name: string, x: { branchId?: string; manager?: boolean; phone?: boolean } = {}) => {
    const branchId = x.branchId ?? br;
    const biz = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
    const emp = ok(await y.post('/api/personel').send({ businessId: biz, branchId, fullName: name, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id as string;
    const email = `${name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, 'x')}-${randomBytes(3).toString('hex')}@${t.slug}.test`;
    const u = ok(await y.post(`/api/personel/${emp}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: !!x.manager, permissions: [] }), 201);
    const agent = request.agent(app.getHttpServer());
    ok(await agent.post('/api/auth/giris').send({ email, password: PW }));
    const phone = new Phone(agent);
    if (x.phone !== false) {
      const r = ok(await agent.post('/api/benim/cihaz/talep').send({ publicKey: phone.publicKey, label: 'Telefonum' }), 201);
      ok(await y.post(`/api/personel/mobil/cihazlar/${r.id}/onayla`));
    }
    return { emp, userId: u.userId as string, agent, phone };
  };
  const plain = async (name: string, branchId = br) => {
    const biz = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
    return ok(await y.post('/api/personel').send({ businessId: biz, branchId, fullName: name, title: 'Garson', monthlySalary: '28000.00', startDate: '2026-01-01' }), 201).id as string;
  };
  const week = async (branchId = br, ws = core.weekStartOf(today()), status = 'PUBLISHED') =>
    t.db.scheduleWeek.upsert({ where: { tenantId_branchId_weekStart: { tenantId: t.tenantId, branchId, weekStart: new Date(`${ws}T00:00:00Z`) } }, create: { tenantId: t.tenantId, branchId, weekStart: new Date(`${ws}T00:00:00Z`), status, publishedAt: new Date() }, update: { status } });
  /** Bugün yayımlanmış çalışma vardiyası: şimdiden `fromMin` dakika önce başlar */
  const shiftNow = async (employeeId: string, o: { branchId?: string; breakMinutes?: number; fromMin?: number; hours?: number; jobRoleId?: string | null } = {}) => {
    const branchId = o.branchId ?? br;
    const w = await week(branchId);
    const s = core.addMinutesIso(localNow(), -(o.fromMin ?? 60));
    const e = core.addMinutesIso(s, (o.hours ?? 8) * 60);
    return t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId, employeeId, workDate: new Date(`${s.slice(0, 10)}T00:00:00Z`), kind: 'WORK', startsAt: ts(s), endsAt: ts(e), breakMinutes: o.breakMinutes ?? 0, jobRoleId: o.jobRoleId ?? null } });
  };
  /** Açık mesaiyi `min` dakika geriye alır (mola süresi sınaması için) */
  const backdate = async (employeeId: string, min: number) => {
    const r = await t.db.workRecord.findFirstOrThrow({ where: { employeeId, actualEnd: null } });
    await t.db.workRecord.update({ where: { id: r.id }, data: { actualStart: ts(core.addMinutesIso(localNow(), -min)) } });
    return r.id;
  };
  return { t, y, br, otherBr, enable, staff, plain, week, shiftNow, backdate };
}

const finCounts = async (db: Awaited<ReturnType<typeof freshTenant>>['db'], tenantId: string) => ({
  journal: await db.journal.count({ where: { tenantId } }),
  lines: await db.journalLine.count({ where: { tenantId } }),
  stock: await db.stockMovement.count({ where: { tenantId } }),
  payroll: await db.payrollCashReview.count({ where: { tenantId } }),
  cashShift: await db.shift.count({ where: { tenantId } }),
  documents: await db.document.count({ where: { tenantId } }),
});

describe('09.33 gerçek mola', () => {
  it('mesai başlamadan mola yok; aynı anda tek açık mola (eşzamanlı istekte de); aynı anahtar tekrar kayıt açmaz', async () => {
    const { t, staff, shiftNow } = await setup('b1');
    const a = await staff('Ayla Molacı');
    await shiftNow(a.emp, { breakMinutes: 30 });
    const pre = await a.phone.breakStart();
    expect(pre.status).toBe(409);
    expect(pre.body.code).toBe('NO_OPEN_RECORD');
    ok(await a.phone.start());
    const key = rk();
    const b1 = ok(await a.phone.breakStart(key));
    expect(b1).toMatchObject({ ok: true, repeat: false });
    expect(ok(await a.phone.breakStart(key))).toMatchObject({ repeat: true, breakId: b1.breakId });
    const again = await a.phone.breakStart();
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('BREAK_OPEN');
    ok(await a.phone.breakEnd());
    // Eşzamanlı 5 "Molaya çık": tek açık mola
    const burst = await Promise.all(Array.from({ length: 5 }, () => a.phone.breakStart()));
    expect(burst.filter((r) => r.status === 200 && !r.body.repeat)).toHaveLength(1);
    for (const r of burst.filter((x) => x.status !== 200)) expect(r.body.code).toBe('BREAK_OPEN');
    expect(await t.db.workBreak.count({ where: { employeeId: a.emp, endedAt: null } })).toBe(1);
    expect(await t.db.workBreak.count({ where: { employeeId: a.emp } })).toBe(2);
    // Kayıtlı telefon imzası olmadan mola açılmaz
    ok(await a.phone.breakEnd());
    const noProof = await a.agent.post('/api/benim/mola/basla').send({ key: rk() });
    expect(noProof.status).toBe(409);
    expect(noProof.body.code).toBe('DEVICE_PROOF');
  });

  it('süreler doğru; bir vardiyada birden çok mola; planlanan mola gerçekleşmiş sayılmaz; puantajda gerçek mola', async () => {
    const { t, staff, shiftNow, backdate } = await setup('b2');
    const a = await staff('Barış Süre');
    await shiftNow(a.emp, { breakMinutes: 30 });
    const rec = ok(await a.phone.start()).recordId as string;
    // Mola başlamadan: planlanan 30 dk, gerçekleşen 0
    const p0 = ok(await a.agent.get('/api/benim/panel')).breaks;
    expect(p0).toMatchObject({ plannedMinutes: 30, totalMinutes: 0, count: 0, remainingMinutes: 30, openSince: null });
    await backdate(a.emp, 120);
    const b = ok(await a.phone.breakStart());
    await t.db.workBreak.update({ where: { id: b.breakId }, data: { startedAt: ts(core.addMinutesIso(localNow(), -20)) } });
    const p1 = ok(await a.agent.get('/api/benim/mola')).breaks;
    expect(p1.openSince).not.toBeNull();
    expect(p1.currentMinutes).toBeGreaterThanOrEqual(19);
    ok(await a.phone.breakEnd());
    let r = await t.db.workRecord.findUniqueOrThrow({ where: { id: rec } });
    expect(r.breakMinutes).toBeGreaterThanOrEqual(19);
    expect(r.breakMinutes).toBeLessThanOrEqual(21);
    // İlk molayı 60–40 dk önceye taşı (20 dk), ikinci mola 15 dk
    await t.db.workBreak.update({ where: { id: b.breakId }, data: { startedAt: ts(core.addMinutesIso(localNow(), -60)), endedAt: ts(core.addMinutesIso(localNow(), -40)) } });
    const b2 = ok(await a.phone.breakStart());
    await t.db.workBreak.update({ where: { id: b2.breakId }, data: { startedAt: ts(core.addMinutesIso(localNow(), -15)) } });
    ok(await a.phone.breakEnd());
    r = await t.db.workRecord.findUniqueOrThrow({ where: { id: rec } });
    expect(r.breakMinutes).toBeGreaterThanOrEqual(34);
    expect(r.breakMinutes).toBeLessThanOrEqual(36);
    const p2 = ok(await a.agent.get('/api/benim/panel')).breaks;
    expect(p2.count).toBe(2);
    expect(p2.overMinutes).toBeGreaterThanOrEqual(4);
    expect(p2.remainingMinutes).toBe(0);
    // Molasız başka kişi: planlanan 45 dk olsa da puantaj molası 0
    const c = await staff('Cansu Molasız');
    await shiftNow(c.emp, { breakMinutes: 45 });
    const crec = ok(await c.phone.start()).recordId;
    await backdate(c.emp, 60);
    ok(await c.phone.end());
    expect((await t.db.workRecord.findUniqueOrThrow({ where: { id: crec } })).breakMinutes).toBe(0);
    // Denetim kaydı
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: { in: ['work_break.start', 'work_break.end'] } } })).toBe(4);
  });

  it('açık molada mesai bitirme uyarılır; onayla mola mesai bitişinde kapanır', async () => {
    const { t, staff, shiftNow, backdate } = await setup('b3');
    const a = await staff('Deniz Kapanış');
    await shiftNow(a.emp, { breakMinutes: 30 });
    const rec = ok(await a.phone.start()).recordId;
    await backdate(a.emp, 90);
    const b = ok(await a.phone.breakStart());
    const warn = await a.phone.end();
    expect(warn.status).toBe(409);
    expect(warn.body.code).toBe('ACTIVE_BREAK');
    expect((await t.db.workRecord.findUniqueOrThrow({ where: { id: rec } })).actualEnd).toBeNull();
    ok(await a.phone.end({ closeBreak: true }));
    const r = await t.db.workRecord.findUniqueOrThrow({ where: { id: rec } });
    const br = await t.db.workBreak.findUniqueOrThrow({ where: { id: b.breakId } });
    expect(r.status).toBe('WORKED');
    expect(br.source).toBe('SHIFT_END');
    expect(br.endedAt!.getTime()).toBeLessThan(r.actualEnd!.getTime());
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'work_break.end_with_shift' } })).toBe(1);
  });

  it('unutulan mola düzeltme talebi; kişi kendi talebine karar veremez; yönetici onayında önceki/sonraki değer saklanır; gece yarısını geçen mola', async () => {
    const { t, staff, plain } = await setup('b4');
    const m = await staff('Mert Yönetici', { manager: true, phone: false });
    const a = await staff('Elif Gece');
    // Dün 20:00 – bugün 04:00 gece vardiyası kaydı (mobil girişli)
    const y = core.addDaysIso(today(), -1);
    const rec = await t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a.emp, branchId: (await t.db.employee.findUniqueOrThrow({ where: { id: a.emp } })).branchId!, workDate: new Date(`${y}T00:00:00Z`), status: 'WORKED', actualStart: ts(`${y}T20:00:00`), actualEnd: ts(`${today()}T04:00:00`), source: 'MOBILE' } });
    const req = ok(await a.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'BREAK', date: y, recordId: rec.id, start: '23:40', end: '00:20', reason: 'Molayı bitirmeyi unuttum' }), 201);
    // Mesai dışına taşan mola reddedilir
    const bad = await a.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'BREAK', date: y, recordId: rec.id, start: '03:50', end: '04:30', reason: 'Hatalı saat' });
    expect(bad.status).toBe(422);
    // Personelin karar ucu yok; yönetici ucu personel için kapalı
    expect((await a.agent.post(`/api/sube/mesai-talepleri/${req.id}/karar`).send({ approve: true })).status).toBe(403);
    ok(await m.agent.post(`/api/sube/mesai-talepleri/${req.id}/karar`).send({ approve: true }));
    const b = await t.db.workBreak.findFirstOrThrow({ where: { workRecordId: rec.id } });
    expect(b.source).toBe('CORRECTION');
    expect(b.startedAt.toISOString().slice(0, 16)).toBe(`${y}T23:40`);
    expect(b.endedAt!.toISOString().slice(0, 16)).toBe(`${today()}T00:20`);
    expect((await t.db.workRecord.findUniqueOrThrow({ where: { id: rec.id } })).breakMinutes).toBe(40);
    const audit = await t.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: 'work_correction.approve', entityId: req.id } });
    expect(audit.data).toMatchObject({ kind: 'BREAK', prevStart: null, newStart: `${y}T23:40:00`, newEnd: `${today()}T00:20:00`, recordBreakMinutes: 40 });
    // Var olan molanın düzeltilmesi: önceki değer talepte saklanır
    const fix = ok(await a.agent.post('/api/benim/mesai/duzeltme').send({ kind: 'BREAK', date: y, recordId: rec.id, breakId: b.id, start: '23:50', end: '00:20', reason: 'Başlangıç yanlış' }), 201);
    const wc = await t.db.workCorrection.findUniqueOrThrow({ where: { id: fix.id } });
    expect(wc.prevStart!.toISOString().slice(0, 16)).toBe(`${y}T23:40`);
    ok(await m.agent.post(`/api/sube/mesai-talepleri/${fix.id}/karar`).send({ approve: true }));
    expect((await t.db.workRecord.findUniqueOrThrow({ where: { id: rec.id } })).breakMinutes).toBe(30);
    void plain;
  });

  it('ekip merkezinde gerçek mola: molada sayısı, kim ne zamandır molada, aşım ve aynı anda çok mola uyarısı (tekrarsız, kesinti yok)', async () => {
    const { t, y, br, staff, shiftNow, backdate, enable } = await setup('b5');
    await enable(br, { maxConcurrentBreaks: 1 });
    const m = await staff('Mina Yönetici', { manager: true, phone: false });
    const a = await staff('Ali Molada');
    const b = await staff('Banu Molada');
    const c = await staff('Can Çalışıyor');
    for (const x of [a, b, c]) {
      await shiftNow(x.emp, { breakMinutes: 30 });
      ok(await x.phone.start());
      await backdate(x.emp, 120);
    }
    const ba = ok(await a.phone.breakStart());
    await t.db.workBreak.update({ where: { id: ba.breakId }, data: { startedAt: ts(core.addMinutesIso(localNow(), -40)) } });
    ok(await b.phone.breakStart());
    const o1 = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    expect(o1.counters.onBreak).toBe(2);
    expect(o1.counters.working).toBe(1);
    expect(o1.breaks.onBreak.map((x: { name: string }) => x.name).sort()).toEqual(['Ali Molada', 'Banu Molada']);
    const ali = o1.breaks.onBreak.find((x: { name: string }) => x.name === 'Ali Molada');
    expect(ali.minutes).toBeGreaterThanOrEqual(39);
    expect(ali.over).toBe(true);
    expect(o1.people.find((p: { name: string }) => p.name === 'Ali Molada')).toMatchObject({ status: 'ON_BREAK', statusLabel: 'Molada' });
    const kinds = o1.alerts.map((x: { kind: string }) => x.kind);
    expect(kinds).toContain('BREAK_OVER');
    expect(kinds).toContain('MANY_ON_BREAK');
    const over = o1.alerts.find((x: { kind: string }) => x.kind === 'BREAK_OVER');
    expect(over.severity).toBe('info');
    expect(over.detail).toMatch(/kesinti veya disiplin/);
    for (const x of o1.alerts) expect(['critical', 'warning', 'info']).toContain(x.severity);
    // Tekrar sorgu: aynı uyarı anahtarı bir kez
    const o2 = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    const keys = o2.alerts.map((x: { key: string }) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    // Merkez takibi: molada olanlar
    const board = ok(await y.get('/api/personel/sube-takip'));
    expect(board.branches.find((x: { branchId: string }) => x.branchId === br).onBreak).toBe(2);
    // Hiçbir bordro/kesinti kaydı yok
    expect(await t.db.payrollCashReview.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });
});

describe('09.33 personel mobil izin merkezi', () => {
  it('personel kendi telefonundan izin talebi açar, saatlik izin kuralları, durum takibi ve geri çekme', async () => {
    const { t, staff } = await setup('l1');
    const a = await staff('Gül İzinci', { phone: false });
    const list0 = ok(await a.agent.get('/api/benim/izin'));
    expect(list0.kinds.map((k: { label: string }) => k.label)).toEqual(['Yıllık izin', 'Haftalık izin', 'Mazeret izni', 'Ücretsiz izin', 'Sağlık raporu', 'Diğer']);
    const d1 = core.addDaysIso(today(), 10);
    const r1 = ok(await a.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: d1, to: core.addDaysIso(d1, 2), note: 'Aile ziyareti' }), 201);
    expect(r1.statusLabel).toBe('Bekliyor');
    const hourly = ok(await a.agent.post('/api/benim/izin').send({ kind: 'EXCUSE_LEAVE', from: core.addDaysIso(today(), 20), to: core.addDaysIso(today(), 20), startTime: '10:00', endTime: '12:00' }), 201);
    const badHourly = await a.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: core.addDaysIso(today(), 21), to: core.addDaysIso(today(), 21), startTime: '10:00', endTime: '12:00' });
    expect(badHourly.status).toBe(422);
    expect(badHourly.body.code).toBe('LEAVE_HOURS');
    const overlap = await a.agent.post('/api/benim/izin').send({ kind: 'OTHER_LEAVE', from: core.addDaysIso(d1, 1), to: core.addDaysIso(d1, 1) });
    expect(overlap.status).toBe(409);
    const mine = ok(await a.agent.get('/api/benim/izin')).items;
    expect(mine.find((x: { id: string }) => x.id === hourly.id)).toMatchObject({ kindLabel: 'Mazeret izni', hours: '10:00–12:00', canWithdraw: true });
    ok(await a.agent.post(`/api/benim/izin/${r1.id}/geri-cek`));
    expect((await t.db.leaveRequest.findUniqueOrThrow({ where: { id: r1.id } })).status).toBe('CANCELLED');
    expect(ok(await a.agent.get('/api/benim/izin')).items.find((x: { id: string }) => x.id === r1.id).statusLabel).toBe('Geri çekildi');
    // Başkasının talebini geri çekemez
    const b = await staff('Hakan Başka', { phone: false });
    expect((await b.agent.post(`/api/benim/izin/${hourly.id}/geri-cek`)).status).toBe(404);
  });

  it('personel kendi talebini onaylayamaz; şube yöneticisi kendi izni ve kendi açtığı talebi kesinleştiremez (merkez karar verir)', async () => {
    const { y, staff } = await setup('l2');
    const m = await staff('Nil Yönetici', { manager: true, phone: false });
    const m2 = await staff('Oya Yönetici', { manager: true, phone: false });
    const a = await staff('Pelin Personel', { phone: false });
    const d = core.addDaysIso(today(), 14);
    const own = ok(await a.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: d, to: d }), 201);
    expect((await a.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${own.id}/karar`).send({ approve: true })).status).toBe(403);
    // Yöneticinin kendi izni: kendisi ve başka şube yöneticisi kesinleştiremez
    const mine = ok(await m.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: d, to: d }), 201);
    const self = await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${mine.id}/karar`).send({ approve: true });
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('SELF_DECISION');
    const peer = await m2.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${mine.id}/karar`).send({ approve: true });
    expect(peer.status).toBe(403);
    expect(peer.body.code).toBe('CENTER_DECIDES');
    // Yöneticinin personel adına açtığı talep
    const forA = ok(await m.agent.post('/api/sube/ekip-merkezi/izin-talepleri').send({ employeeId: a.emp, kind: 'OTHER_LEAVE', from: core.addDaysIso(d, 3), to: core.addDaysIso(d, 3) }), 201);
    expect((await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${forA.id}/karar`).send({ approve: true })).body.code).toBe('SELF_DECISION');
    expect((await m2.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${forA.id}/karar`).send({ approve: true })).body.code).toBe('CENTER_DECIDES');
    const list = ok(await m2.agent.get('/api/sube/ekip-merkezi/izin-talepleri')).items;
    expect(list.find((x: { id: string }) => x.id === forA.id)).toMatchObject({ canDecide: false, centerDecides: true });
    expect(list.find((x: { id: string }) => x.id === own.id)).toMatchObject({ canDecide: true });
    for (const x of list) expect(x.ownRequest).toBeUndefined();
    // Merkez kesinleştirir; şube yöneticisi diğer personelin talebini inceler ve karar verir
    ok(await y.post(`/api/personel/izin-talepleri/${mine.id}/karar`).send({ approve: true }));
    ok(await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${own.id}/incele`));
    expect(ok(await a.agent.get('/api/benim/izin')).items.find((x: { id: string }) => x.id === own.id).statusLabel).toBe('İnceleniyor');
    ok(await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${own.id}/karar`).send({ approve: true }));
    expect((await a.agent.post(`/api/benim/izin/${own.id}/geri-cek`)).status).toBe(409);
  });

  it('onaylanan izin vardiyayla tutarlı: çakışma listelenir, vardiya sessizce silinmez; seçimle izne çevrilir; tek bildirim', async () => {
    const { t, staff, week, br } = await setup('l3');
    const m = await staff('Rana Yönetici', { manager: true, phone: false });
    const a = await staff('Selin Vardiyalı', { phone: false });
    const ws = core.addDaysIso(core.weekStartOf(today()), 7);
    const w = await week(br, ws);
    const days = [ws, core.addDaysIso(ws, 1)];
    for (const d of days) await t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId: br, employeeId: a.emp, workDate: new Date(`${d}T00:00:00Z`), kind: 'WORK', startsAt: ts(`${d}T09:00:00`), endsAt: ts(`${d}T17:00:00`), breakMinutes: 30 } });
    const req = ok(await a.agent.post('/api/benim/izin').send({ kind: 'SICK_LEAVE', from: days[0], to: days[1], note: 'Doktor kontrolü' }), 201);
    const preview = ok(await m.agent.get(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/cakisma`));
    expect(preview.shifts).toHaveLength(2);
    const blocked = await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/karar`).send({ approve: true });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('LEAVE_SHIFT_CONFLICT');
    expect(await t.db.workShift.count({ where: { employeeId: a.emp, kind: 'WORK' } })).toBe(2);
    expect((await t.db.leaveRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('PENDING');
    const done = ok(await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/karar`).send({ approve: true, resolve: 'REPLACE_SHIFTS' }));
    expect(done).toMatchObject({ status: 'APPROVED', resolution: 'REPLACED_SHIFTS', replacedShifts: 2 });
    const rows = await t.db.workShift.findMany({ where: { employeeId: a.emp, workDate: { in: days.map((d) => new Date(`${d}T00:00:00Z`)) } } });
    expect(rows.map((r) => r.kind)).toEqual(['SICK_LEAVE', 'SICK_LEAVE']);
    const notes = await t.db.notification.findMany({ where: { userId: a.userId, dedupKey: `leave:${req.id}:decision` } });
    expect(notes).toHaveLength(1);
    // Tekrar karar denemesi ikinci bildirim üretmez
    expect((await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/karar`).send({ approve: true })).status).toBe(409);
    expect(await t.db.notification.count({ where: { userId: a.userId, dedupKey: { startsWith: `leave:${req.id}` } } })).toBe(1);
  });

  it('sağlık belgesi ve hassas açıklama yalnız yetkili: yönetici yalnız "belge var" görür, merkez yöneticisi açar, finans çalışanı açamaz', async () => {
    const { t, y, staff } = await setup('l4');
    const m = await staff('Seda Yönetici', { manager: true, phone: false });
    const a = await staff('Tuna Raporlu', { phone: false });
    const d = core.addDaysIso(today(), 5);
    const req = ok(await a.agent.post('/api/benim/izin').send({ kind: 'SICK_LEAVE', from: d, to: d, note: 'Grip, rapor ekte' }), 201);
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    ok(await a.agent.post(`/api/benim/izin/${req.id}/belge`).attach('file', pdf, 'rapor.pdf'), 201);
    expect((await a.agent.post(`/api/benim/izin/${req.id}/belge`).attach('file', pdf, 'rapor2.pdf')).status).toBe(409);
    expect((await a.agent.post(`/api/benim/izin/${req.id}/belge`).attach('file', Buffer.from('MZ...'), 'x.exe')).status).toBe(422);
    const mine = await a.agent.get(`/api/benim/izin/${req.id}/belge`);
    expect(mine.status).toBe(200);
    expect(Buffer.from(mine.body).subarray(0, 4).toString()).toBe('%PDF');
    const ml = ok(await m.agent.get('/api/sube/ekip-merkezi/izin-talepleri'));
    const row = ml.items.find((x: { id: string }) => x.id === req.id);
    expect(row).toMatchObject({ note: null, noteHidden: true, hasAttachment: true, attachmentVisible: false });
    expect(JSON.stringify(ml)).not.toContain('Grip');
    const fin = await login(app, `finans1@${t.slug}.test`);
    expect((await fin.get(`/api/personel/izin-talepleri/${req.id}/belge`)).status).toBe(403);
    const finList = ok(await fin.get('/api/personel/izin-talepleri'));
    expect(JSON.stringify(finList)).not.toContain('Grip');
    const adm = await y.get(`/api/personel/izin-talepleri/${req.id}/belge`);
    expect(adm.status).toBe(200);
    expect(ok(await y.get('/api/personel/izin-talepleri')).items.find((x: { id: string }) => x.id === req.id).note).toBe('Grip, rapor ekte');
    // Denetim kaydında içerik/açıklama yok
    const logs = await t.db.auditLog.findMany({ where: { tenantId: t.tenantId, entityId: req.id } });
    expect(JSON.stringify(logs)).not.toContain('Grip');
  });

  it('eşzamanlı izin talepleri tek kayıt bırakır; başka müşterinin talebine erişilemez', async () => {
    const { t, staff } = await setup('l5');
    const m = await staff('Ufuk Yönetici', { manager: true, phone: false });
    const a = await staff('Veli Hızlı', { phone: false });
    const d = core.addDaysIso(today(), 8);
    const burst = await Promise.all(Array.from({ length: 5 }, () => a.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: d, to: d })));
    expect(burst.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await t.db.leaveRequest.count({ where: { employeeId: a.emp } })).toBe(1);
    const t2 = await secondTenant();
    const biz2 = await t2.db.business.findFirstOrThrow({ where: { tenantId: t2.tenantId } });
    const br2 = (await t2.db.branch.findFirst({ where: { tenantId: t2.tenantId } })) ?? (await t2.db.branch.create({ data: { tenantId: t2.tenantId, name: 'Öteki Şube', code: `OT${randomBytes(3).toString('hex')}` } }));
    const e2 = await t2.db.employee.create({ data: { tenantId: t2.tenantId, businessId: biz2.id, branchId: br2.id, fullName: 'Diğer Müşteri', title: 'Garson', monthlySalary: '1' } });
    const lr2 = await t2.db.leaveRequest.create({ data: { tenantId: t2.tenantId, employeeId: e2.id, branchId: br2.id, kind: 'ANNUAL_LEAVE', dateFrom: new Date(`${d}T00:00:00Z`), dateTo: new Date(`${d}T00:00:00Z`), requestedById: (await t2.db.user.findFirst({ where: { tenantId: t2.tenantId } }))?.id ?? e2.id } });
    for (const url of [`/api/sube/ekip-merkezi/izin-talepleri/${lr2.id}/karar`, `/api/sube/ekip-merkezi/izin-talepleri/${lr2.id}/incele`]) expect((await m.agent.post(url).send({ approve: true })).status).toBe(404);
    expect((await a.agent.post(`/api/benim/izin/${lr2.id}/geri-cek`)).status).toBe(404);
    expect((await a.agent.get(`/api/benim/izin/${lr2.id}/belge`)).status).toBe(404);
    expect((await t2.db.leaveRequest.findUniqueOrThrow({ where: { id: lr2.id } })).status).toBe('PENDING');
  });
});

describe('09.33 vardiya yönetimi', () => {
  it('grup başlangıç saatinden önerilir, elle değiştirilir; yayınlı programda değişiklik tek bildirim; vardiya değişimi', async () => {
    const { t, staff, br } = await setup('s1');
    const m = await staff('Zeki Yönetici', { manager: true, phone: false });
    const a = await staff('Aslı Sabah', { phone: false });
    const b = await staff('Bora Akşam', { phone: false });
    const ws = core.addDaysIso(core.weekStartOf(today()), 7);
    const d = ws;
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [a.emp], dates: [d], start: '08:00', end: '16:00', groupKind: 'MID' }), 201);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [b.emp], dates: [d], start: '16:00', end: '23:30' }), 201);
    const view = ok(await m.agent.get(`/api/sube/program?hafta=${ws}`));
    const sa = view.shifts.find((s: { employeeId: string }) => s.employeeId === a.emp);
    const sb = view.shifts.find((s: { employeeId: string }) => s.employeeId === b.emp);
    expect(sa).toMatchObject({ group: 'MID', groupManual: true, groupSuggested: 'MORNING' });
    expect(sb).toMatchObject({ group: 'EVENING', groupManual: false, groupSuggested: 'EVENING' });
    ok(await m.agent.put(`/api/sube/program/satir/${sa.id}`).send({ groupKind: 'MORNING' }));
    expect((await t.db.workShift.findUniqueOrThrow({ where: { id: sa.id } })).groupKind).toBe('MORNING');
    ok(await m.agent.put(`/api/sube/program/satir/${sa.id}`).send({ groupKind: null }));
    // Yayımla, sonra değiştir: kişiye bir bildirim; aynı değişikliğin tekrarı ikinci bildirim üretmez
    ok(await m.agent.post('/api/sube/program/yayimla').send({ weekStart: ws }));
    const before = await t.db.notification.count({ where: { userId: a.userId, dedupKey: { startsWith: 'shiftchg:' } } });
    ok(await m.agent.put(`/api/sube/program/satir/${sa.id}`).send({ start: '09:00', end: '17:00' }));
    ok(await m.agent.put(`/api/sube/program/satir/${sa.id}`).send({ start: '09:00', end: '17:00' }));
    expect(await t.db.notification.count({ where: { userId: a.userId, dedupKey: { startsWith: 'shiftchg:' } } })).toBe(before + 1);
    // Değişim: iki kişinin vardiyası yer değiştirir
    ok(await m.agent.post('/api/sube/program/degistir').send({ a: sa.id, b: sb.id }));
    const after = await t.db.workShift.findMany({ where: { branchId: br, workDate: new Date(`${d}T00:00:00Z`), kind: 'WORK' } });
    expect(after.find((r) => r.employeeId === a.emp)!.startsAt!.toISOString().slice(11, 16)).toBe('16:00');
    expect(after.find((r) => r.employeeId === b.emp)!.startsAt!.toISOString().slice(11, 16)).toBe('09:00');
    expect(await t.db.notification.count({ where: { userId: b.userId, dedupKey: { startsWith: 'shiftchg:' } } })).toBeGreaterThanOrEqual(1);
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'work_shift.swap' } })).toBe(1);
  });

  it('geçici görevlendirilen personel görevli olduğu şubede görünür; ana şubede başka şubede görünür', async () => {
    const { staff, otherBr, shiftNow, y, br } = await setup('s2');
    const m = await staff('Cem Yönetici', { manager: true, phone: false });
    const om = await staff('Defne Yönetici', { manager: true, phone: false, branchId: otherBr });
    const a = await staff('Emre Gezici', { phone: false });
    await shiftNow(a.emp, { branchId: otherBr });
    const there = ok(await om.agent.get('/api/sube/ekip-merkezi'));
    expect(there.people.find((p: { id: string }) => p.id === a.emp)).toMatchObject({ visitingFrom: expect.any(String) });
    const home = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    expect(home.people.find((p: { id: string }) => p.id === a.emp)).toMatchObject({ status: 'AWAY' });
    // Giriş yapmadan vardiyası başladı: görevli şubede ayrı uyarı
    expect(there.alerts.some((x: { kind: string }) => x.kind === 'VISITOR_NO_CLOCK')).toBe(true);
    const board = ok(await y.get('/api/personel/sube-takip'));
    expect(board.branches.find((b: { branchId: string }) => b.branchId === otherBr).visiting).toBe(1);
    void br;
  });
});

describe('09.33 personel detayı, izolasyon ve hassas alanlar', () => {
  it('personel detayı bölümleri dolu; maaş/SGK/banka/kimlik yanıtta yok; başka şube ve başka müşteri 404', async () => {
    const { t, staff, plain, otherBr, shiftNow, backdate } = await setup('p1');
    const before = await finCounts(t.db, t.tenantId);
    const m = await staff('Figen Yönetici', { manager: true, phone: false });
    const a = await staff('Gamze Detay');
    await shiftNow(a.emp, { breakMinutes: 30 });
    ok(await a.phone.start());
    await backdate(a.emp, 90);
    ok(await a.phone.breakStart());
    const tpl = ok(await m.agent.get('/api/sube/ekip-merkezi/sorumluluklar')).templates.find((x: { kind: string }) => x.kind === 'CLOSING');
    ok(await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: a.emp, templateId: tpl.id }), 201);
    ok(await m.agent.post(`/api/sube/ekip/${a.emp}/zimmet`).send({ name: 'Kasa anahtarı' }), 201);
    const p = ok(await m.agent.get(`/api/sube/ekip-merkezi/kisi/${a.emp}`));
    expect(p).toMatchObject({ name: 'Gamze Detay', status: 'ON_BREAK', statusLabel: 'Molada', homeBranch: expect.any(String), todayBranch: expect.any(String) });
    expect(p.today).toMatchObject({ plannedBreak: 30, breakSince: expect.any(String) });
    for (const k of ['schedule', 'upcoming', 'temporary', 'records', 'leaveRequests', 'responsibilityGroups', 'tasks', 'custody', 'custodyHistory']) expect(p).toHaveProperty(k);
    expect(p.responsibilityGroups.permanent.map((r: { kind: string }) => r.kind)).toContain('CLOSING');
    expect(p.custody.map((c: { name: string }) => c.name)).toContain('Kasa anahtarı');
    expect(p.custodyHistory[0]).toMatchObject({ action: 'Teslim edildi', name: 'Kasa anahtarı' });
    expect(JSON.stringify(p)).not.toMatch(SENSITIVE);
    expect(JSON.stringify(p)).not.toContain('30000');
    const foreign = await plain('Hande Başka', otherBr);
    expect((await m.agent.get(`/api/sube/ekip-merkezi/kisi/${foreign}`)).status).toBe(404);
    const t2 = await secondTenant();
    const biz2 = await t2.db.business.findFirstOrThrow({ where: { tenantId: t2.tenantId } });
    const e2 = await t2.db.employee.create({ data: { tenantId: t2.tenantId, businessId: biz2.id, fullName: 'Öteki Müşteri', title: 'Garson', monthlySalary: '1' } });
    expect((await m.agent.get(`/api/sube/ekip-merkezi/kisi/${e2.id}`)).status).toBe(404);
    // Personel, yönetici uçlarına erişemez; patron personel yönetimine erişemez
    expect((await a.agent.get(`/api/sube/ekip-merkezi/kisi/${a.emp}`)).status).toBe(403);
    const patron = await login(app, `patron@${t.slug}.test`);
    for (const u of ['/api/personel/sube-takip', '/api/personel/izin-talepleri', '/api/sube/ekip-merkezi']) expect((await patron.get(u)).status).toBe(403);
    // Finans, stok, bordro, kasa vardiyası ve belge tabloları değişmedi
    expect(await finCounts(t.db, t.tenantId)).toEqual(before);
  });
});

describe('Paket 10.1: gece yarısını geçen vardiya', () => {
  it('saat 00.40 iken dün 22.00 itibarıyla başlayan vardiya ve açık mesai bugünün ekip merkezinde ve personel detayında görünür; biten dünkü vardiya görünmez', async () => {
    const { t, staff, plain, week, br } = await setup('gv');
    const m = await staff('Gece Yönetici', { manager: true, phone: false });
    const a = await plain('Gece Çalışan');
    const b = await plain('Dün Biten');
    const clock = (globalThis as unknown as { __testClock: { set: (iso: string) => void; reset: () => void } }).__testClock;
    const d = today();
    const yd = core.addDaysIso(d, -1);
    const w = await week(br, core.weekStartOf(yd));
    // Gerçek gece vardiyası: dün 22:00 – bugün 06:00; açık mesai dün 22:05'te başladı. Saat bugün 00:40'a alınır.
    const sh = await t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId: br, employeeId: a, workDate: new Date(`${yd}T00:00:00Z`), kind: 'WORK', startsAt: ts(`${yd}T22:00:00`), endsAt: ts(`${d}T06:00:00`), breakMinutes: 0 } });
    await t.db.workRecord.create({ data: { tenantId: t.tenantId, employeeId: a, branchId: br, workDate: new Date(`${yd}T00:00:00Z`), shiftId: sh.id, status: 'STARTED', actualStart: ts(`${yd}T22:05:00`), source: 'MANAGER' } });
    await t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: w.id, branchId: br, employeeId: b, workDate: new Date(`${yd}T00:00:00Z`), kind: 'WORK', startsAt: ts(`${yd}T12:00:00`), endsAt: ts(`${yd}T20:00:00`), breakMinutes: 0 } });
    clock.set(`${d}T00:40:00+03:00`);
    try {
      const o = ok(await m.agent.get('/api/sube/ekip-merkezi'));
      expect(o.people.find((p: { id: string }) => p.id === a)).toMatchObject({ status: 'WORKING' });
      expect(o.people.find((p: { id: string }) => p.id === b)?.status).not.toBe('WORKING');
      const p = ok(await m.agent.get(`/api/sube/ekip-merkezi/kisi/${a}`));
      expect(p).toMatchObject({ status: 'WORKING', todayBranch: expect.any(String) });
    } finally {
      clock.reset();
    }
  });
});

describe('Yayın hazırlığı: ekip merkezi uyarı ayarları', () => {
  it('geç kalma toleransı ve aynı anda mola sınırı merkezden kaydedilir, sınırlar uygulanır, denetime önceki/sonraki değer yazılır', async () => {
    const { t, y, br, enable } = await setup('ay');
    const row = async () => (ok(await y.get('/api/personel/mobil')).branches as { id: string; maxConcurrentBreaks: number | null; lateGraceMinutes: number }[]).find((b) => b.id === br)!;
    expect(await row()).toMatchObject({ maxConcurrentBreaks: null, lateGraceMinutes: 10 });
    await enable(br, { maxConcurrentBreaks: 3, lateGraceMinutes: 15 });
    expect(await row()).toMatchObject({ maxConcurrentBreaks: 3, lateGraceMinutes: 15 });
    // Alan gönderilmezse değer korunur; null mola sınırını kaldırır
    await enable(br, { maxConcurrentBreaks: null });
    expect(await row()).toMatchObject({ maxConcurrentBreaks: null, lateGraceMinutes: 15 });
    const base = { staffMobileEnabled: true, geoClockEnabled: false, geoLat: null, geoLng: null, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true };
    for (const bad of [{ lateGraceMinutes: 121 }, { lateGraceMinutes: -1 }, { maxConcurrentBreaks: 0 }, { maxConcurrentBreaks: 51 }, { lateGraceMinutes: 2.5 }]) {
      expect((await y.put(`/api/personel/mobil/ayarlar/${br}`).send({ ...base, ...bad })).status).toBe(400);
    }
    expect(await row()).toMatchObject({ maxConcurrentBreaks: null, lateGraceMinutes: 15 });
    const audits = await t.db.auditLog.findMany({ where: { tenantId: t.tenantId, action: 'branch_setting.staff_mobile', entityId: br }, orderBy: { createdAt: 'asc' } });
    const last = audits.at(-1)!.data as { before: Record<string, unknown>; after: Record<string, unknown> };
    expect(last.before).toMatchObject({ maxConcurrentBreaks: 3, lateGraceMinutes: 15 });
    expect(last.after).toMatchObject({ maxConcurrentBreaks: null });
    // Patron bu ayarı değiştiremez
    const patron = await login(app, `patron@${t.slug}.test`);
    expect((await patron.put(`/api/personel/mobil/ayarlar/${br}`).send({ ...base, lateGraceMinutes: 0 })).status).toBe(403);
  });
});
