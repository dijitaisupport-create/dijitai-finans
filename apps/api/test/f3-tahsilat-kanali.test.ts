/**
 * F3 (sistem zinciri) — yemek kartı ve online platform tahsilatı: kanal hesabı tanımı ve doğrulama, gün sonunda satış günü
 * gelir + alacak, banka ekstresindeki dönem ödemesinin eşleşmesi (komisyon bir kez), ödeme süresi aşılınca inceleme,
 * nakit tahmininde ödeme günü. Gerçek PostgreSQL + HTTP API, sentetik veri.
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

type T = Awaited<ReturnType<typeof freshTenant>>;
const PW = 'Tahsilat-Kanali-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const dayBefore = (d: string, n = 1) => new Date(Date.parse(`${d}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!;
const act = (t: T, code: string) => t.activities.find((a) => a.code === code)!.id;
const bal = async (t: T, id: string) => (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND "moneyAccountId" = ${id}::uuid`)[0].s;
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

describe('F3: tahsilat kanalları', () => {
  it('kanal hesabı: yalnız bekleyen tahsilat hesabında; oran sınırı kanala göre; liste kanal ve süreyi döner', async () => {
    const t = await freshTenant('f3-tanim');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = branchOf(t, 'KF-01');
    expect((await y.post('/api/hesaplar').send({ businessId: t.businesses.A, name: 'Kasa (sentetik)', kind: 'CASH', collectionChannel: 'MEAL_CARD' })).status).toBe(400);
    const meal = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, branchId: br.id, name: 'Yemek kartı A (sentetik)', kind: 'POS_PENDING', collectionChannel: 'MEAL_CARD', settlementDays: 15 })).id;
    expect((await y.put(`/api/hesaplar/${meal}/pos-komisyon`).send({ rate: '31' })).status).toBe(400);
    ok(await y.put(`/api/hesaplar/${meal}/pos-komisyon`).send({ rate: '8' }), 200);
    ok(await y.put(`/api/hesaplar/${meal}/pos-komisyon`).send({ settlementDays: 20 }), 200);
    const list = ok(await y.get('/api/hesaplar'), 200);
    expect(list.accounts.find((a: { id: string }) => a.id === meal)).toMatchObject({ collectionChannel: 'MEAL_CARD', settlementDays: 20, posCommissionRate: '8.000' });
    // Kart POS hesabı için 20 üstü hâlâ reddedilir (mevcut davranış)
    const card = t.accounts.find((a) => a.branchId === br.id && a.kind === 'POS_PENDING')!.id;
    expect((await y.put(`/api/hesaplar/${card}/pos-komisyon`).send({ rate: '21' })).status).toBeGreaterThanOrEqual(400);
  });

  it('banka: 30 günlük yemek kartı satışı tek ödemede eşleşir, komisyon 2.400 bir kez; aynı dosya ikinci kez hareket üretmez', async () => {
    const t = await freshTenant('f3-banka');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = branchOf(t, 'KF-01');
    const meal = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, branchId: br.id, name: 'Yemek kartı B (sentetik)', kind: 'POS_PENDING', collectionChannel: 'MEAL_CARD', settlementDays: 15 })).id;
    ok(await y.put(`/api/hesaplar/${meal}/pos-komisyon`).send({ rate: '8' }), 200);
    for (let i = 1; i <= 30; i++) ok(await y.post('/api/hareketler').send({ type: 'CARD_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, activityId: act(t, 'CAFE'), date: `2026-10-${String(i).padStart(2, '0')}`, amount: '1000', accountId: meal }));
    expect(Number(await bal(t, meal))).toBe(30000);
    const bank = t.accounts.find((a) => a.name === 'Merkez Kafe Banka (TL)')!.id;
    const csv = ['Tarih;Açıklama;Tutar;Dekont No', '14.11.2026;YEMEK KARTI ODEMESI;27.600,00;Y-1'].join('\n');
    const up = ok(await y.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'yk.csv'));
    const d = ok(await y.get(`/api/aktarim/${up.id}`), 200);
    const row = d.rows.find((r: { reference: string }) => r.reference === 'Y-1');
    expect(row).toMatchObject({ postAs: 'POS_SETTLEMENT', postAccountId: meal, postGross: '30000.00' });
    expect(row.postReason).toContain('yemek kartı satışı');
    expect(row.postReason).toContain('uyumlu');
    ok(await y.post(`/api/aktarim/${up.id}/onayla`).send({}));
    expect(Number(await bal(t, meal))).toBe(0);
    const comm = await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind = 'OPEX'`;
    expect(Number(comm[0].s)).toBe(2400);
    const up2 = ok(await y.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'yk.csv'));
    const d2 = ok(await y.get(`/api/aktarim/${up2.id}`), 200);
    expect(d2.rows.every((r: { status: string }) => r.status === 'DUPLICATE')).toBe(true);
  });

  it('inceleme ve tahmin: online platform alacağı ödeme süresini (7 gün) aşınca işaretlenir, aşmayan işaretlenmez; tahmin ödeme gününde', async () => {
    const t = await freshTenant('f3-gecikme');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = branchOf(t, 'KF-01');
    const onl = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, branchId: br.id, name: 'Online platform (sentetik)', kind: 'POS_PENDING', collectionChannel: 'ONLINE', settlementDays: 7 })).id;
    const sale = (date: string, amount: string) => y.post('/api/hareketler').send({ type: 'CARD_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, activityId: act(t, 'CAFE'), date, amount, accountId: onl });
    ok(await sale(dayBefore(today, 20), '1500'));
    ok(await sale(dayBefore(today, 3), '700'));
    const q = ok(await y.get('/api/mutabakat/kuyruk'), 200);
    const hits = q.checks.filter((c: { kind: string; title: string }) => c.kind === 'POS_UNSETTLED' && c.title.includes('Online platform (sentetik)'));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ amount: '1500.00' });
    expect(hits[0].title).toContain('online platform alacağı');
    const m = ok(await y.get('/api/pos/mutabakat').query({ from: dayBefore(today, 30), to: today }), 200);
    expect(m.accounts.find((a: { id: string }) => a.id === onl)).toMatchObject({ channel: 'ONLINE', lateDays: 10, missing: '1500.00', pending: '2200.00' });
    const f = ok(await y.get('/api/nakit-tahmini'), 200);
    const items = [...f.upcoming, ...f.overdueItems] as { date: string; amount: string; source: string }[];
    const ch = items.filter((i) => i.source === 'CHANNEL');
    expect(ch.map((i) => [i.date, i.amount]).sort()).toEqual([[new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10), '1500.00'], [new Date(Date.parse(`${dayBefore(today, 3)}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10), '700.00']].sort());
  });

  it('gün sonu: yemek kartı ve online satış tanımlı kanal hesabına gelir olarak yazılır; havale incelemeye düşer', async () => {
    const t = await freshTenant('f3-gunsonu');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = branchOf(t, 'KF-01');
    const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
    const pos = t.accounts.find((a) => a.branchId === br.id && a.kind === 'POS_PENDING')!;
    ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
    const meal = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, branchId: br.id, name: 'Yemek kartı C (sentetik)', kind: 'POS_PENDING', collectionChannel: 'MEAL_CARD', settlementDays: 15 })).id;
    const onl = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, name: 'Online platform işletme (sentetik)', kind: 'POS_PENDING', collectionChannel: 'ONLINE' })).id;
    const term = ok(await y.post(`/api/sube-ayarlari/${br.id}/pos-cihazlari`).send({ name: 'Kasa POS', bankName: 'A Bankası', terminalNo: 'TRM0012340', posAccountId: pos.id, commissionRate: '2,5', settlementDays: 1, activeFrom: dayBefore(today, 30) })).id;
    const email = `kasiyer-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Kasiyer (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
    const z = request.agent(app.getHttpServer());
    ok(await z.post('/api/auth/giris').send({ email, password: PW }), 200);
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    const sent = ok(await z.post('/api/sube/gun-sonu').send({
      idempotencyKey: key(), cashSales: '1000', counted: '1000',
      pos: [{ terminalId: term, amount: '2000' }],
      other: [{ channel: 'MEAL_CARD', amount: '600' }, { channel: 'ONLINE', amount: '400' }, { channel: 'TRANSFER', amount: '250' }],
      missingDocs: [{ key: 'Z', reason: 'Sentetik test' }, { key: `POS:${term}`, reason: 'Sentetik test' }, { key: 'MEAL', reason: 'Sentetik test' }],
    }));
    const dec = ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), 200);
    expect(dec.journals.channels.map((c: { channel: string; accountId: string }) => [c.channel, c.accountId]).sort()).toEqual([['MEAL_CARD', meal], ['ONLINE', onl]].sort());
    expect([await bal(t, meal), await bal(t, onl)].map(Number)).toEqual([600, 400]);
    const items = await t.db.reviewItem.findMany({ where: { tenantId: t.tenantId, kind: 'DAY_END_OTHER_CHANNELS' } });
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('Havale');
    expect(items[0].title).not.toContain('Yemek');
    expect(items[0].amount?.toFixed(2)).toBe('250.00');
    const rev = await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(-SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind = 'REVENUE'`;
    expect(Number(rev[0].s)).toBe(1000 + 2000 + 600 + 400);
  });
});
