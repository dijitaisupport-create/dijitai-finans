/**
 * F9 (sistem zinciri) — aylık müşavir mutabakatı iskeleti: sistem değeri defterden (faturalı taban), resmî değer elle,
 * fark ve açıklama durumu; faturasız kayıt tabana girmez; stok değeri kaynağı yok; yetki ve CSV.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp } from './helpers';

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
type Line = { metric: string; system: string | null; official: string | null; difference: string | null; status: string; offBook: string | null; note: string | null };

describe('F9: müşavir mutabakatı', () => {
  it('sistem değeri aylık raporla aynı; resmî değer, fark ve açıklama; faturasız ayrı; yetki ve CSV', async () => {
    const t = await freshTenant('f9-musavir');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const now = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
    const [yy, mm] = now.split('-').map(Number);
    const m = mm === 1 ? `${yy - 1}-12` : `${yy}-${String(mm - 1).padStart(2, '0')}`;
    const br = t.branches.find((b) => b.code === 'KF-01')!;
    const act = t.activities.find((a) => a.code === 'CAFE')!.id;
    const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!.id;
    const e = (type: string, amount: string, extra: Record<string, unknown> = {}) => y.post('/api/hareketler').send({ type, idempotencyKey: key(), businessId: A, branchId: br.id, activityId: act, date: `${m}-10`, amount, accountId: cash, ...extra });
    ok(await e('CASH_SALE', '10000'), 201);
    ok(await e('COST_PAID', '3000', { category: 'Kafe malzeme maliyeti' }), 201);
    ok(await e('EXPENSE_PAID', '2000', { category: 'Temizlik' }), 201);
    const monthly = (ok(await y.get('/api/panel/aylik').query({ businessId: A, end: m, months: 2 })).months as { month: string; netRevenue: string; cogs: string; opex: string }[]).find((x) => x.month === m)!;
    const get = async () => ok(await y.get('/api/musavir-mutabakati').query({ businessId: A, month: m })) as { lines: Line[]; complete: boolean; counts: Record<string, number> };
    let r = await get();
    expect(r.lines.map((l) => l.metric)).toEqual(['NET_REVENUE', 'COGS', 'OPEX', 'CASH_BANK', 'RECEIVABLES', 'PAYABLES', 'STOCK_VALUE']);
    expect(r.lines.find((l) => l.metric === 'STOCK_VALUE')).toMatchObject({ system: null, status: 'NO_SOURCE' });
    expect(r.lines.find((l) => l.metric === 'NET_REVENUE')!.status).toBe('MISSING_OFFICIAL');
    const sys = (k: string) => r.lines.find((l) => l.metric === k)!.system!;
    expect(sys('NET_REVENUE')).toBe(monthly.netRevenue);
    expect(sys('COGS')).toBe(monthly.cogs);
    expect(sys('OPEX')).toBe(monthly.opex);
    expect([sys('NET_REVENUE'), sys('COGS'), sys('OPEX')]).toEqual(['10000.00', '3000.00', '2000.00']);
    // resmî değerler: biri tutar, biri 100 TL farklı
    const cogsOff = (Number(sys('COGS')) + 100).toFixed(2);
    r = ok(await y.put('/api/musavir-mutabakati').send({ businessId: A, month: m, lines: [{ metric: 'NET_REVENUE', officialValue: sys('NET_REVENUE') }, { metric: 'COGS', officialValue: cogsOff }] }));
    expect(r.lines.find((l) => l.metric === 'NET_REVENUE')).toMatchObject({ status: 'MATCH', difference: '0.00' });
    expect(r.lines.find((l) => l.metric === 'COGS')).toMatchObject({ status: 'UNEXPLAINED', difference: '-100.00' });
    expect(r.complete).toBe(false);
    r = ok(await y.put('/api/musavir-mutabakati').send({ businessId: A, month: m, lines: [{ metric: 'COGS', officialValue: cogsOff, note: 'Luca’da yıl sonu stok düzeltmesi (sentetik)' }] }));
    expect(r.lines.find((l) => l.metric === 'COGS')).toMatchObject({ status: 'EXPLAINED', note: 'Luca’da yıl sonu stok düzeltmesi (sentetik)' });
    // faturasız satış resmî tabana girmez, ayrı görünür
    const bank = t.accounts.find((a) => a.businessId === A && a.kind === 'BANK')!.id;
    ok(await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: A, allocation: 'CENTER', date: `${m}-15`, amount: '777', accountId: bank, invoiceless: true }), 201);
    r = await get();
    expect(sys('NET_REVENUE')).toBe(monthly.netRevenue);
    expect(r.lines.find((l) => l.metric === 'NET_REVENUE')).toMatchObject({ status: 'MATCH', offBook: '777.00' });
    // doğrulama ve yetki
    expect((await y.put('/api/musavir-mutabakati').send({ businessId: A, month: m, lines: [{ metric: 'NET_REVENUE', officialValue: 'abc' }] })).status).toBe(400);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.get('/api/musavir-mutabakati').query({ businessId: A, month: m })).status).toBe(403);
    expect((await f2.put('/api/musavir-mutabakati').send({ businessId: t.businesses.B, month: m, lines: [{ metric: 'OPEX', officialValue: '1' }] })).status).toBe(403);
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await o.get('/api/musavir-mutabakati').query({ businessId: A, month: m })).status).toBe(403);
    // CSV
    const c = await y.get('/api/musavir-mutabakati/csv').query({ businessId: A, month: m });
    expect(c.status).toBe(200);
    expect(c.headers['content-type']).toContain('text/csv');
    expect(c.text).toContain('Ölçü;Sistem (faturalı);Resmî kayıt (Luca);Fark;Durum;Açıklama');
    expect(c.text).toContain('Fark açıklandı');
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'accountant_recon.save' } })).toBe(2);
  });
});
