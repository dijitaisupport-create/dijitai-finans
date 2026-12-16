/**
 * Paket 03-2 Cari hesaplar: işletme bazında ayrı bakiye ve yürüyen bakiye, elle faturalar, ödemeler, irsaliyeler,
 * belgeler izni. Gerçek PostgreSQL + HTTP API; tüm veriler sentetiktir.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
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
const D = '2026-12-10';

describe('Cari hesap kartı', () => {
  it('aynı tedarikçinin iki işletmedeki bakiyesi ayrı; A ödemesi B borcunu kapatmaz; bölümler dolu', async () => {
    const t = await freshTenant('carihesap');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const [A, B] = [t.businesses.A, t.businesses.B];
    const s = (await a.post('/api/cariler').send({ name: 'Ortak Toptancı (sentetik)', kind: 'SUPPLIER' })).body.id;
    const buy = (biz: string, amount: string, no: string, extra: object = {}) => a.post('/api/hareketler').send({ businessId: biz, type: 'COST_ACCRUED', date: D, amount, category: 'Kafe malzeme maliyeti', counterpartyId: s, documentNo: no, idempotencyKey: key(), ...extra });
    expect((await buy(A, '1000', 'F-1', { waybillNo: 'IR-1' })).status).toBe(201);
    expect((await buy(B, '400', 'F-1')).status).toBe(201);
    // A işletmesi 1.200 öder (200 fazla): A'da avans, B borcu aynen kalır
    expect((await a.post('/api/hareketler').send({ businessId: A, type: 'PAYABLE_PAYMENT', date: D, amount: '1200', accountId: acc(t, A, 'BANK'), counterpartyId: s, idempotencyKey: key() })).status).toBe(201);
    // Peşin ödenen alış cariye bağlanır, borç oluşturmaz
    expect((await a.post('/api/hareketler').send({ businessId: B, type: 'COST_PAID', date: D, amount: '150', category: 'Kafe malzeme maliyeti', accountId: acc(t, B, 'CASH'), counterpartyId: s, documentNo: 'P-7', idempotencyKey: key() })).status).toBe(201);
    const d = (await a.get(`/api/cariler/${s}`)).body;
    const byB = Object.fromEntries(d.byBusiness.map((r: { businessId: string }) => [r.businessId, r]));
    expect(byB[A].payable).toBe('-200.00');
    expect(byB[B].payable).toBe('400.00');
    // Yürüyen bakiye işletme bazında: B satırı A'nın bakiyesini taşımaz
    const bRow = d.statement.find((r: { businessId: string }) => r.businessId === B);
    expect(bRow.balance).toBe('400.00');
    expect(d.manualInvoices.map((m: { documentNo: string }) => m.documentNo).sort()).toEqual(['F-1', 'F-1', 'P-7']);
    expect(d.payments).toHaveLength(2);
    expect(d.waybills).toEqual([expect.objectContaining({ waybillNo: 'IR-1', source: 'MANUAL' })]);
    expect(Array.isArray(d.documents)).toBe(true);
    // İşletme filtresi yalnız o işletmeyi gösterir
    const onlyB = (await a.get(`/api/cariler/${s}?businessId=${B}`)).body;
    expect(onlyB.byBusiness).toHaveLength(1);
    expect(onlyB.manualInvoices.every((m: { businessId: string }) => m.businessId === B)).toBe(true);
    // Belge izni olmayan finans çalışanı belge listesini alamaz
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const fd = await f2.get(`/api/cariler/${s}`);
    if (fd.status === 200) expect(fd.body.documents).toBeNull();
  });
});
