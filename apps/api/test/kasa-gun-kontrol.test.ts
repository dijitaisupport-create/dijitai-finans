/**
 * Paket 05 yayın öncesi finansal kontroller (sentetik veri, izole test veritabanı):
 * - Merkez onayı ertesi gün verilse de satış ve sayım doğru iş gününe yazılır.
 * - Ertesi günün satışı önceki günün beklenen kasasını etkilemez.
 * - Nakit teslimi olmayan ve kısmi teslim yapılan gün sonları.
 * - Kasa sayım farkı inceleme ve yetkili onayı olmadan kesin gelir/gider oluşturmaz.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const PW = 'Kasa-Kontrol-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!;
const cashOf = (t: T, code: string) => t.accounts.find((a) => a.branchId === branchOf(t, code).id && a.kind === 'CASH' && !a.informal)!;
const bal = async (t: T, id: string, upTo?: string) =>
  (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND "moneyAccountId" = ${id}::uuid AND (${upTo ?? null}::date IS NULL OR date <= ${upTo ?? null}::date)`)[0].s;
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

async function branchSetup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = branchOf(t, 'KF-01');
  const cash = cashOf(t, 'KF-01');
  ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
  const email = `kasiyer-${t.slug}@sube.test`;
  ok(await y.post('/api/kullanicilar').send({ email, name: 'Kasiyer (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
  const z = request.agent(app.getHttpServer());
  ok(await z.post('/api/auth/giris').send({ email, password: PW }), 200);
  return { t, y, z, br, cash };
}

describe('Gün sonu: iş günü, ertesi gün satışı ve nakit teslimi', () => {
  it('merkez onayı ertesi gün verilir: satış ve sayım önceki iş gününe yazılır; ertesi günün satışı önceki günü etkilemez; teslimsiz gün sonu', async () => {
    const { t, y, z, br, cash } = await branchSetup('kasa-ertesi');
    const opened = ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    // Vardiya dün açılmış gibi: iş günü dün (gece yarısını geçen vardiya / ertesi gün onayı)
    await t.db.shift.update({ where: { id: opened.id }, data: { businessDate: new Date(`${yesterday}T00:00:00Z`) } });
    // Z 900, kart 300 → nakit satış 600; merkeze nakit teslimi YOK; sayım 600
    const close = ok(await z.post('/api/sube/vardiya-kapat').send({ counted: '600', zReportTotal: '900', cardTotal: '300' }), 200);
    expect(close).toMatchObject({ salesPending: true, countDeferred: true });
    const pc = await t.db.physicalCount.findFirstOrThrow({ where: { tenantId: t.tenantId, shiftId: opened.id, kind: 'CLOSE' } });
    expect(pc.counted.toFixed(2)).toBe('600.00');
    expect(pc.businessDate.toISOString().slice(0, 10)).toBe(yesterday);

    // Ertesi gün (bugün) merkez aynı kasaya 1.000 nakit satış girer; önceki günün kararı henüz verilmedi
    ok(await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, activityId: t.activities.find((a) => a.code === 'CAFE')!.id, date: today, amount: '1000', accountId: cash.id }));
    const day = (await y.get('/api/sube-gun-sonlari')).body.items.find((x: { id: string }) => x.id === opened.id);
    expect(day).toMatchObject({ date: yesterday, cashSales: '600.00', preview: { expectedAfter: '600.00', difference: '0.00' } });

    // Karar bugün verilir; kayıtlar dünün tarihini taşır; sayım farkı yok (ertesi günün 1.000'i dahil edilmez)
    const dec = ok(await y.post(`/api/sube-gun-sonlari/${opened.id}/karar`).send({ action: 'post' }), 200);
    expect(dec).toMatchObject({ status: 'POSTED', cashSale: '600.00', cardSale: '300.00', count: { difference: '0.00' } });
    const sales = await t.db.journal.findMany({ where: { tenantId: t.tenantId, idempotencyKey: { startsWith: `entry:shift-sales:${opened.id}` } } });
    expect(sales).toHaveLength(2);
    expect(sales.every((j) => j.date.toISOString().slice(0, 10) === yesterday)).toBe(true);
    const cc = await t.db.cashCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: cash.id } });
    expect(cc.date.toISOString().slice(0, 10)).toBe(yesterday);
    expect(cc).toMatchObject({ diffStatus: 'NONE', physicalCountId: pc.id });
    expect(cc.expected.toFixed(2)).toBe('600.00');
    expect(Number(await bal(t, cash.id, yesterday))).toBe(600);
    expect(Number(await bal(t, cash.id))).toBe(1600);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(0);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'CASH_COUNT_DIFF' } })).toBe(0);
  });

  it('kısmi nakit teslimi: teslim alınan kadar transfer, eksik incelemeye düşer, sayım farkı onaysız deftere yazılmaz', async () => {
    const { t, y, z, cash } = await branchSetup('kasa-kismi');
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    // Z 1.000 (tamamı nakit); 500 merkeze gönderilir, kasada 500 kalır
    const rm = ok(await z.post('/api/sube/merkeze-nakit').send({ idempotencyKey: key(), amount: '500', carrier: 'Kurye' }));
    const close = ok(await z.post('/api/sube/vardiya-kapat').send({ counted: '500', zReportTotal: '1000' }), 200);
    expect(close).toMatchObject({ salesPending: true, countDeferred: true });
    const dec = ok(await y.post(`/api/sube-gun-sonlari/${close.id}/karar`).send({ action: 'post' }), 200);
    expect(dec).toMatchObject({ status: 'POSTED', count: null, countWaiting: true });

    // Merkez 400 sayar: teslim "farklı", 400 transfer edilir; fark incelemeye düşer, gelir/gider oluşmaz
    const center = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, name: 'Merkez kasası (sentetik)', kind: 'CASH' })).id as string;
    const opex0 = (await t.db.$queryRaw<{ s: string | null }[]>`SELECT sum(amount)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind IN ('OPEX','REVENUE')`)[0].s;
    const rc = ok(await y.post(`/api/sube-nakit-teslimleri/${rm.id}/teslim-al`).send({ toAccountId: center, counted: '400' }), 200);
    expect(rc).toMatchObject({ status: 'DISPUTED', difference: '-100.00' });
    expect(Number(await bal(t, center))).toBe(400);
    expect(Number(await bal(t, cash.id))).toBe(600); // defter: 1.000 satış − 400 teslim
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'CASH_REMITTANCE_DIFF' } })).toBe(1);

    // Bekletilen sayım şimdi kaydedilir: sayılan 500, beklenen 600 → −100 fark ONAY BEKLER, deftere yazılmaz
    const cc = await t.db.cashCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: cash.id } });
    expect({ e: cc.expected.toFixed(2), c: cc.counted.toFixed(2), d: cc.difference.toFixed(2), s: cc.diffStatus, j: cc.journalId }).toEqual({ e: '600.00', c: '500.00', d: '-100.00', s: 'PENDING', j: null });
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(0);
    const opex1 = (await t.db.$queryRaw<{ s: string | null }[]>`SELECT sum(amount)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind IN ('OPEX','REVENUE')`)[0].s;
    expect(opex1).toBe(opex0);
    const q = (await y.get('/api/mutabakat/kuyruk')).body;
    expect(q.items.find((i: { kind: string; refType: string }) => i.kind === 'CASH_COUNT_DIFF')).toMatchObject({ refType: 'cash_count', refId: cc.id, amount: '-100.00' });
  });
});

describe('Kasa sayım farkı: yetkili onayı olmadan kesin gelir/gider yok', () => {
  it('fark onay bekler; sonraki sayım aynı farkı tekrar saymaz; yetkisiz onay/ret reddedilir; onay sayım gününe yazılır; ret deftere yazmaz', async () => {
    const t = await freshTenant('kasa-fark');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.B;
    const br = branchOf(t, 'OP-01').id;
    const kasa = cashOf(t, 'OP-01').id;
    const post = (b: object) => y.post('/api/hareketler').send({ idempotencyKey: key(), ...b });
    ok(await post({ type: 'OPENING', businessId: biz, branchId: br, date: '2026-11-01', amount: '500', accountId: kasa }));
    ok(await post({ type: 'CASH_SALE', businessId: biz, branchId: br, activityId: t.activities.find((a) => a.code === 'PARKING')!.id, date: '2026-11-02', amount: '6000', accountId: kasa }));
    ok(await post({ type: 'EXPENSE_PAID', businessId: biz, branchId: br, date: '2026-11-02', amount: '1000', accountId: kasa, category: 'Temizlik' }));
    const NOV = 'compare=custom&from=2026-11-01&to=2026-11-30&today=2026-11-30';
    const opex = async () => (await y.get(`/api/panel?${NOV}&businessId=${biz}`)).body.kpis.costsAndExpenses.current;
    const before = await opex();

    // 2 Kasım: beklenen 5.500, sayılan 5.400 → −100 onay bekliyor; defter ve gider değişmez
    const c1 = ok(await y.post('/api/mutabakat/kasa-sayim').send({ accountId: kasa, date: '2026-11-02', counted: '5400' }));
    expect(c1).toMatchObject({ expected: '5500.00', difference: '-100.00', diffStatus: 'PENDING', journalId: null });
    expect(Number(await bal(t, kasa))).toBe(5500);
    expect(await opex()).toBe(before);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(0);
    const pc = await t.db.physicalCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: kasa } });
    expect(pc).toMatchObject({ kind: 'CENTER' });
    expect(pc.counted.toFixed(2)).toBe('5400.00');
    // Veri sağlığı: onay bekleyen fark sonucu geçici yapar
    const h = (await y.get(`/api/panel/veri-sagligi?${NOV}&businessId=${biz}`)).body;
    const appr = h.businesses[0].branches.find((b: { id: string }) => b.id === br).checks.find((c: { key: string }) => c.key === 'APPROVALS');
    expect(appr).toMatchObject({ state: 'missing', affectsResult: true });
    expect(appr.detail).toMatch(/kasa sayım farkı/);
    // İnceleme kuyruğundan "çözüldü" ile kapatılamaz
    const item = (await y.get('/api/mutabakat/kuyruk')).body.items.find((i: { refId: string }) => i.refId === c1.id);
    expect((await y.post(`/api/mutabakat/kuyruk/${item.id}/coz`).send({ resolution: 'Kapatıyorum' })).body.code).toBe('USE_COUNT_DECISION');

    // 3 Kasım: hareket yok, sayılan yine 5.400 → beklenen 5.400 (bekleyen −100 dahil), yeni fark yok
    const c2 = ok(await y.post('/api/mutabakat/kasa-sayim').send({ accountId: kasa, date: '2026-11-03', counted: '5400' }));
    expect(c2).toMatchObject({ expected: '5400.00', difference: '0.00', diffStatus: 'NONE' });

    // Yetki: onay izni olmayan finans çalışanı, patron ve başka müşteri karar veremez
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.post(`/api/mutabakat/kasa-sayim/${c1.id}/onayla`).send({ note: 'Onaylıyorum' })).status).toBe(403);
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.post(`/api/mutabakat/kasa-sayim/${c1.id}/onayla`).send({ note: 'Onaylıyorum' })).status).toBe(403);
    const s2 = await secondTenant();
    const y2 = await login(app, `yonetici@${s2.slug}.test`);
    expect((await y2.post(`/api/mutabakat/kasa-sayim/${c1.id}/onayla`).send({ note: 'Onaylıyorum' })).status).toBe(404);
    expect((await y.post(`/api/mutabakat/kasa-sayim/${c1.id}/onayla`).send({ note: 'x' })).status).toBe(400);
    // Sonraki sayım bu farkı varsaydığı için reddedilemez
    expect((await y.post(`/api/mutabakat/kasa-sayim/${c1.id}/reddet`).send({ note: 'Sayım hatası' })).body.code).toBe('LATER_COUNT_EXISTS');
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(0);

    // Onay (onay izinli finans çalışanı, "ertesi gün"): fark 2 Kasım tarihine yazılır
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const ap = ok(await f1.post(`/api/mutabakat/kasa-sayim/${c1.id}/onayla`).send({ note: 'Eksik doğrulandı, kasiyerle görüşüldü' }));
    const j = await t.db.journal.findUniqueOrThrow({ where: { id: ap.journalId } });
    expect(j.type).toBe('CASH_COUNT_DIFF');
    expect(j.date.toISOString().slice(0, 10)).toBe('2026-11-02');
    expect(Number(await bal(t, kasa, '2026-11-02'))).toBe(5400);
    expect(Number(await opex()) - Number(before)).toBe(100);
    expect((await f1.post(`/api/mutabakat/kasa-sayim/${c1.id}/onayla`).send({ note: 'Tekrar onay' })).status).toBe(409);
    expect((await y.get('/api/mutabakat/kuyruk')).body.items.find((i: { refId: string }) => i.refId === c1.id)).toBeUndefined();
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'cash_count.approve_difference' } })).toBe(1);

    // 4 Kasım: sayılan 5.380 → −20; en son sayım olduğu için reddedilebilir; ret deftere yazmaz
    const c3 = ok(await y.post('/api/mutabakat/kasa-sayim').send({ accountId: kasa, date: '2026-11-04', counted: '5380' }));
    expect(c3).toMatchObject({ expected: '5400.00', difference: '-20.00', diffStatus: 'PENDING' });
    expect((await y.post(`/api/mutabakat/kasa-sayim/${c3.id}/reddet`).send({ note: 'x' })).status).toBe(400);
    ok(await y.post(`/api/mutabakat/kasa-sayim/${c3.id}/reddet`).send({ note: 'Sayım hatası, 20 TL çekmecede bulundu' }));
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(1);
    const list = (await y.get('/api/mutabakat/kasa-sayim')).body;
    expect(list.find((c: { id: string }) => c.id === c3.id)).toMatchObject({ diffStatus: 'DISMISSED', decisionNote: 'Sayım hatası, 20 TL çekmecede bulundu' });
    // 5 Kasım: reddedilen fark beklenen tutara eklenmez
    const c4 = ok(await y.post('/api/mutabakat/kasa-sayim').send({ accountId: kasa, date: '2026-11-05', counted: '5400' }));
    expect(c4).toMatchObject({ expected: '5400.00', difference: '0.00' });
  });
});
