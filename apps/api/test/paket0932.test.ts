/**
 * Paket 09.32: şube yöneticisi ekip merkezi. Unvan ≠ yetki, şube izolasyonu, kişi durumu (planlanan ≠ gerçekleşen),
 * geçici görevlendirme, izin/rapor, departman bazlı ihtiyaç, sorumluluk dağılımı, akıllı uyarılar (tekrarsız),
 * izin talebi akışı, merkez şube takibi ve finans/stok/bordro tablolarına etki olmaması.
 * Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import * as core from '@dijitai-finans/core';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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

const ok = (r: request.Response, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const PW = 'Sube-Parola-2026!';
const localNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Istanbul', hour12: false }).replace(' ', 'T').slice(0, 19);
const today = () => localNow().slice(0, 10);
/** Şu andan dakika kadar ileri/geri "SS:DD" (15 dakikaya yuvarlı) */
const hhmm = (deltaMin: number) => {
  const [h, m] = localNow().slice(11, 16).split(':').map(Number);
  let x = h * 60 + m + deltaMin;
  x = Math.floor(x / 15) * 15;
  x = Math.max(0, Math.min(23 * 60 + 45, x));
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};
/** hhmm gibi, ama bitiş gece yarısını geçebilir (23:57'de +120 dk → 01:45). "Şu an" her saatte aralığın içinde kalır. */
const hhmmF = (deltaMin: number) => {
  const [h, m] = localNow().slice(11, 16).split(':').map(Number);
  let x = Math.max(0, Math.floor((h * 60 + m + deltaMin) / 15) * 15);
  x %= 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};
const SENSITIVE = /monthlySalary|officialSalary|sgk|grossSalary|iban|payChannel|bonusMonthly|mealAllowance/i;

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const A = t.businesses.A;
  const br = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId: A, validTo: null } }))!.branchId;
  const otherBr = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null, branchId: { not: br } } }))!.branchId;
  const staff = async (name: string, o: { branchId?: string; manager?: boolean; title?: string } = {}) => {
    const branchId = o.branchId ?? br;
    const biz = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
    const emp = ok(await y.post('/api/personel').send({ businessId: biz, branchId, fullName: name, title: o.title ?? 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' }), 201).id as string;
    const email = `${name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, 'x')}-${randomBytes(3).toString('hex')}@${t.slug}.test`;
    const u = ok(await y.post(`/api/personel/${emp}/kullanici`).send({ email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: !!o.manager, permissions: [] }), 201);
    const agent = request.agent(app.getHttpServer());
    ok(await agent.post('/api/auth/giris').send({ email, password: PW }));
    return { emp, userId: u.userId as string, agent };
  };
  /** Kartsız personel (kullanıcı hesabı yok) */
  const plain = async (name: string, branchId = br) => {
    const biz = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
    return ok(await y.post('/api/personel').send({ businessId: biz, branchId, fullName: name, title: 'Garson', monthlySalary: '28000.00', startDate: '2026-01-01' }), 201).id as string;
  };
  const ws = core.weekStartOf(today());
  return { t, y, A, br, otherBr, staff, plain, ws };
}

const finCounts = async (db: Awaited<ReturnType<typeof freshTenant>>['db'], tenantId: string) => ({
  journal: await db.journal.count({ where: { tenantId } }),
  lines: await db.journalLine.count({ where: { tenantId } }),
  stock: await db.stockMovement.count({ where: { tenantId } }),
  payroll: await db.payrollCashReview.count({ where: { tenantId } }),
  cashShift: await db.shift.count({ where: { tenantId } }),
});

describe('09.32 unvan, yetki ve şube izolasyonu', () => {
  it('"İşletme müdürü" unvanı tek başına yönetici yetkisi vermez; sorumluluk yetki değiştirmez', async () => {
    const { t, staff } = await setup('u1');
    const titled = await staff('Unvanlı Personel', { title: 'İşletme müdürü' });
    const r = await titled.agent.get('/api/sube/ekip-merkezi');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('BRANCH_MANAGER_REQUIRED');
    const m = await staff('Şube Yöneticisi', { manager: true, title: 'Barista' });
    const before = (await t.db.user.findUniqueOrThrow({ where: { id: titled.userId } })).permissions;
    const tpl = ok(await m.agent.get('/api/sube/ekip-merkezi/sorumluluklar')).templates.find((x: { kind: string }) => x.kind === 'SHIFT_LEAD');
    ok(await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: titled.emp, templateId: tpl.id }), 201);
    expect((await t.db.user.findUniqueOrThrow({ where: { id: titled.userId } })).permissions).toEqual(before);
    // Şube yöneticisi kullanıcı yetkisi yükseltemez
    expect((await m.agent.put(`/api/kullanicilar/${titled.userId}`).send({ permissions: ['branch_manager'] })).status).toBe(403);
  });

  it('yönetici yalnız kendi şubesini görür; başka şube personeli, başka müşteri ve patron reddedilir', async () => {
    const { t, staff, plain, otherBr } = await setup('u2');
    const m = await staff('İzole Yönetici', { manager: true });
    const foreign = await plain('Başka Şube Kişisi', otherBr);
    expect((await m.agent.get(`/api/sube/ekip-merkezi/kisi/${foreign}`)).status).toBe(404);
    const perm = await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: foreign, name: 'Bar sorumlusu', kind: 'BAR' });
    expect(perm.status).toBe(403);
    const t2 = await secondTenant();
    const biz2 = await t2.db.business.findFirstOrThrow({ where: { tenantId: t2.tenantId } });
    const otherEmp = await t2.db.employee.create({ data: { tenantId: t2.tenantId, businessId: biz2.id, fullName: 'Diğer Müşteri Kişisi', title: 'Garson', monthlySalary: '1' } });
    expect((await m.agent.get(`/api/sube/ekip-merkezi/kisi/${otherEmp.id}`)).status).toBe(404);
    const patron = await login(app, `patron@${t.slug}.test`);
    expect((await patron.get('/api/personel/sube-takip')).status).toBe(403);
    expect((await patron.get('/api/sube/ekip-merkezi')).status).toBe(403);
  });
});

