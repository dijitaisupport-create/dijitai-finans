/**
 * Paket 09.33 §11 performans ölçümü (yalnız PERF_0933=1 ile çalışır; normal test paketine girmez).
 * Sentetik veriyle 10 şube/70 personel, 30/300 ve 100/1.000 ölçeklerinde ekip merkezi (şube yöneticisi görünümü,
 * merkezden şube ayrıntısı) ve merkez şube takibi uçlarının yanıt süresi ve veritabanı sorgu sayısı ölçülür.
 * Sorgu sayısı: bu süreçteki pg istemcisinin gönderdiği her komut (BEGIN/COMMIT ve bağlam ayarı dahil).
 * Sonuç tablosu stdout'a ve PERF_0933_OUT dosyasına yazılır. Gerçek sunucu ölçümü değildir.
 */
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp } from './helpers';

const RUN = process.env.PERF_0933 === '1';
let queries = 0;
const origQuery = pg.Client.prototype.query;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(pg.Client.prototype as any).query = function (this: pg.Client, ...a: unknown[]) {
  queries++;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (origQuery as any).apply(this, a);
};

let app: NestExpressApplication;
beforeAll(async () => {
  if (RUN) app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const localNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Istanbul', hour12: false }).replace(' ', 'T').slice(0, 19);
const ts = (local: string) => new Date(`${local}Z`);
const weekStartOf = (d: string) => {
  const x = new Date(`${d}T12:00:00Z`);
  const dow = (x.getUTCDay() + 6) % 7;
  return new Date(x.getTime() - dow * 86400000).toISOString().slice(0, 10);
};

async function build(branchCount: number, staffCount: number) {
  const t = await freshTenant('perf');
  const db = t.db;
  const tenantId = t.tenantId;
  const now = localNow();
  const today = now.slice(0, 10);
  const nowMin = Number(now.slice(11, 13)) * 60 + Number(now.slice(14, 16));
  const biz = (await db.business.findFirst({ where: { tenantId } }))!;
  // Şubeler: pilot şubeleri + eksik kadar ek şube
  let branches = await db.branch.findMany({ where: { tenantId, active: true }, orderBy: { code: 'asc' } });
  for (let i = branches.length; i < branchCount; i++) {
    const b = await db.branch.create({ data: { tenantId, name: `Perf Şube ${i + 1}`, code: `PF-${i + 1}` } });
    await db.branchAssignment.create({ data: { tenantId, branchId: b.id, businessId: biz.id, validFrom: new Date('2020-01-01') } });
  }
  branches = (await db.branch.findMany({ where: { tenantId, active: true }, orderBy: { code: 'asc' } })).slice(0, branchCount);
  const assign = new Map((await db.branchAssignment.findMany({ where: { tenantId } })).map((a) => [a.branchId, a.businessId]));
  // Personel: ölçeğe kadar tamamla (şubelere eşit dağıt); ölçek dışı şubelerin personeli pasif
  await db.employee.updateMany({ where: { tenantId, branchId: { notIn: branches.map((b) => b.id) } }, data: { active: false } });
  const have = await db.employee.count({ where: { tenantId, active: true } });
  const extra = Math.max(0, staffCount - have);
  const rows = Array.from({ length: extra }, (_, i) => {
    const b = branches[i % branches.length];
    return { tenantId, businessId: assign.get(b.id) ?? biz.id, branchId: b.id, fullName: `Perf Personel ${i + 1}`, title: 'Barista', monthlySalary: '30000.00', startDate: new Date('2026-01-01') };
  });
  for (let i = 0; i < rows.length; i += 500) await db.employee.createMany({ data: rows.slice(i, i + 500) });
  const emps = (await db.employee.findMany({ where: { tenantId, active: true }, orderBy: { fullName: 'asc' } })).slice(0, staffCount);
  // Bu haftanın programı yayımlı; bugün herkese bir vardiya (sabah / ara / akşam)
  const ws = weekStartOf(today);
  const weeks = new Map<string, string>();
  for (const b of branches) {
    const w = await db.scheduleWeek.upsert({ where: { tenantId_branchId_weekStart: { tenantId, branchId: b.id, weekStart: new Date(ws) } }, create: { tenantId, branchId: b.id, weekStart: new Date(ws), status: 'PUBLISHED', publishedAt: new Date() }, update: { status: 'PUBLISHED' } }).catch(async () => db.scheduleWeek.findFirstOrThrow({ where: { tenantId, branchId: b.id, weekStart: new Date(ws) } }));
    weeks.set(b.id, w.id);
  }
  await db.workBreak.deleteMany({ where: { tenantId } });
  await db.workRecord.deleteMany({ where: { tenantId, workDate: new Date(today) } });
  await db.workShift.deleteMany({ where: { tenantId, workDate: new Date(today) } });
  const slots = [[7 * 60, 15 * 60], [11 * 60, 19 * 60], [15 * 60, 23 * 60]];
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
  const shiftRows = emps.filter((e) => e.branchId && weeks.has(e.branchId)).map((e, i) => {
    const [s, en] = slots[i % 3];
    return { id: randomUUID(), tenantId, weekId: weeks.get(e.branchId!)!, branchId: e.branchId!, employeeId: e.id, workDate: new Date(today), kind: 'WORK', startsAt: ts(`${today}T${hm(s)}`), endsAt: ts(`${today}T${hm(en)}`), breakMinutes: 30, _start: s, _i: i };
  });
  for (let i = 0; i < shiftRows.length; i += 500) await db.workShift.createMany({ data: shiftRows.slice(i, i + 500).map(({ _start, _i, ...r }) => r) });
  // Başlamış vardiyaların %80'i mesaide; bunların %10'u molada
  const recs = shiftRows.filter((s) => s._start <= nowMin && s._i % 5 !== 0).map((s) => ({ id: randomUUID(), tenantId, employeeId: s.employeeId, branchId: s.branchId, workDate: new Date(today), shiftId: s.id, status: 'STARTED', actualStart: s.startsAt, source: 'MOBILE' }));
  for (let i = 0; i < recs.length; i += 500) await db.workRecord.createMany({ data: recs.slice(i, i + 500) });
  const brks = recs.filter((_, i) => i % 10 === 0).map((r) => ({ tenantId, workRecordId: r.id, employeeId: r.employeeId, branchId: r.branchId, startedAt: ts(`${today}T${hm(Math.max(nowMin - 12, 0))}`), source: 'MOBILE' }));
  if (brks.length) await db.workBreak.createMany({ data: brks });
  return { slug: t.slug, branches, staff: emps.length, shifts: shiftRows.length, records: recs.length, breaks: brks.length };
}

async function measure(fn: () => Promise<{ status: number; body: unknown }>, runs = 3) {
  const out: { ms: number; q: number; bytes: number }[] = [];
  for (let i = 0; i < runs; i++) {
    const q0 = queries;
    const t0 = performance.now();
    const r = await fn();
    const ms = performance.now() - t0;
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    out.push({ ms, q: queries - q0, bytes: JSON.stringify(r.body).length });
  }
  const ms = out.map((x) => x.ms).sort((a, b) => a - b);
  return { median: Math.round(ms[Math.floor(ms.length / 2)]), max: Math.round(ms[ms.length - 1]), queries: out[out.length - 1].q, kb: Math.round(out[out.length - 1].bytes / 1024) };
}

describe.skipIf(!RUN)('Paket 09.33 performans', () => {
  const lines: string[] = ['| Ölçek | Uç | Medyan ms | En kötü ms | Sorgu | Yanıt KB |', '|---|---|---:|---:|---:|---:|'];
  for (const [b, s] of [[10, 70], [30, 300], [100, 1000]] as const) {
    it(`${b} şube / ${s} personel`, async () => {
      const d = await build(b, s);
      const admin = await login(app, `yonetici@${d.slug}.test`);
      const busiest = d.branches[0];
      const board = await measure(async () => admin.get('/api/personel/sube-takip'));
      const detail = await measure(async () => admin.get(`/api/personel/sube-takip/${busiest.id}`));
      const scale = `${b} şube / ${d.staff} personel (${d.records} mesaide, ${d.breaks} molada)`;
      lines.push(`| ${scale} | Merkez şube takibi | ${board.median} | ${board.max} | ${board.queries} | ${board.kb} |`);
      lines.push(`| ${scale} | Şube ekip merkezi (bir şube) | ${detail.median} | ${detail.max} | ${detail.queries} | ${detail.kb} |`);
      console.log(lines.slice(-2).join('\n'));
    }, 600_000);
  }
  afterAll(() => {
    const txt = lines.join('\n');
    console.log(txt);
    if (process.env.PERF_0933_OUT) writeFileSync(process.env.PERF_0933_OUT, `${txt}\n`);
  });
});
