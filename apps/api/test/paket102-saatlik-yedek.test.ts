/**
 * Paket 10.2 — saatlik yedek durumu: kurtarma noktası yalnız başarılı ve sunucu dışında doğrulanmış yedeklerden ölçülür;
 * saatlik yedek başarısızlığı ve gecikme yöneticiye bildirilir; saatlik yedek etkin değilken eski davranış değişmez.
 * Durum dosyaları geçici dizinde sentetiktir; sunucuya dokunulmaz.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshTenant, login, makeApp } from './helpers';
import { NotificationsService } from '../src/notifications/notifications.service';

let app: NestExpressApplication;
let t: Awaited<ReturnType<typeof freshTenant>>;
const dir = mkdtempSync(join(tmpdir(), 'ops102-'));
const H = 3600_000;
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d+Z$/, 'Z');
const write = (name: string, v: unknown) => writeFileSync(join(dir, name), typeof v === 'string' ? v : `${JSON.stringify(v)}\n`);
const lines = (xs: object[]) => xs.map((x) => JSON.stringify(x)).join('\n') + '\n';
const b = (schedule: 'daily' | 'hourly', msAgo: number, over: object = {}) => ({ kind: 'backup', schedule, status: 'ok', startedAt: iso(msAgo + 60_000), finishedAt: iso(msAgo), file: `finans_finans_prod_${schedule}_${msAgo}.dump.age`, size: 250000, sha256: 'a'.repeat(64), offsite: 'verified', offsiteAttempts: 1, durationSec: 4, step: 'yerel saklama süresi', error: '', ...over });
const restore = { kind: 'restore-test', status: 'ok', startedAt: iso(H), finishedAt: iso(H - 5000), source: 'offsite', file: 'x', durationSec: 3, journals: '0', prodJournals: '0', unbalanced: '0', overlaps: '0', error: '' };

beforeAll(async () => {
  t = await freshTenant('saatlik');
  app = await makeApp({ OPS_STATUS_DIR: dir, OPS_ALERT_TENANT_IDS: t.tenantId });
  write('restore-test.json', restore);
});
afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Paket 10.2 — saatlik yedek ve kurtarma noktası', () => {
  it('saatlik yedek etkin değilken: eski davranış, kurtarma noktası günlük yedekten', async () => {
    const y = await login(app, `yonetici@${t.slug}.test`);
    write('backup.json', { ...b('daily', 5 * H), schedule: undefined });
    const s = (await y.get('/api/sistem-durumu')).body;
    expect(s.alerts).toEqual([]);
    expect(s.recovery).toMatchObject({ hourlyEnabled: false, lastVerifiedSchedule: 'daily', limitHours: 26, late: false, hourly24h: null });
    expect(s.recovery.ageMinutes).toBeGreaterThanOrEqual(299);
  });

  it('doğrulanmamış veya başarısız saatlik yedek kurtarma noktası sayılmaz; gecikme ve başarısızlık bildirilir', async () => {
    const y = await login(app, `yonetici@${t.slug}.test`);
    write('backup.json', b('daily', 8 * H));
    // En yeni saatlik: başarısız; ondan önceki: yerel kaldı (sunucu dışı doğrulanmadı); doğrulanmış son: 3 saat önce
    const hist = [b('hourly', 10 * 60_000, { status: 'fail', offsite: 'failed', step: 'sunucu dışı kopya', error: 'sunucu dışı kopya 4 denemede doğrulanamadı' }), b('hourly', 70 * 60_000, { offsite: 'skipped' }), b('hourly', 3 * H)];
    write('backup-hourly.json', hist[0]);
    write('backup-hourly-history.jsonl', lines(hist));
    let s = (await y.get('/api/sistem-durumu')).body;
    expect(s.recovery.hourlyEnabled).toBe(true);
    expect(s.recovery.lastVerifiedAt).toBe(hist[2].finishedAt);
    expect(s.recovery.late).toBe(true);
    expect(s.recovery.hourly24h).toEqual({ runs: 3, verified: 1, failed: 1 });
    const keys = s.alerts.map((a: { key: string }) => a.key.split(':').slice(0, 2).join(':')).sort();
    expect(keys).toEqual(['backup-hourly:fail', 'rpo:late']);
    const svc = app.get(NotificationsService);
    await svc.runTenant(t.tenantId);
    const admin = await t.db.user.findFirstOrThrow({ where: { tenantId: t.tenantId, email: `yonetici@${t.slug}.test` } });
    const sys = await t.db.notification.findMany({ where: { tenantId: t.tenantId, kind: 'SYSTEM', resolvedAt: null } });
    expect(sys.filter((n) => n.userId === admin.id).length).toBe(2);
    expect(JSON.stringify(s)).not.toMatch(/secret|password|parola|AGE-SECRET/i);

    // Düzeldi: yeni saatlik yedek doğrulandı → uyarı yok, bildirimler kapanır
    const ok = b('hourly', 5 * 60_000);
    write('backup-hourly.json', ok);
    write('backup-hourly-history.jsonl', lines([ok, ...hist]));
    s = (await y.get('/api/sistem-durumu')).body;
    expect(s.alerts).toEqual([]);
    expect(s.recovery).toMatchObject({ late: false, lastVerifiedSchedule: 'hourly' });
    expect(s.recovery.ageMinutes).toBeLessThanOrEqual(6);
    await svc.runTenant(t.tenantId);
    expect(await t.db.notification.count({ where: { tenantId: t.tenantId, kind: 'SYSTEM', resolvedAt: null } })).toBe(0);
  });

  it('günlük yedek en yeniyse o sayılır; hiç doğrulanmış yedek yoksa gecikme olarak görünür', async () => {
    const y = await login(app, `yonetici@${t.slug}.test`);
    write('backup.json', b('daily', 30 * 60_000));
    write('backup-hourly.json', b('hourly', 90 * 60_000));
    write('backup-hourly-history.jsonl', lines([b('hourly', 90 * 60_000)]));
    let s = (await y.get('/api/sistem-durumu')).body;
    expect(s.recovery).toMatchObject({ lastVerifiedSchedule: 'daily', late: false });
    write('backup.json', b('daily', 30 * 60_000, { offsite: 'failed', status: 'fail' }));
    write('backup-hourly.json', b('hourly', 60_000, { offsite: 'failed', status: 'fail' }));
    unlinkSync(join(dir, 'backup-hourly-history.jsonl'));
    s = (await y.get('/api/sistem-durumu')).body;
    expect(s.recovery).toMatchObject({ lastVerifiedAt: null, ageMinutes: null, late: true });
    expect(s.alerts.find((a: { key: string }) => a.key === 'rpo:late:yok')).toBeTruthy();
  });
});
