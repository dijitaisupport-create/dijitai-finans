/**
 * Günlük yönetici özeti — gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as core from '@dijitai-finans/core';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const acc = (t: T, businessId: string, kind: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === kind)!.id;
type Item = { key: string; severity: string; title: string; reason: string; action: string; href: string; source: string; amount: string | null; count: number | null };

describe('Günlük yönetici özeti', () => {
  it('rakamlar panelle aynı; sayılmamış kasa ve eşleşmemiş virman kaynak ve önerilen adımla listelenir; kapsam korunur; patron erişemez', async () => {
    const t = await freshTenant('ozetgun');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const today = core.todayInTz();
    const yesterday = core.addDays(today, -1);
    const [A, B] = [t.businesses.A, t.businesses.B];
    const post = (b: object) => admin.post('/api/hareketler').send({ idempotencyKey: key(), ...b });
    // B'nin bir kasasında dün sayılmamış hareket
    const kasaB = t.accounts.find((a) => a.businessId === B && a.kind === 'CASH' && a.branchId)!;
    expect((await post({ type: 'CASH_SALE', businessId: B, branchId: kasaB.branchId, activityId: t.activities.find((a) => a.code === 'PARKING')!.id, date: yesterday, amount: '777', accountId: kasaB.id })).status).toBe(201);
    // A → B virmanı iki tarafta ayrı sınıflanmış
    expect((await post({ type: 'EXPENSE_PAID', businessId: A, date: yesterday, amount: '43210.55', accountId: acc(t, A, 'BANK'), category: 'Temizlik' })).status).toBe(201);
    expect((await post({ type: 'COLLECTION', businessId: B, date: yesterday, amount: '43210.55', accountId: acc(t, B, 'BANK') })).status).toBe(201);

    const r = await admin.get('/api/gunluk-ozet');
    expect(r.status).toBe(200);
    const b = r.body;
    expect(b.summary.length).toBeGreaterThan(2);
    const items = b.items as Item[];
    for (const i of items) {
      expect(i.href.startsWith('/')).toBe(true);
      expect(i.reason.length).toBeGreaterThan(5);
      expect(i.action.length).toBeGreaterThan(5);
      expect(i.source.length).toBeGreaterThan(2);
    }
    const sev = items.map((i) => ({ critical: 0, warning: 1, info: 2 })[i.severity as 'critical']);
    expect([...sev].sort((x, y) => x - y)).toEqual(sev);
    expect(items.find((i) => i.key === 'DAY_CASH')?.count).toBeGreaterThanOrEqual(1);
    expect(items.find((i) => i.key === 'INTERCO_CANDIDATES')).toBeTruthy();

    const panelDay = (await admin.get(`/api/panel?compare=custom&from=${yesterday}&to=${yesterday}`)).body;
    expect(b.metrics.yesterday.netRevenue.current).toBe(panelDay.kpis.netRevenue.current);
    const panelMtd = (await admin.get('/api/panel?compare=mtd')).body;
    expect(b.metrics.position.availableCash.current).toBe(panelMtd.kpis.availableCash.current);

    // finans2 (B, D): A tarafı kapsam dışı olduğu için virman önerisi görünmez; nakit kendi kapsamından
    const fb = (await f2.get('/api/gunluk-ozet')).body;
    expect((fb.items as Item[]).some((i) => i.key === 'INTERCO_CANDIDATES')).toBe(false);
    const f2Mtd = (await f2.get('/api/panel?compare=mtd')).body;
    expect(fb.metrics.position.availableCash.current).toBe(f2Mtd.kpis.availableCash.current);
    expect(fb.metrics.position.availableCash.current).not.toBe(b.metrics.position.availableCash.current);

    expect((await admin.get(`/api/gunluk-ozet?date=${yesterday}`)).status).toBe(422);
    const o = await owner.get('/api/gunluk-ozet');
    expect(o.status).toBe(403);
    expect(JSON.stringify(o.body)).not.toContain('43210');
  });
});