describe('09.32 ekip merkezi: planlanan ve gerçekleşen ayrı', () => {
  it('mesaide, geç kalan, izinli, raporlu, başka şubeye giden ve gelen; kişi detayı hassas alan içermez', async () => {
    // Senaryo "2 saat önce başlayan vardiya" ister; gece yarısından hemen sonra bu aynı gün içinde kurulamaz.
    // Saat yalnız Date için bugünün öğlesine sabitlenir (zamanlayıcılar gerçek kalır).
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today()}T12:00:00+03:00`) });
    onTestFinished(() => { vi.useRealTimers(); });
    const { t, y, staff, plain, br, otherBr, ws } = await setup('o1');
    const before = await finCounts(t.db, t.tenantId);
    const m = await staff('Ekip Yöneticisi', { manager: true });
    const om = await staff('Diğer Yönetici', { manager: true, branchId: otherBr });
    const working = await plain('Ayşe Mesaide');
    const late = await plain('Burak Gecikiyor');
    const leave = await plain('Cem İzinli');
    const sick = await plain('Deniz Raporlu');
    const away = await plain('Ece Görevli');
    const visitor = await plain('Fatih Misafir', otherBr);
    const s = hhmm(-120);
    const e = hhmm(240);
    const d = today();
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [working, late], dates: [d], start: s, end: e }), 201);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [leave], dates: [d], kind: 'ANNUAL_LEAVE' }), 201);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [sick], dates: [d], kind: 'SICK_LEAVE' }), 201);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [away], dates: [d], start: s, end: e, workBranchId: otherBr }), 201);
    ok(await om.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [visitor], dates: [d], start: s, end: e, workBranchId: br }), 201);
    ok(await m.agent.post('/api/sube/calisma').send({ employeeId: working, date: d, status: 'STARTED', start: hhmm(-90) }));
    const o = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    const st = (id: string) => o.people.find((p: { id: string }) => p.id === id);
    expect(st(working)).toMatchObject({ status: 'WORKING', late: true });
    expect(st(late)).toMatchObject({ status: 'LATE', actualStart: null });
    expect(st(leave).status).toBe('ON_LEAVE');
    expect(st(sick).status).toBe('SICK');
    expect(st(away)).toMatchObject({ status: 'AWAY' });
    expect(st(visitor)).toMatchObject({ status: 'LATE' });
    expect(st(visitor).visitingFrom).toBeTruthy();
    expect(o.counters).toMatchObject({ working: 1, late: 3, onLeave: 1, sick: 1, away: 1, visiting: 1 });
    // Vardiya grupları ve uyarılar: giriş yapmayan için tek uyarı
    expect(o.groups.length).toBeGreaterThan(0);
    expect(o.alerts.filter((a: { key: string }) => a.key === `NO_SHOW:${late}`)).toHaveLength(1);
    expect(JSON.stringify(o)).not.toMatch(SENSITIVE);
    const p = ok(await m.agent.get(`/api/sube/ekip-merkezi/kisi/${working}`));
    expect(p).toMatchObject({ name: 'Ayşe Mesaide', title: 'Garson' });
    expect(p.schedule).toHaveLength(7);
    expect(JSON.stringify(p)).not.toMatch(SENSITIVE);
    // Misafir personelin detayı açılır (bugün bu şubede), başka şubenin diğer kişisi açılmaz
    ok(await m.agent.get(`/api/sube/ekip-merkezi/kisi/${visitor}`));
    // Merkez: bütün şubeler tek ekranda, şube ayrıntısı aynı hesap
    const board = ok(await y.get('/api/personel/sube-takip'));
    const row = board.branches.find((b: { branchId: string }) => b.branchId === br);
    expect(row).toMatchObject({ planned: 3, late: 3 });
    const det = ok(await y.get(`/api/personel/sube-takip/${br}`));
    expect(det.counters).toEqual(o.counters);
    // Ekran ve okumalar finans, stok ve bordroya dokunmaz
    expect(await finCounts(t.db, t.tenantId)).toEqual(before);
  });
});

describe('09.32 departman bazlı ihtiyaç', () => {
  it('departman ihtiyacı: planlanan ve gerçekleşen ayrı; kişi tek departmanda sayılır', async () => {
    const { y, staff, plain, ws } = await setup('n1');
    const m = await staff('İhtiyaç Yöneticisi', { manager: true });
    const dep = ok(await y.post('/api/personel/departmanlar').send({ name: 'Bar' }), 201).id;
    const salon = ok(await y.post('/api/personel/departmanlar').send({ name: 'Salon' }), 201).id;
    expect((await y.post('/api/personel/departmanlar').send({ name: 'bar' })).body.code).toBe('DEPARTMENT_EXISTS');
    const a = await plain('Bar Bir');
    const b = await plain('Bar İki');
    ok(await y.put(`/api/personel/${a}/kart`).send({ departmentId: dep }));
    ok(await y.put(`/api/personel/${b}/kart`).send({ departmentId: dep }));
    const d = today();
    ok(await m.agent.post('/api/sube/program/ihtiyac').send({ scope: 'DATE', date: d, departmentId: dep, start: hhmmF(-60), end: hhmmF(120), count: 3 }));
    ok(await m.agent.post('/api/sube/program/ihtiyac').send({ scope: 'DATE', date: d, departmentId: salon, start: hhmmF(-60), end: hhmmF(120), count: 1 }));
    expect((await m.agent.post('/api/sube/program/ihtiyac').send({ scope: 'DATE', date: d, start: '08:00', end: '10:00', count: 1 })).body.code).toBe('NEED_INVALID');
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [a, b], dates: [d], start: hhmmF(-120), end: hhmmF(240) }), 201);
    ok(await m.agent.post('/api/sube/calisma').send({ employeeId: a, date: d, status: 'STARTED', start: hhmmF(-100) }));
    const o = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    const bar = o.needs.now.find((x: { label: string }) => x.label === 'Bar');
    expect(bar).toMatchObject({ need: 3, planned: 2, actual: 1, plannedGap: 1, actualGap: 2, target: 'Departman' });
    const sal = o.needs.now.find((x: { label: string }) => x.label === 'Salon');
    expect(sal).toMatchObject({ need: 1, planned: 0, actual: 0 });
    expect(o.alerts.some((x: { kind: string; title: string }) => x.kind === 'DEPT_SHORT' && x.title.startsWith('Bar'))).toBe(true);
    // Eski metin alanı kataloğa bağlanır (mükerrer departman oluşmaz)
    const c = await plain('Metinli Departman');
    ok(await y.put(`/api/personel/${c}/kart`).send({ department: 'BAR' }));
    const list = ok(await y.get('/api/personel/departmanlar')).items;
    expect(list.filter((x: { name: string }) => x.name.toLocaleLowerCase('tr-TR') === 'bar')).toHaveLength(1);
    expect(list.find((x: { id: string }) => x.id === dep).employees).toBe(3);
  });
});

describe('09.32 sorumluluk dağılımı ve uyarılar', () => {
  it('kalıcı ve günlük sorumluluk; izinli sorumlu uyarısı; kapanış sorumlusu; uyarı görüldü olarak tekrar çıkmaz', async () => {
    const { staff, plain, ws } = await setup('r1');
    const m = await staff('Sorumluluk Yöneticisi', { manager: true });
    const a = await plain('Kasa Sorumlu');
    const b = await plain('Kapanışçı');
    const d = today();
    const resp = ok(await m.agent.get('/api/sube/ekip-merkezi/sorumluluklar'));
    const tpl = (k: string) => resp.templates.find((x: { kind: string }) => x.kind === k);
    expect(resp.templates.filter((x: { critical: boolean }) => x.critical).map((x: { kind: string }) => x.kind).sort()).toEqual(['CASH', 'CLOSING', 'OPENING', 'SHIFT_LEAD']);
    ok(await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: a, templateId: tpl('CASH').id }), 201);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [a], dates: [d], kind: 'ANNUAL_LEAVE' }), 201);
    let o = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    const kinds = o.alerts.map((x: { kind: string }) => x.kind);
    expect(kinds).toContain('CRITICAL_HOLDER_AWAY');
    expect(kinds).toContain('CRITICAL_UNOWNED');
    expect(kinds).toContain('NO_CLOSER');
    // Günlük (geçici) kapanış sorumlusu
    ok(await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: b, templateId: tpl('CLOSING').id, forDate: d, shiftGroup: 'EVENING' }), 201);
    expect((await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: b, templateId: tpl('CLOSING').id, forDate: d, shiftGroup: 'EVENING' })).body.code).toBe('DUPLICATE');
    expect((await m.agent.post('/api/sube/ekip-merkezi/sorumluluklar').send({ employeeId: b, templateId: tpl('BAR').id, forDate: '2020-01-01' })).body.code).toBe('PAST_DATE');
    o = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    expect(o.alerts.map((x: { kind: string }) => x.kind)).not.toContain('NO_CLOSER');
    expect(o.responsibilities.find((x: { employeeId: string }) => x.employeeId === b)).toMatchObject({ temporary: true, shiftGroup: 'EVENING' });
    // Görüldü: aynı gün tekrar gösterilmez
    const key = o.alerts.find((x: { kind: string }) => x.kind === 'CRITICAL_UNOWNED').key;
    ok(await m.agent.post('/api/sube/ekip-merkezi/uyari/gordum').send({ key }));
    ok(await m.agent.post('/api/sube/ekip-merkezi/uyari/gordum').send({ key }));
    o = ok(await m.agent.get('/api/sube/ekip-merkezi'));
    expect(o.alerts.map((x: { key: string }) => x.key)).not.toContain(key);
    // Yarın için hazırlanmamış vardiya uyarısı (program yok)
    expect(o.alerts.map((x: { kind: string }) => x.kind)).toContain('TOMORROW_NOT_READY');
  });
});

describe('09.32 izin talebi', () => {
  it('personel talep eder; yönetici onaylar; vardiya izinle değişir; kendi talebine karar verilemez; çalışılan güne onay yok', async () => {
    const { t, y, staff, ws } = await setup('l1');
    const m = await staff('İzin Yöneticisi', { manager: true });
    const a = await staff('İzin İsteyen');
    const tomorrow = core.addDaysIso(today(), 1);
    const nextWs = core.weekStartOf(tomorrow);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: nextWs, employeeIds: [a.emp], dates: [tomorrow], start: '09:00', end: '17:00' }), 201);
    const req = ok(await a.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: tomorrow, to: tomorrow, note: 'Aile ziyareti' }), 201);
    expect((await a.agent.post('/api/benim/izin').send({ kind: 'ANNUAL_LEAVE', from: tomorrow, to: tomorrow })).body.code).toBe('LEAVE_OVERLAP');
    // Personel kendi talebine karar veremez (yönetici değil)
    expect((await a.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/karar`).send({ approve: true })).status).toBe(403);
    const list = ok(await m.agent.get('/api/sube/ekip-merkezi/izin-talepleri')).items;
    expect(list.find((x: { id: string }) => x.id === req.id)).toMatchObject({ canDecide: true, status: 'PENDING' });
    // 09.33: çalışma vardiyası olan güne izin, açık "vardiyaları izinle değiştir" seçimiyle onaylanır
    ok(await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/karar`).send({ approve: true, resolve: 'REPLACE_SHIFTS' }));
    const rows = await t.db.workShift.findMany({ where: { employeeId: a.emp, workDate: new Date(`${tomorrow}T00:00:00Z`) } });
    expect(rows.map((r) => r.kind)).toEqual(['ANNUAL_LEAVE']);
    expect((await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${req.id}/karar`).send({ approve: false })).body.code).toBe('ALREADY_DECIDED');
    expect(ok(await a.agent.get('/api/benim/izin')).items[0].statusLabel).toBe('Onaylandı');
    // Yöneticinin kendi izni: kendisi karar veremez, merkez verir
    const mine = ok(await m.agent.post('/api/benim/izin').send({ kind: 'OTHER_LEAVE', from: core.addDaysIso(today(), 3), to: core.addDaysIso(today(), 3) }), 201);
    expect((await m.agent.post(`/api/sube/ekip-merkezi/izin-talepleri/${mine.id}/karar`).send({ approve: true })).body.code).toBe('SELF_DECISION');
    expect(ok(await y.get('/api/personel/izin-talepleri?durum=PENDING')).items.find((x: { id: string }) => x.id === mine.id).canDecide).toBe(true);
    ok(await y.post(`/api/personel/izin-talepleri/${mine.id}/karar`).send({ approve: false, note: 'Yoğun gün' }));
    // Gerçekleşen çalışması olan güne izin onaylanmaz
    const d = today();
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [a.emp], dates: [d], start: hhmm(-60), end: hhmm(120) }), 201);
    ok(await m.agent.post('/api/sube/calisma').send({ employeeId: a.emp, date: d, status: 'STARTED', start: hhmm(-45) }));
    const sick = ok(await m.agent.post('/api/sube/ekip-merkezi/izin-talepleri').send({ employeeId: a.emp, kind: 'SICK_LEAVE', from: d, to: d }), 201);
    expect((await y.post(`/api/personel/izin-talepleri/${sick.id}/karar`).send({ approve: true })).body.code).toBe('LEAVE_HAS_WORK');
  });
});

