/**
 * Elle girilen gider/maliyet kaydında fatura ve irsaliye numarası: cari ekstresinde görünür, kayıttan sonra değişmez.
 * Gerçek PostgreSQL + HTTP API; tüm veriler sentetiktir.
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
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind && !a.informal)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const today = core.todayInTz();

describe('Fatura ve irsaliye numarası', () => {
  it('vadeli malzeme alımı numaralarla cariye borç yazar; satışta reddedilir; sonradan değiştirilemez', async () => {
    const t = await freshTenant('belgeno');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const supp = (await a.post('/api/cariler').send({ name: 'Örnek Toptancı (sentetik)', kind: 'SUPPLIER' })).body.id;
    const base = { businessId: t.businesses.A, branchId: branchId(t, 'KF-01') };
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'CASH_SALE', date: today, amount: '10', accountId: acc(t, t.businesses.A, 'CASH'), documentNo: 'X' })).status).toBe(400);
    const buy = await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'COST_ACCRUED', date: today, amount: '4800', category: 'Kafe malzeme maliyeti', counterpartyId: supp, dueDate: core.addDays(today, 30), documentNo: 'TPT-1001', waybillNo: 'IRS-55' });
    expect(buy.status).toBe(201);
    const d = (await a.get(`/api/cariler/${supp}`)).body;
    expect(d.statement.find((r: { journalId: string }) => r.journalId === buy.body.id)).toMatchObject({ documentNo: 'TPT-1001', waybillNo: 'IRS-55' });
    const detail = (await a.get(`/api/hareketler/${buy.body.id}`)).body;
    expect(detail).toMatchObject({ documentNo: 'TPT-1001', waybillNo: 'IRS-55' });
    await expect(t.db.journal.update({ where: { id: buy.body.id }, data: { documentNo: 'DEGISTI' } })).rejects.toThrow();
  });
});
