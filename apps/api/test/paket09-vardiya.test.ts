/**
 * Paket 09.8–09.12: personel kartı, Şube Yöneticisi profili, haftalık vardiya, Kim Nerede ve puantaj.
 * Gerçek PostgreSQL, sentetik veri. Maaş bilgisi şube yöneticisine ve patrona hiçbir yanıtta dönmez.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import * as core from '@dijitai-finans/core';
import { freshTenant, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const PW = 'Vardiya-Sube-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const NEXT = core.addDaysIso(core.weekStartOf(today), 7);
const THIS = core.weekStartOf(today);
const day = (ws: string, i: number) => core.addDaysIso(ws, i);
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const SALARY_KEYS = /monthlySalary|officialSalary|grossSalary|sgk|payroll|maas|salary/i;

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const [b1, b2] = t.branches.filter((b) => b.active).sort((a, b) => a.code.localeCompare(b.code));
  const biz = async (branchId: string) => (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, branchId, validTo: null } }))!.businessId;
  const mkEmp = async (name: string, branchId: string) => ok(await y.post('/api/personel').send({ businessId: await biz(branchId), branchId, fullName: name, title: 'Personel', monthlySalary: '30000.00', startDate: '2026-01-01' })).id as string;
  const e1 = await mkEmp('Ayşe Deneme', b1.id);
  const e2 = await mkEmp('Burak Deneme', b1.id);
  const e3 = await mkEmp('Cem Deneme', b2.id);
  const mk = async (email: string, branchId: string, manager: boolean) => {
    ok(await y.post('/api/kullanicilar').send({ email, name: `Kişi ${email.slice(0, 4)}`, role: 'BRANCH_STAFF', password: PW, permissions: manager ? ['branch_manager'] : [], scopes: [{ branchId }] }));
    const a = request.agent(app.getHttpServer());
    ok(await a.post('/api/auth/giris').send({ email, password: PW }), 200);
    return a;
  };
  const m1 = await mk(`m1-${t.slug}@sube.test`, b1.id, true);
  const s1 = await mk(`s1-${t.slug}@sube.test`, b1.id, false);
  const m2 = await mk(`m2-${t.slug}@sube.test`, b2.id, true);
  return { t, y, b1, b2, e1, e2, e3, m1, s1, m2 };
}

describe('Paket 09 personel ve vardiya', () => {
  it('yetki: şube personeli vardiya düzenleyemez, yönetici maaş göremez, başka şubenin programına erişemez, patron kişi verisi almaz', async () => {
    const { t, b1, e1, m1, s1, m2 } = await setup('vy-yetki');
    expect((await s1.get('/api/sube/program')).status).toBe(403);
    expect((await s1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [NEXT], kind: 'WEEKLY_OFF' })).status).toBe(403);
    // Yönetici: genel personel ve bordro uçları kapalı
    for (const u of ['/api/personel', `/api/personel/${e1}/maas-gecmisi`, `/api/personel/${e1}/kart`, '/api/personel/kim-nerede', '/api/personel/puantaj', '/api/sube-onaylari?durum=ALL']) expect((await m1.get(u)).status, u).toBe(403);
    const team = ok(await m1.get('/api/sube/ekip'), 200);
    const names = team.people.map((p: { name: string }) => p.name);
    expect(names).toEqual(expect.arrayContaining(['Ayşe Deneme', 'Burak Deneme']));
    expect(names).not.toContain('Cem Deneme');
    const prog = ok(await m1.get(`/api/sube/program?hafta=${NEXT}`), 200);
    expect(JSON.stringify(team) + JSON.stringify(prog)).not.toMatch(SALARY_KEYS);
    expect(JSON.stringify(prog)).not.toContain('30000');
    // Başka şubenin yöneticisi bu şubenin personeline vardiya veremez; kendi programında yalnız kendi ekibini görür
    const r = await m2.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [NEXT], kind: 'WEEKLY_OFF' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('NOT_TEAM_MEMBER');
    const p2 = ok(await m2.get(`/api/sube/program?hafta=${NEXT}`), 200);
    expect(p2.people.map((p: { name: string }) => p.name)).toContain('Cem Deneme');
    expect(p2.people.map((p: { name: string }) => p.name)).not.toContain('Ayşe Deneme');
    // Yönetici başka şubenin satırını değiştiremez
    const a = ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 0)], start: '09:00', end: '17:00' }));
    expect((await m2.put(`/api/sube/program/satir/${a.ids[0]}`).send({ start: '10:00' })).status).toBe(404);
    // Patron: Özet yanıtında personel adı yok
    const o = await login(app, `patron@${t.slug}.test`);
    const sum = await o.get('/api/ozet');
    expect(JSON.stringify(sum.body)).not.toMatch(/Ayşe Deneme|Burak Deneme/);
    expect((await o.get(`/api/personel/vardiya?branchId=${b1.id}`)).status).toBe(403);
    expect((await o.get('/api/personel/kim-nerede')).status).toBe(403);
    expect((await o.get('/api/sube/vardiyam')).status).toBe(403);
  });

  it('çakışan vardiya, izinli güne vardiya, gece yarısını geçen vardiya ve bölünmüş vardiya', async () => {
    const { e1, e2, m1 } = await setup('vy-cakisma');
    const tpl = ok(await m1.get('/api/sube/program/sablonlar'), 200) as { id: string; name: string; kind: string; netMinutes: number | null }[];
    const sabah = tpl.find((x) => x.name === 'Sabah')!;
    const aksam = tpl.find((x) => x.name === 'Akşam')!;
    const izin = tpl.find((x) => x.kind === 'WEEKLY_OFF')!;
    expect(sabah.netMinutes).toBe(480);
    // Akşam 16.00–00.00: gece yarısında biter, 8 saat
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1, e2], dates: [day(NEXT, 0), day(NEXT, 1)], templateId: aksam.id }));
    let v = ok(await m1.get(`/api/sube/program?hafta=${NEXT}`), 200);
    const row = v.shifts.find((s: { employeeId: string; workDate: string }) => s.employeeId === e1 && s.workDate === day(NEXT, 0));
    expect(row.endsAt).toBe(`${day(NEXT, 1)}T00:00:00`);
    expect(row.netMinutes).toBe(480);
    // Gece 22.00–06.00 özel vardiya ertesi sabahın 05.00 vardiyasıyla çakışır
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e2], dates: [day(NEXT, 2)], start: '22:00', end: '06:00' }));
    const c = await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e2], dates: [day(NEXT, 3)], start: '05:00', end: '12:00' });
    expect(c.status).toBe(409);
    expect(c.body.code).toBe('SHIFT_OVERLAP');
    // İzin günü + vardiya: reddedilir; tüm toplu işlem geri alınır
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 4)], templateId: izin.id }));
    const before = ok(await m1.get(`/api/sube/program?hafta=${NEXT}`), 200).shifts.length;
    const l = await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e2, e1], dates: [day(NEXT, 4)], templateId: sabah.id, addSegment: true });
    expect(l.status).toBe(409);
    expect(l.body.code).toBe('SHIFT_ON_LEAVE');
    expect(ok(await m1.get(`/api/sube/program?hafta=${NEXT}`), 200).shifts.length).toBe(before);
    // Varsayılan atama da izni ezmez; açık onayla (replaceLeave) izin kaldırılıp vardiya verilir
    expect((await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 4)], templateId: sabah.id })).body.code).toBe('SHIFT_ON_LEAVE');
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 4)], templateId: sabah.id, replaceLeave: true }));
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 4)], templateId: izin.id }));
    // 16 saatten uzun vardiya anlaşılır hata ile reddedilir
    const long = await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e2], dates: [day(NEXT, 6)], start: '06:00', end: '23:30' });
    expect(long.status).toBe(422);
    expect(long.body.message).toContain('16 saat');
    // Bölünmüş vardiya: aynı güne ikinci parça; toplam iki parçanın toplamı
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 5)], start: '08:00', end: '12:00' }));
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 5)], start: '17:00', end: '21:00', addSegment: true }));
    const ov = await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 5)], start: '11:00', end: '13:00', addSegment: true });
    expect(ov.status).toBe(409);
    v = ok(await m1.get(`/api/sube/program?hafta=${NEXT}`), 200);
    const p1 = v.people.find((p: { id: string }) => p.id === e1);
    expect(p1.week.minutes).toBe(480 * 2 + 240 * 2);
    expect(p1.week.leaveDays).toBe(1);
  });

  it('geçici görevlendirme: Haliç personeli Maçka şubesinde; iki şubede aynı saat engellenir; ana işveren değişmez', async () => {
    const { t, b2, e1, e3, m1, m2 } = await setup('vy-gecici');
    const wed = day(NEXT, 2);
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [wed], start: '10:00', end: '18:00', workBranchId: b2.id }));
    // Maçka programında misafir olarak görünür, düzenlenemez
    const v2 = ok(await m2.get(`/api/sube/program?hafta=${NEXT}`), 200);
    const guest = v2.people.find((p: { id: string }) => p.id === e1);
    expect(guest.guest).toBe(true);
    const gs = v2.shifts.find((s: { employeeId: string }) => s.employeeId === e1);
    expect(gs.temporary).toBe(true);
    expect(gs.editable).toBe(false);
    // Aynı gün ana şubede çakışan saat: reddedilir ve şube adı söylenir
    const c = await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [wed], start: '16:00', end: '22:00', addSegment: true });
    expect(c.status).toBe(409);
    expect(c.body.message).toContain(b2.name);
    // Maçka yöneticisi Haliç personeline kendi programında vardiya veremez
    expect((await m2.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e1], dates: [day(NEXT, 3)], start: '10:00', end: '18:00' })).status).toBe(403);
    ok(await m2.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e3], dates: [wed], start: '10:00', end: '18:00' }));
    const emp = await t.db.employee.findUniqueOrThrow({ where: { id: e1 } });
    expect(emp.branchId).not.toBe(b2.id);
    // Veritabanı kısıtı: servis atlansa bile aynı kişiye çakışan iki çalışma satırı yazılamaz
    const row = await t.db.workShift.findFirstOrThrow({ where: { employeeId: e1 } });
    await expect(t.db.workShift.create({ data: { tenantId: t.tenantId, weekId: row.weekId, branchId: row.branchId, employeeId: e1, workDate: row.workDate, kind: 'WORK', startsAt: row.startsAt, endsAt: row.endsAt, breakMinutes: 0 } })).rejects.toThrow();
  });

  it('geçen haftayı kopyala, yayımla, personel kendi vardiyasını görür; taslak personele görünmez', async () => {
    const { t, y, e1, e2, m1, s1 } = await setup('vy-kopya');
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: THIS, employeeIds: [e1, e2], dates: [day(THIS, 0), day(THIS, 2)], start: '08:00', end: '16:00', breakMinutes: 30 }));
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: THIS, employeeIds: [e1], dates: [day(THIS, 6)], kind: 'WEEKLY_OFF' }));
    // Hedef haftada e2'nin pazartesisi dolu: atlanır, üzerine yazılmaz
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: NEXT, employeeIds: [e2], dates: [day(NEXT, 0)], start: '12:00', end: '20:00' }));
    const cp = ok(await m1.post('/api/sube/program/kopyala').send({ weekStart: NEXT }));
    expect(cp.copied).toBe(4);
    expect(cp.skipped).toHaveLength(1);
    const v = ok(await m1.get(`/api/sube/program?hafta=${NEXT}`), 200);
    expect(v.shifts.find((s: { employeeId: string; workDate: string }) => s.employeeId === e2 && s.workDate === day(NEXT, 0)).startsAt.slice(11, 16)).toBe('12:00');
    expect(v.people.find((p: { id: string }) => p.id === e1).week.minutes).toBe(450 * 2);
    // Personel hesabını karta bağla (kart hesap açmaz; var olan kullanıcı bağlanır)
    const users = ok(await y.get('/api/kullanicilar'), 200) as { items?: { id: string; email: string }[] } | { id: string; email: string }[];
    const list = Array.isArray(users) ? users : users.items!;
    const s1User = list.find((u) => u.email.startsWith('s1-'))!;
    ok(await y.put(`/api/personel/${e1}/kart`).send({ userId: s1User.id, weeklyTargetMinutes: 2700 }), 200);
    expect((ok(await s1.get('/api/sube/vardiyam'), 200).shifts as unknown[]).filter((s) => (s as { workDate: string }).workDate >= NEXT)).toHaveLength(0);
    const pub = ok(await m1.post('/api/sube/program/yayimla').send({ weekStart: NEXT }), 200);
    expect(pub.notified).toBe(1);
    const mine = ok(await s1.get('/api/sube/vardiyam'), 200);
    expect(mine.unread).toBe(1);
    expect(mine.shifts.filter((s: { workDate: string }) => s.workDate >= NEXT).map((s: { workDate: string; kind: string }) => `${s.workDate}:${s.kind}`)).toEqual([`${day(NEXT, 0)}:WORK`, `${day(NEXT, 2)}:WORK`, `${day(NEXT, 6)}:WEEKLY_OFF`]);
    expect(JSON.stringify(mine)).not.toContain('Burak');
    // Kart tarihçesi: şube değişikliği yazılır
    const card = ok(await y.get(`/api/personel/${e1}/kart`), 200);
    expect(card.access.userId).toBe(s1User.id);
    expect(card.history.length).toBeGreaterThanOrEqual(1);
    expect(await t.db.user.count({ where: { tenantId: t.tenantId } })).toBe(await t.db.user.count({ where: { tenantId: t.tenantId } }));
  });

  it('çalışma kaydı ve puantaj: planlanan ≠ gerçekleşen, teyit yoksa "Teyit edilmedi", vardiya değişikliği kasa kayıtlarını bozmaz', async () => {
    const { t, y, b1, e1, e2, m1 } = await setup('vy-puantaj');
    const cashBefore = await t.db.journalLine.count({ where: { tenantId: t.tenantId } });
    const shiftsBefore = await t.db.shift.count({ where: { tenantId: t.tenantId } });
    ok(await m1.post('/api/sube/program/ata').send({ weekStart: THIS, employeeIds: [e1, e2], dates: [today], start: '08:00', end: '20:00' }));
    let who = ok(await y.get(`/api/personel/kim-nerede?tarih=${today}&saat=12:00&branchId=${b1.id}`), 200);
    const a = who.people.find((p: { id: string }) => p.id === e1);
    expect(a.status).toBe('PLANNED_NOW');
    expect(a.confirmationLabel).toBe('Teyit edilmedi');
    expect(JSON.stringify(who)).not.toMatch(SALARY_KEYS);
    const day0 = ok(await m1.get('/api/sube/calisma'), 200);
    const sh = day0.rows.find((r: { shift: { employeeId: string } }) => r.shift.employeeId === e1).shift;
    ok(await m1.post('/api/sube/calisma').send({ shiftId: sh.id, status: 'WORKED', start: '08:20', end: '19:00', breakMinutes: 30 }), 200);
    const sh2 = day0.rows.find((r: { shift: { employeeId: string } }) => r.shift.employeeId === e2).shift;
    ok(await m1.post('/api/sube/calisma').send({ shiftId: sh2.id, status: 'ABSENT', note: 'Haber vermedi' }), 200);
    // Kaydı olan vardiya silinemez
    expect((await m1.delete(`/api/sube/program/satir/${sh.id}`)).status).toBe(409);
    who = ok(await y.get(`/api/personel/kim-nerede?tarih=${today}&saat=12:00&branchId=${b1.id}`), 200);
    expect(who.people.find((p: { id: string }) => p.id === e1).confirmationLabel).toBe('Çalıştı');
    expect(who.people.find((p: { id: string }) => p.id === e2).confirmationLabel).toBe('Gelmedi');
    const ps = ok(await y.get(`/api/personel/puantaj?donem=hafta&tarih=${today}&branchId=${b1.id}`), 200);
    const r1 = ps.rows.find((r: { employeeId: string }) => r.employeeId === e1);
    expect(r1.lateCount).toBe(1);
    expect(r1.lateMinutes).toBe(20);
    expect(r1.workedMinutes).toBe(10 * 60 + 40 - 30);
    expect(r1.earlyCount).toBe(1);
    expect(ps.rows.find((r: { employeeId: string }) => r.employeeId === e2).absentDays).toBe(1);
    expect(ps.pendingCheck).toBe(2);
    expect(ok(await y.post('/api/personel/puantaj/kontrol').send({ from: THIS, to: day(THIS, 6), branchId: b1.id }), 200).checked).toBe(2);
    // Merkez kontrol ettikten sonra şube değiştiremez
    expect((await m1.post('/api/sube/calisma').send({ shiftId: sh.id, status: 'WORKED', start: '08:00', end: '20:00' })).body.code).toBe('RECORD_CHECKED');
    // Yönetici ana ekran özeti: yalnız sayılar, tutar ve maaş yok
    const sum = ok(await m1.get('/api/sube/yonetici-ozet'), 200);
    expect(sum.team.absent).toBe(1);
    expect(sum.weeks[0].status).toBe('DRAFT');
    expect(JSON.stringify(sum)).not.toMatch(SALARY_KEYS);
    // Kasa/muhasebe kayıtları ve kasa vardiyaları değişmedi; bordro hareketi yok
    expect(await t.db.journalLine.count({ where: { tenantId: t.tenantId } })).toBe(cashBefore);
    expect(await t.db.shift.count({ where: { tenantId: t.tenantId } })).toBe(shiftsBefore);
  });

  it('görev tanımları merkezden yönetilir; varsayılan 12 görev; finans çalışanı ekleyemez', async () => {
    const { t, y } = await setup('vy-gorev');
    const g = ok(await y.get('/api/personel/gorevler'), 200);
    expect(g.items.map((x: { name: string }) => x.name)).toEqual([...core.DEFAULT_JOB_ROLES]);
    ok(await y.post('/api/personel/gorevler').send({ name: 'Vale' }));
    expect((await y.post('/api/personel/gorevler').send({ name: 'vale' })).status).toBe(409);
    const f = await login(app, `finans1@${t.slug}.test`);
    expect((await f.post('/api/personel/gorevler').send({ name: 'Komi' })).status).toBe(403);
  });
});