describe('09.32 eksik personel bildirimi ve hafta görünümü', () => {
  it('şube bildirir, merkez görür ve kapatır; hafta görünümünde gece ekibi', async () => {
    const { y, staff, plain, ws } = await setup('s1');
    const m = await staff('Bildirim Yöneticisi', { manager: true });
    const r = ok(await m.agent.post('/api/sube/ekip-merkezi/eksik-personel').send({ date: today(), count: 2, start: '18:00', end: '23:00', note: 'Akşam yoğun' }), 201);
    expect(ok(await m.agent.get('/api/sube/ekip-merkezi')).pending.staffingReports).toBe(1);
    const list = ok(await y.get('/api/personel/eksik-personel?durum=OPEN')).items;
    expect(list.find((x: { id: string }) => x.id === r.id)).toMatchObject({ count: 2, status: 'OPEN' });
    ok(await y.post(`/api/personel/eksik-personel/${r.id}/kapat`));
    expect(ok(await m.agent.get('/api/sube/ekip-merkezi')).pending.staffingReports).toBe(0);
    const n = await plain('Gece Bekçisi');
    const day = core.addDaysIso(ws, 1);
    ok(await m.agent.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [n], dates: [day], start: '22:00', end: '06:00' }), 201);
    const w = ok(await m.agent.get(`/api/sube/ekip-merkezi/hafta?tarih=${day}`));
    const g = w.days.find((x: { date: string }) => x.date === day).groups.find((x: { group: string }) => x.group === 'NIGHT');
    expect(g.people[0]).toMatchObject({ name: 'Gece Bekçisi', start: '22:00', end: '06:00' });
  });
});
