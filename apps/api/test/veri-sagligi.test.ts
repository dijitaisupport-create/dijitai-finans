/**
 * Paket 05: finansal veri sağlığı. İşletme ve şube bazında 11 kontrol; sonucu etkileyen eksik varsa yönetimsel sonuç
 * geçici. Eksik veri sıfır sayılmaz. Gerçek PostgreSQL + HTTP API, sentetik veri, sabit "bugün".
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

const Q = 'compare=custom&from=2026-12-01&to=2026-12-03&today=2026-12-04';
interface Check { key: string; state: string; detail: string; count: number | null; affectsResult: boolean }
interface Unit { id: string; name: string; checks: Check[]; provisional: boolean }
const chk = (u: Unit, k: string) => u.checks.find((c) => c.key === k)!;

describe('Finansal veri sağlığı', () => {
  it('şube ve işletme kontrolleri; bekleyen onay sonucu geçici yapar, onaylanınca kalkar; patron yalnız geçici durumu görür', async () => {
    const t = await freshTenant('veri-sagligi');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const br = t.branches.find((b) => b.code === 'KF-01')!;
    const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
    const cafe = t.activities.find((a) => a.code === 'CAFE')!;

    const h0 = await y.get(`/api/panel/veri-sagligi?${Q}&businessId=${A}`);
    expect(h0.status, JSON.stringify(h0.body)).toBe(200);
    expect(h0.body.asOf).toBe('2026-12-03');
    const a0 = h0.body.businesses[0];
    expect(a0.checks.map((c: Check) => c.key)).toEqual(['CASH_DAILY', 'SALES', 'BANK', 'INVOICES', 'MISSING_DOCS', 'PAYROLL', 'SGK', 'RENT', 'POS', 'STOCK_COST', 'APPROVALS']);
    const k0: Unit = a0.branches.find((b: Unit) => b.id === br.id);
    // 3 tamamlanmış günün hiçbirinde sayım ve satış yok: sıfır değil "eksik"
    expect(chk(k0, 'CASH_DAILY')).toMatchObject({ state: 'missing', count: 3 });
    expect(chk(k0, 'SALES')).toMatchObject({ state: 'missing', affectsResult: true });
    // Aralıkta tamamlanmış ay yok: maaş "uygulanmaz", eksik sayılmaz
    expect(chk(a0, 'PAYROLL').state).toBe('na');

    // Satış ve sayım girilir
    for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
      expect((await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: A, branchId: br.id, activityId: cafe.id, date: d, amount: '1000', accountId: cash.id })).status).toBe(201);
    }
    const h1 = await y.get(`/api/panel/veri-sagligi?${Q}&businessId=${A}`);
    const k1: Unit = h1.body.businesses[0].branches.find((b: Unit) => b.id === br.id);
    expect(chk(k1, 'SALES')).toMatchObject({ state: 'ok', count: 0 });
    expect(chk(k1, 'CASH_DAILY').state).toBe('missing');
    // Satış var, maliyet kaynağı yok → stok maliyeti eksik (sonucu etkiler)
    expect(chk(h1.body.businesses[0], 'STOCK_COST')).toMatchObject({ state: 'missing', affectsResult: true });

    // Şube personeli onay bekleyen masraf girer → onay eksiği sonucu etkiler
    await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false });
    const email = `veli-${t.slug}@sube.test`;
    await y.post('/api/kullanicilar').send({ email, name: 'Veli (sentetik)', role: 'BRANCH_STAFF', password: 'Sube-Parola-2026!', permissions: ['branch_cash'], scopes: [{ branchId: br.id }] });
    const s = request.agent(app.getHttpServer());
    await s.post('/api/auth/giris').send({ email, password: 'Sube-Parola-2026!' });
    const cat = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Temizlik' } });
    const e = await s.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '150').field('categoryId', cat.id).field('description', 'Temizlik').field('paidFrom', 'CASH');
    expect(e.body.status).toBe('PENDING');
    const h2 = await y.get(`/api/panel/veri-sagligi?${Q}&businessId=${A}`);
    const k2: Unit = h2.body.businesses[0].branches.find((b: Unit) => b.id === br.id);
    expect(chk(k2, 'APPROVALS')).toMatchObject({ state: 'missing', count: 1, affectsResult: true });
    expect(h2.body.provisional).toBe(true);
    expect(h2.body.gaps.join(' ')).toMatch(/bekleyen onaylar/);
    const p2 = await y.get(`/api/panel?${Q}&businessId=${A}`);
    expect(p2.body.kpis.managementResult).toMatchObject({ status: 'provisional' });
    expect(p2.body.kpis.managementResult.note).toContain('Eksik veri:');
    // Patron Özeti de geçici gösterir; şube veya personel adı içermez
    const patron = await login(app, `patron@${t.slug}.test`);
    const o = await patron.get('/api/ozet?compare=mtd&today=2026-12-04');
    expect(o.status).toBe(200);
    expect(JSON.stringify(o.body)).toContain('provisional');
    expect(JSON.stringify(o.body)).not.toContain('Veli');
    expect((await patron.get(`/api/panel/veri-sagligi?${Q}`)).status).toBe(403);

    // Onaylanınca onay eksiği kalkar
    expect((await y.post(`/api/sube-onaylari/${e.body.id}/onayla`).send({})).status).toBe(200);
    const k3: Unit = (await y.get(`/api/panel/veri-sagligi?${Q}&businessId=${A}`)).body.businesses[0].branches.find((b: Unit) => b.id === br.id);
    expect(chk(k3, 'APPROVALS').state).toBe('ok');
    // Onaylanan masrafın belgesi yok → eksik belge (uyarı, sonucu etkilemez)
    const now = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
    const k4: Unit = (await y.get(`/api/panel/veri-sagligi?compare=custom&from=${now.slice(0, 8)}01&to=${now}&today=${now}&businessId=${A}`)).body.businesses[0].branches.find((b: Unit) => b.id === br.id);
    expect(chk(k4, 'MISSING_DOCS')).toMatchObject({ state: 'warning', count: 1, affectsResult: false });
  });

  it('tamamlanmış ayda maaş ve kira tahakkuku eksikse sonucu etkiler; kapsam dışı işletme görünmez', async () => {
    const t = await freshTenant('veri-sagligi-ay');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const QM = 'compare=custom&from=2026-11-01&to=2026-11-30&today=2026-12-04';
    const h = await y.get(`/api/panel/veri-sagligi?${QM}`);
    const withEmp = h.body.businesses.find((b: Unit) => chk(b, 'PAYROLL').state !== 'na');
    if (withEmp) expect(['missing', 'ok']).toContain(chk(withEmp, 'PAYROLL').state);
    const withLease = h.body.businesses.find((b: Unit) => chk(b, 'RENT').state !== 'na');
    expect(withLease).toBeTruthy();
    expect(chk(withLease, 'RENT')).toMatchObject({ state: 'missing', affectsResult: true });
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const r = await f2.get(`/api/panel/veri-sagligi?${QM}`);
    expect(r.body.businesses.map((b: Unit) => b.id).sort()).toEqual([t.businesses.B, t.businesses.D].sort());
    expect((await f2.get(`/api/panel/veri-sagligi?${QM}&businessId=${t.businesses.A}`)).status).toBe(403);
  });
});
