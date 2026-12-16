/**
 * Ortaklar ve sermaye — gerçek PostgreSQL + HTTP API, sentetik veri.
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
const NOV = 'compare=custom&from=2026-11-01&to=2026-11-30';

describe('Ortaklar ve sermaye', () => {
  it('sermaye, ortak cari, kâr dağıtımı: faaliyet sonucu değişmez, nakit doğru değişir, bakiyeler ayrışır', async () => {
    const t = await freshTenant('ortak');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.A;
    const bank = t.accounts.find((a) => a.businessId === biz && a.kind === 'BANK')!.id;
    const otherBank = t.accounts.find((a) => a.businessId === t.businesses.B && a.kind === 'BANK')!.id;
    expect((await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: biz, date: '2026-11-05', amount: '4000', accountId: bank })).status).toBe(201);
    const before = (await y.get(`/api/panel?${NOV}&businessId=${biz}`)).body.kpis;

    const p = await y.post('/api/ortaklar').send({ businessId: biz, name: 'Sentetik Ortak Bir', sharePct: '60' });
    expect(p.status).toBe(201);
    expect((await y.post('/api/ortaklar').send({ businessId: biz, name: 'Sentetik Ortak İki', sharePct: '50' })).status).toBe(422);
    expect((await y.post('/api/ortaklar').send({ businessId: biz, name: 'sentetik ortak bir' })).status).toBe(409);
    const id = p.body.id;

    const mv = (type: string, amount: string, accountId?: string, k = key()) => y.post(`/api/ortaklar/${id}/hareket`).send({ type, amount, accountId, date: '2026-11-10', idempotencyKey: k });
    expect((await mv('PARTNER_CAPITAL', '100000', bank)).status).toBe(201);
    const k = key();
    expect((await mv('PARTNER_DEPOSIT', '20000', bank, k)).status).toBe(201);
    expect((await mv('PARTNER_DEPOSIT', '20000', bank, k)).body.created).toBe(false); // tekrar deneme mükerrer üretmez
    expect((await mv('PARTNER_WITHDRAWAL', '35000', bank)).status).toBe(201);
    expect((await mv('PROFIT_DISTRIBUTION', '10000')).status).toBe(201);
    expect((await mv('PROFIT_DISTRIBUTION', '10000', bank)).status).toBe(422);
    expect((await mv('PARTNER_WITHDRAWAL', '1', otherBank)).status).toBe(422); // başka işletmenin hesabı
    expect((await mv('SALARY', '1', bank)).status).toBe(400); // doğrulanmamış tür

    const after = (await y.get(`/api/panel?${NOV}&businessId=${biz}`)).body.kpis;
    expect(after.managementResult.current).toBe(before.managementResult.current);
    expect(after.netRevenue.current).toBe(before.netRevenue.current);
    const d = (a: { current: string }, b: { current: string }) => (Number(b.current) - Number(a.current)).toFixed(2);
    expect(d(before.availableCash, after.availableCash)).toBe('85000.00'); // 100.000 + 20.000 − 35.000

    const l = (await y.get(`/api/ortaklar?businessId=${biz}`)).body;
    const o = l.items[0];
    // Cari: +20.000 yatırdı (işletme borçlu), −35.000 çekti, kâr payı 10.000 alacaklandı → 20.000 − 35.000 + 10.000 = −5.000 → ortak işletmeye 5.000 borçlu
    expect(o).toMatchObject({ capital: '100000.00', deposits: '20000.00', withdrawals: '35000.00', distributions: '10000.00', current: '5000.00', receivable: '5000.00', payable: '0.00' });
    expect(l.totals).toMatchObject({ capital: '100000.00', receivableFromPartners: '5000.00', payableToPartners: '0.00' });

    // Ters kayıt bakiyeyi geri alır ve ortak hareketine bağlı kalır
    const det = (await y.get(`/api/ortaklar/${id}`)).body;
    const w = det.moves.find((m: { type: string }) => m.type === 'PARTNER_WITHDRAWAL');
    expect((await y.post(`/api/hareketler/${w.journalId}/ters-kayit`).send({ reason: 'Yanlış tutar girildi' })).status).toBe(201);
    expect((await y.get(`/api/ortaklar/${id}`)).body).toMatchObject({ current: '-30000.00', payable: '30000.00', withdrawals: '0.00' });
  });

  it('izin: finans çalışanı izinsiz göremez, kayıt ayrıntısı kapalı; patron ve başka müşteri erişemez', async () => {
    const t = await freshTenant('ortak-izin');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const biz = t.businesses.A;
    const bank = t.accounts.find((a) => a.businessId === biz && a.kind === 'BANK')!.id;
    const id = (await y.post('/api/ortaklar').send({ businessId: biz, name: 'Gizli Ortak Sentetik' })).body.id;
    const j = (await y.post(`/api/ortaklar/${id}/hareket`).send({ type: 'PARTNER_WITHDRAWAL', amount: '777', accountId: bank, date: '2026-11-12', idempotencyKey: key() })).body.id;

    expect((await f1.get('/api/ortaklar')).status).toBe(403);
    expect((await f1.get(`/api/ortaklar/${id}`)).status).toBe(403);
    expect((await f1.get(`/api/hareketler/${j}`)).status).toBe(403);
    const list = await f1.get('/api/hareketler?from=2026-11-12&to=2026-11-12');
    expect(JSON.stringify(list.body)).not.toContain('Gizli Ortak');
    expect((await f1.post(`/api/hareketler/${j}/ters-kayit`).send({ reason: 'yetkisiz deneme' })).status).toBe(403);
    expect((await owner.get('/api/ortaklar')).status).toBe(403);
    const ozet = await owner.get('/api/ozet');
    expect(JSON.stringify(ozet.body)).not.toContain('Gizli Ortak');

    const t2 = await freshTenant('ortak-diger');
    const y2 = await login(app, `yonetici@${t2.slug}.test`);
    expect((await y2.get(`/api/ortaklar/${id}`)).status).toBe(404);
    expect((await y2.get('/api/ortaklar')).body.items).toHaveLength(0);
  });
});
