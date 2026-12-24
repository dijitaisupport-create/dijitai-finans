/**
 * A7b — Holy Cup Master gün cirosu: makine anahtarı, tekrar koruması, revizyon, eşleme, merkez onayı ve kapsam.
 * Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;

const day = (over: Record<string, unknown> = {}) => ({
  eventId: randomUUID(),
  externalRef: 'HALIC:2026-11-20',
  revision: 1,
  occurredAt: '2026-11-21T08:00:00.000Z',
  sube: { kod: 'HALIC', ad: 'Haliç' },
  isGunu: '2026-11-20',
  aktarimNo: 'POS-2026-0001',
  brut: '1100.00',
  net: '1000.00',
  kdv: '100.00',
  kdvKirilimi: [{ oranBps: 1000, brut: '1100.00', net: '1000.00', kdv: '100.00' }],
  odemeler: [
    { kod: 'cash', ad: 'Nakit', tur: 'cash', tutar: '300.00' },
    { kod: 'card', ad: 'Kart', tur: 'card', tutar: '700.00' },
    { kod: 'multinet', ad: 'Multinet', tur: 'meal_card', tutar: '100.00' },
  ],
  satis: { adet: 12, brut: '1250.00' },
  iptal: { adet: 1, brut: '50.00' },
  iade: { adet: 1, brut: '100.00' },
  satisDisi: { adet: 2, menuDegeri: '180.00' },
  sayim: { vardiya: 2, fark: '-15.00', tipler: [{ kod: 'cash', fark: '-15.00' }] },
  kasaKapandi: true,
  ...over,
});

describe('Holy Cup Master gün cirosu (A7b)', () => {
  it('anahtarla alır, tekrar ve eski revizyonu yok sayar, eşlenince merkez onayıyla hesaplara yazar', async () => {
    const t = await freshTenant('hcm');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const send = (key: string | null, body: object) => {
      const r = request(app.getHttpServer()).post('/api/entegrasyon/holy-cup-master/gun-cirosu');
      return (key ? r.set('X-Finans-Key', key) : r).send(body);
    };

    // Anahtar yok / yanlış → 401; anahtar bir kez gösterilir, yalnız özeti saklanır
    expect((await send(null, day())).status).toBe(401);
    expect((await send('hcm_yanlis-anahtar-yanlis-anahtar', day())).status).toBe(401);
    const k = await admin.post('/api/holy-cup-master/anahtar').send({});
    expect(k.status).toBe(201);
    const key = k.body.key as string;
    expect(key).toMatch(/^hcm_/);
    const stored = await t.db.externalSourceKey.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    expect(stored.keyHash).not.toContain(key.slice(4, 20));
    expect((await admin.get('/api/holy-cup-master/ayarlar')).body.key.prefix).toBe(key.slice(0, 10));

    // Doğrulama: ödeme toplamı ciroya eşit olmalı
    const bad = await send(key, day({ odemeler: [{ kod: 'cash', ad: 'Nakit', tur: 'cash', tutar: '1000.00' }] }));
    expect(bad.status).toBe(400);

    const first = day();
    const r1 = await send(key, first);
    expect(r1.status).toBe(201);
    expect(r1.body).toMatchObject({ created: true, status: 'PENDING' });
    // Aynı olay tekrar → değişiklik yok
    expect((await send(key, first)).body).toMatchObject({ id: r1.body.id, created: false });
    // Revizyon 2 (onay bekliyor) → kayıt güncellenir
    const rev2 = day({ revision: 2, brut: '1210.00', net: '1100.00', kdv: '110.00', kdvKirilimi: [{ oranBps: 1000, brut: '1210.00', net: '1100.00', kdv: '110.00' }], odemeler: [{ kod: 'cash', ad: 'Nakit', tur: 'cash', tutar: '410.00' }, { kod: 'card', ad: 'Kart', tur: 'card', tutar: '700.00' }, { kod: 'multinet', ad: 'Multinet', tur: 'meal_card', tutar: '100.00' }] });
    expect((await send(key, rev2)).body).toMatchObject({ id: r1.body.id, revised: true });
    // Eski revizyon → yok sayılır
    expect((await send(key, day({ revision: 1 }))).body).toMatchObject({ ignored: true });

    // Eşlenmemiş şube: listede görünür ama yazılamaz
    let list = (await admin.get('/api/holy-cup-master/gun-cirolari?bekleyen=1')).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ mapped: false, gross: '1210.00', net: '1100.00', revision: 2 });
    const id = list.items[0].id as string;
    expect((await admin.post(`/api/holy-cup-master/gun-cirolari/${id}/karar`).send({ action: 'post' })).body.code).toBe('BRANCH_NOT_MAPPED');

    // Şube eşlenir; ödeme tipleri eksikse yazılmaz
    const br = branchId(t, 'KF-01');
    expect((await admin.put('/api/holy-cup-master/sube-eslemesi').send({ externalCode: 'HALIC', branchId: br })).status).toBe(200);
    const notMapped = await admin.post(`/api/holy-cup-master/gun-cirolari/${id}/karar`).send({ action: 'post' });
    expect(notMapped.body.code).toBe('PAYMENT_NOT_MAPPED');
    expect(notMapped.body.details.codes).toEqual(['cash', 'card', 'multinet']);

    // Başka işletmenin hesabı şube eşlemesinde reddedilir
    expect((await admin.put('/api/holy-cup-master/odeme-eslemesi').send({ externalCode: 'cash', branchId: br, mode: 'ACCOUNT', moneyAccountId: accountId(t, 'OP-01 Kasa') })).body.code).toBe('ACCOUNT_INVALID');
    for (const [code, mode, acc] of [['cash', 'ACCOUNT', accountId(t, 'KF-01 Kasa')], ['card', 'ACCOUNT', accountId(t, 'KF-01 Bekleyen POS')], ['multinet', 'REVIEW', null]] as const) {
      expect((await admin.put('/api/holy-cup-master/odeme-eslemesi').send({ externalCode: code, branchId: code === 'multinet' ? null : br, mode, moneyAccountId: acc })).status).toBe(200);
    }

    // Finans çalışanı 2 (kafe işletmesi kapsamı dışında) göremez ve karar veremez
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.get('/api/holy-cup-master/gun-cirolari?bekleyen=1')).body.items).toHaveLength(0);
    expect((await f2.post(`/api/holy-cup-master/gun-cirolari/${id}/karar`).send({ action: 'post' })).status).toBe(403);
    // Patron hiçbir uca erişemez
    const owner = await login(app, `patron@${t.slug}.test`);
    expect((await owner.get('/api/holy-cup-master/gun-cirolari')).status).toBe(403);

    // Onay: nakit kasaya, kart bekleyen POS'a; Multinet incelemeye
    const f1 = await login(app, `finans1@${t.slug}.test`);
    list = (await f1.get('/api/holy-cup-master/gun-cirolari?bekleyen=1')).body;
    expect(list.items[0]).toMatchObject({ mapped: true, branchId: br });
    expect(list.items[0].payments.map((p: { mapping: string }) => p.mapping)).toEqual(['ACCOUNT', 'ACCOUNT', 'REVIEW']);
    const [a, b] = await Promise.all([
      f1.post(`/api/holy-cup-master/gun-cirolari/${id}/karar`).send({ action: 'post' }),
      f1.post(`/api/holy-cup-master/gun-cirolari/${id}/karar`).send({ action: 'post' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const ok = a.status === 200 ? a : b;
    expect(ok.body.journals.map((j: { code: string }) => j.code)).toEqual(['cash', 'card']);
    const lines = await t.db.journalLine.findMany({ where: { tenantId: t.tenantId, branchId: br, kind: 'REVENUE', date: new Date('2026-11-20T00:00:00Z') } });
    const revenue = lines.reduce((s, l) => s - Number(l.amount), 0);
    expect(revenue).toBe(1110);
    const review = await t.db.reviewItem.findMany({ where: { tenantId: t.tenantId, refId: id } });
    expect(review.map((x) => [x.kind, x.amount?.toFixed(2)])).toEqual([['EXTERNAL_DAY_OTHER_PAYMENTS', '100.00']]);

    // Karar verilmiş güne düzeltme: defter değişmez, incelemeye düşer
    const rev3 = day({ revision: 3 });
    expect((await send(key, rev3)).body).toMatchObject({ correctionPending: true, status: 'POSTED' });
    const after = await t.db.journalLine.findMany({ where: { tenantId: t.tenantId, branchId: br, kind: 'REVENUE', date: new Date('2026-11-20T00:00:00Z') } });
    expect(after.length).toBe(lines.length);
    expect((await t.db.reviewItem.findMany({ where: { tenantId: t.tenantId, refId: id, kind: 'EXTERNAL_DAY_CORRECTION' } })).length).toBe(1);
    list = (await f1.get('/api/holy-cup-master/gun-cirolari?bekleyen=1')).body;
    expect(list.items[0].correctionPending).toMatchObject({ revision: 3, gross: '1100.00' });
    expect((await f1.post(`/api/holy-cup-master/gun-cirolari/${id}/duzeltme-goruldu`).send({ note: 'Fark elle düzeltildi' })).status).toBe(200);

    // Aynı gün başka kaynaktan satış varsa ikinci yazma yok: ikinci şube gününde önce merkez girişi
    const d2 = day({ externalRef: 'HALIC:2026-11-21', isGunu: '2026-11-21' });
    const r2 = await send(key, d2);
    await admin.post('/api/hareketler').send({ idempotencyKey: randomUUID(), type: 'CASH_SALE', businessId: t.businesses.A, branchId: br, date: '2026-11-21', amount: '1100', accountId: accountId(t, 'KF-01 Kasa') });
    expect((await f1.post(`/api/holy-cup-master/gun-cirolari/${r2.body.id}/karar`).send({ action: 'post' })).body.code).toBe('SALES_EXIST');
    const v = await f1.post(`/api/holy-cup-master/gun-cirolari/${r2.body.id}/karar`).send({ action: 'verify' });
    expect(v.body.verify).toMatchObject({ status: 'MATCH' });

    // Anahtar iptal edilince eski anahtar çalışmaz; başka müşteri bu kayıtları göremez
    expect((await admin.post('/api/holy-cup-master/anahtar/iptal').send({})).body.revoked).toBe(1);
    expect((await send(key, day({ externalRef: 'HALIC:2026-11-22', isGunu: '2026-11-22' }))).status).toBe(401);
    const other = await secondTenant();
    const oa = await login(app, `yonetici@${other.slug}.test`);
    expect((await oa.get('/api/holy-cup-master/gun-cirolari')).body.items).toHaveLength(0);
    expect((await oa.post(`/api/holy-cup-master/gun-cirolari/${id}/karar`).send({ action: 'skip', note: 'x x x' })).status).toBe(404);
  });
});
