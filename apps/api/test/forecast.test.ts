/**
 * Nakit tahmini — gerçek PostgreSQL + HTTP API, sentetik veri. Tarihler bugüne göre hesaplanır.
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

type Src = { source: string; count: number; total: string };

describe('Nakit tahmini', () => {
  it('kayıtlı vadeli borç kesin, kaydı olmayan kira ve maaş tahmini; bordro izni yoksa maaş dahil edilmez; patron erişemez', async () => {
    const t = await freshTenant('tahmin');
    const today = core.todayInTz();
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const biz = t.businesses.A;

    const base = (await admin.get(`/api/nakit-tahmini?businessId=${biz}`)).body;
    const supp = (await admin.post('/api/cariler').send({ name: 'Tahmin Tedarikçi (sentetik)', kind: 'SUPPLIER' })).body.id;
    const due = core.addDays(today, 5);
    expect((await admin.post('/api/hareketler').send({ type: 'EXPENSE_ACCRUED', idempotencyKey: key(), businessId: biz, date: today, dueDate: due, amount: '7500', category: 'Temizlik', counterpartyId: supp })).status).toBe(201);
    const emp = await admin.post('/api/personel').send({ businessId: biz, fullName: 'Tahmin Personel (sentetik)', title: 'Kasiyer', monthlySalary: '30000', startDate: '2026-01-01' });
    expect(emp.status).toBe(201);

    const r = (await admin.get(`/api/nakit-tahmini?businessId=${biz}`)).body;
    expect(r.opening).toBe(base.opening);
    const w7 = r.horizons.find((h: { days: number }) => h.days === 7);
    const b7 = base.horizons.find((h: { days: number }) => h.days === 7);
    expect(core.money(w7.firmOut).minus(b7.firmOut).toFixed(2)).toBe('7500.00');
    expect(r.salaryIncluded).toBe(true);
    const sal = (r.bySource as Src[]).find((s) => s.source === 'SALARY');
    expect(sal && core.money(sal.total).lte(-30000)).toBe(true);
    expect(r.upcoming.some((u: { date: string; amount: string; certainty: string }) => u.date === due && u.amount === '-7500.00' && u.certainty === 'FIRM')).toBe(true);
    // Kesin kapanış = açılış + kesin giriş − kesin çıkış
    expect(core.money(r.opening).plus(w7.firmIn).minus(w7.firmOut).toFixed(2)).toBe(w7.closingFirm);

    // Finans çalışanı 2: A işletmesi kapsam dışı → yalnız kendi kapsamı; bordro izni yok → maaş yok, kişi adı yok
    const f = await f2.get('/api/nakit-tahmini');
    expect(f.status).toBe(200);
    expect(f.body.salaryIncluded).toBe(false);
    expect(f.body.gaps.join(' ')).toMatch(/bordro/);
    expect(f.body.upcoming.every((u: { businessId: string }) => u.businessId !== biz)).toBe(true);
    expect(JSON.stringify(f.body)).not.toMatch(/Tahmin Personel/);
    const out = await f2.get(`/api/nakit-tahmini?businessId=${biz}`);
    expect(out.body.upcoming ?? []).toHaveLength(0);

    const o = await owner.get('/api/nakit-tahmini');
    expect(o.status).toBe(403);
  });
});
