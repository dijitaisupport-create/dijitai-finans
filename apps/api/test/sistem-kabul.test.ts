/**
 * Paket 06/A: sistem durumu (yedek, geri yükleme doğrulaması, kaynak geçmişi), yöneticiye sistem uyarısı ve
 * gerçek kullanıcı kabul testi kayıtları. Durum dosyaları geçici dizinde sentetiktir; sunucuya dokunulmaz.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshTenant, login, makeApp, secondTenant } from './helpers';
import { NotificationsService } from '../src/notifications/notifications.service';

let app: NestExpressApplication;
let t: Awaited<ReturnType<typeof freshTenant>>;
const dir = mkdtempSync(join(tmpdir(), 'ops-'));
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d+Z$/, 'Z');
const H = 3600_000;
const write = (name: string, v: unknown) => writeFileSync(join(dir, name), typeof v === 'string' ? v : `${JSON.stringify(v)}\n`);
const backup = (over: object = {}) => ({ kind: 'backup', status: 'ok', startedAt: iso(2 * H), finishedAt: iso(2 * H - 60_000), file: 'finans_finans_prod_X.dump.age', size: 240000, sha256: 'a'.repeat(64), offsite: 'verified', offsiteAttempts: 2, step: 'yerel saklama süresi', error: '', ...over });
const restore = (over: object = {}) => ({ kind: 'restore-test', status: 'ok', startedAt: iso(H), finishedAt: iso(H - 5000), source: 'offsite', file: 'finans_finans_prod_X.dump.age', durationSec: 3, journals: '0', prodJournals: '0', unbalanced: '0', overlaps: '0', error: '', ...over });
const sample = (msAgo: number, over: object = {}) => ({ at: iso(msAgo), cpus: 5, cpuPct: 4.2, load: [0.1, 0.1, 0.1], memTotalMb: 9944, memAvailMb: 5400, swapTotalMb: 1922, swapUsedMb: 0, disks: [{ path: '/', sizeMb: 107000, usedMb: 10000, availMb: 97000 }], services: [{ name: 'dijitai-finans-api', state: 'active', memMb: 233, cpuNs: 1000, restarts: 0 }], ...over });

beforeAll(async () => {
  t = await freshTenant('sistem');
  app = await makeApp({ OPS_STATUS_DIR: dir, OPS_ALERT_TENANT_IDS: t.tenantId });
});
afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Sistem durumu ve yöneticiye sistem uyarısı', () => {
  it('yalnız merkez yöneticisi görür; dosya yoksa iyi sonuç varsayılmaz; sorunlar uyarı olur ve bildirime dönüşür, sorun kalkınca sonlanır', async () => {
    const y = await login(app, `yonetici@${t.slug}.test`);
    // Dosya yok: bilinmiyor → uyarı
    let s = (await y.get('/api/sistem-durumu')).body;
    expect(s).toMatchObject({ configured: true, backup: null, restore: null });
    expect(s.alerts.map((a: { key: string }) => a.key)).toEqual(['backup:missing', 'restore:missing']);

    // Sağlıklı durum: uyarı yok (ilk denemesi başarısız olup tekrar denemede doğrulanan kopya da sağlıklıdır)
    write('backup.json', backup());
    write('restore-test.json', restore());
    write('resources.jsonl', [sample(20 * 60_000), sample(10 * 60_000), sample(60_000)].map((x) => JSON.stringify(x)).join('\n') + '\n');
    s = (await y.get('/api/sistem-durumu')).body;
    expect(s.alerts).toEqual([]);
    expect(s.backup).toMatchObject({ status: 'ok', offsite: 'verified', offsiteAttempts: 2 });
    expect(s.resources).toHaveLength(3);
    expect(s.latest.memAvailMb).toBe(5400);
    expect(JSON.stringify(s)).not.toMatch(/key|secret|password|parola/i);

    // Yetki: finans çalışanı, patron ve başka müşteri yöneticisi göremez/göremez (yalnız kendi müşterisinin yöneticisi)
    expect((await (await login(app, `finans1@${t.slug}.test`)).get('/api/sistem-durumu')).status).toBe(403);
    expect((await (await login(app, `patron@${t.slug}.test`)).get('/api/sistem-durumu')).status).toBe(403);

    // Başarısız yedek + dolu disk + durmuş hizmet → uyarılar; yöneticiye SYSTEM bildirimi (tek sefer)
    write('backup.json', backup({ status: 'fail', offsite: 'failed', offsiteAttempts: 4, step: 'sunucu dışı kopya', error: 'sunucu dışı kopya 4 denemede doğrulanamadı' }));
    write('resources.jsonl', JSON.stringify(sample(60_000, { disks: [{ path: '/', sizeMb: 100000, usedMb: 90000, availMb: 10000 }], services: [{ name: 'dijitai-finans-web', state: 'failed', memMb: null, cpuNs: null, restarts: 3 }] })) + '\n');
    s = (await y.get('/api/sistem-durumu')).body;
    expect(s.alerts.map((a: { key: string }) => a.key).sort()).toEqual(['backup:fail:finans_finans_prod_X.dump.age', 'disk:/', 'svc:dijitai-finans-web']);
    const svc = app.get(NotificationsService);
    await svc.runTenant(t.tenantId);
    await svc.runTenant(t.tenantId);
    const sys = await t.db.notification.findMany({ where: { tenantId: t.tenantId, kind: 'SYSTEM' } });
    const admin = await t.db.user.findFirstOrThrow({ where: { tenantId: t.tenantId, email: `yonetici@${t.slug}.test` } });
    expect(sys.filter((n) => n.userId === admin.id)).toHaveLength(3);
    // Finans çalışanına sistem uyarısı gitmez
    expect(sys.every((n) => n.userId === admin.id || false)).toBe(true);
    // Dış mesaj genel metindir (dosya adı, hata ayrıntısı yok)
    expect(svc.captured.filter((m) => m.subject.includes('Sistem')).every((m) => !m.text.includes('finans_finans_prod'))).toBe(true);

    // Sorun giderildi: bildirimler sonlanır
    write('backup.json', backup());
    write('resources.jsonl', JSON.stringify(sample(60_000)) + '\n');
    await svc.runTenant(t.tenantId);
    const after = await t.db.notification.findMany({ where: { tenantId: t.tenantId, kind: 'SYSTEM' } });
    expect(after.every((n) => n.resolvedAt !== null)).toBe(true);

    // Gecikmiş yedek (sınır 26 saat) ve eski geri yükleme doğrulaması
    write('backup.json', backup({ finishedAt: iso(30 * H) }));
    write('restore-test.json', restore({ status: 'fail', error: 'Özet doğrulanamadı' }));
    s = (await y.get('/api/sistem-durumu')).body;
    expect(s.alerts.map((a: { key: string; severity: string }) => `${a.key.split(':')[0]}:${a.key.split(':')[1]}:${a.severity}`).sort()).toEqual(['backup:stale:critical', 'restore:fail:critical']);

    // Uyarı başka müşterinin yöneticisine gitmez
    const s2 = await secondTenant();
    await svc.runTenant(s2.tenantId);
    expect(await t.db.notification.count({ where: { tenantId: s2.tenantId, kind: 'SYSTEM' } })).toBe(0);
  });
});

describe('Gerçek kullanıcı kabul testi kayıtları', () => {
  it('senaryo başlatılır, adımlar kaydedilir, eksik adımla bitirilemez, sonuç ve ölçümler hesaplanır; yetki ve müşteri ayrımı', async () => {
    const y = await login(app, `yonetici@${t.slug}.test`);
    const list0 = (await y.get('/api/kabul-testi')).body;
    expect(list0.scenarios.length).toBeGreaterThanOrEqual(4);
    expect(list0.metrics.find((m: { scenarioKey: string }) => m.scenarioKey === 'owner-read')).toMatchObject({ runs: 0, successPct: null, helpPct: null, avgStepSec: null });
    expect((await y.post('/api/kabul-testi').send({ scenarioKey: 'yok', testerLabel: 'Patron', testerRole: 'Patron', environment: 'PILOT' })).status).toBe(400);
    const run = (await y.post('/api/kabul-testi').send({ scenarioKey: 'owner-read', testerLabel: 'Patron 1', testerRole: 'Patron', environment: 'PILOT' })).body;
    expect(run.id).toBeTruthy();
    expect((await y.put(`/api/kabul-testi/${run.id}/adim/login`).send({ result: 'PASS', durationSec: 20, helpNeeded: false, errorCount: 0 })).status).toBe(200);
    expect((await y.put(`/api/kabul-testi/${run.id}/adim/yok`).send({ result: 'PASS' })).body.code).toBe('UNKNOWN_STEP');
    expect((await y.post(`/api/kabul-testi/${run.id}/bitir`).send({})).body.code).toBe('UAT_INCOMPLETE');
    await y.put(`/api/kabul-testi/${run.id}/adim/read`).send({ result: 'PASS', durationSec: 60, helpNeeded: true, errorCount: 1, note: '"Geçici" işaretini sordu' });
    // Aynı adım yeniden kaydedilebilir (son değer geçerli)
    await y.put(`/api/kabul-testi/${run.id}/adim/compare`).send({ result: 'FAIL', durationSec: 100, errorCount: 2 });
    await y.put(`/api/kabul-testi/${run.id}/adim/compare`).send({ result: 'PASS', durationSec: 40, errorCount: 0 });
    expect((await y.post(`/api/kabul-testi/${run.id}/bitir`).send({})).body.status).toBe('PASSED');
    expect((await y.put(`/api/kabul-testi/${run.id}/adim/read`).send({ result: 'FAIL' })).body.code).toBe('UAT_CLOSED');
    const m = (await y.get('/api/kabul-testi')).body.metrics.find((x: { scenarioKey: string }) => x.scenarioKey === 'owner-read');
    expect(m).toMatchObject({ runs: 1, successPct: 100, helpPct: 33, errors: 1, avgStepSec: 40 });
    // Yetki ve müşteri ayrımı
    expect((await (await login(app, `finans1@${t.slug}.test`)).get('/api/kabul-testi')).status).toBe(403);
    expect((await (await login(app, `patron@${t.slug}.test`)).post('/api/kabul-testi').send({ scenarioKey: 'owner-read', testerLabel: 'x y', testerRole: 'Patron', environment: 'PILOT' })).status).toBe(403);
    const s2 = await secondTenant();
    const y2 = await login(app, `yonetici@${s2.slug}.test`);
    expect((await y2.get('/api/kabul-testi')).body.runs.find((r: { id: string }) => r.id === run.id)).toBeUndefined();
    expect((await y2.put(`/api/kabul-testi/${run.id}/adim/read`).send({ result: 'PASS' })).status).toBe(404);
  });
});
