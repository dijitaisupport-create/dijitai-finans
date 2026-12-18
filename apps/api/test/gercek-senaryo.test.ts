/**
 * Paket 05/6: gerçek kullanıcı senaryosu, uçtan uca (izole test veritabanı, sentetik veri).
 * Merkez yöneticisi işletme, şube, kasa/banka/POS hesabı ve şube personeli tanımlar; QR bağlantısıyla personel girer,
 * vardiya açar, masraf girer (kendiliğinden onay, merkez onayı, belgeden taslak, red), merkeze nakit gönderir,
 * gün sonunu yapar; merkez satışları ve nakit teslimini onaylar. Her aşamada kasa, panel ve Patron Özeti
 * rakamlarının birbirini doğruladığı kontrol edilir.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp } from './helpers';
import { OcrService } from '../src/documents/ocr.service';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ OCR_ENABLED: 'on' });
});
afterAll(async () => {
  await app?.close();
});

const PW = 'Senaryo-Parola-2026!';
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}`)]);
const RECEIPT = `ORNEK KIRTASIYE (SENTETIK)
TARIH: 14.12.2026
FIS NO: 0077
DOSYA %20 *100,00
KDV %20 *20,00
TOPKDV *20,00
TOPLAM *120,00
NAKIT *120,00`;

const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const monthStart = `${today.slice(0, 8)}01`;
const dayBefore = new Date(Date.parse(`${monthStart}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);

describe('Gerçek kullanıcı senaryosu (uçtan uca)', () => {
  it('kurulum → QR giriş → vardiya → masraflar → merkeze nakit → gün sonu → merkez onayı → kasa, panel ve Patron Özeti tutarlı', async () => {
    const t = await freshTenant('senaryo');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const ok = (r: request.Response, status = 201) => {
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      return r.body;
    };

    // 1) Merkez yöneticisi: işletme, şube, hesaplar, açılış, şube ayarı, personel ve QR bağlantısı
    const biz = ok(await y.post('/api/isletmeler').send({ name: 'Senaryo Kafe İşletmesi (sentetik)', shortName: 'Senaryo Kafe' })).id as string;
    const br = ok(await y.post('/api/subeler').send({ name: 'Senaryo Meydan', code: 'SN-01', businessId: biz, validFrom: dayBefore })).id as string;
    const bCash = ok(await y.post('/api/hesaplar').send({ businessId: biz, branchId: br, name: 'Meydan kasası', kind: 'CASH' })).id as string;
    const cCash = ok(await y.post('/api/hesaplar').send({ businessId: biz, name: 'Merkez kasası', kind: 'CASH' })).id as string;
    ok(await y.post('/api/hesaplar').send({ businessId: biz, name: 'Senaryo bankası', kind: 'BANK' }));
    const pos = ok(await y.post('/api/hesaplar').send({ businessId: biz, branchId: br, name: 'Meydan POS', kind: 'POS_PENDING' })).id as string;
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: biz, branchId: br, date: dayBefore, amount: '500.00', accountId: bCash }));
    // Kendiliğinden onay: masraf ≤ 300, günlük toplam ≤ 400, 200 üstü belge zorunlu
    ok(await y.put(`/api/sube-ayarlari/${br}`).send({ cashAccountId: bCash, autoApproveLimit: '300', dailyAutoLimit: '400', documentRequiredAbove: '200', requireQr: true }), 200);
    // Pilot varsayılanı kapalıdır; bu senaryo limitli kendiliğinden onayı da sınar
    expect((await y.get('/api/sube-ayarlari')).body.autoApproveEnabled).toBe(false);
    ok(await y.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true }), 200);
    ok(await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0, ocrMonthlyLimit: null }), 200);
    const email = `zeynep-${t.slug}@senaryo.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Zeynep (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br }] }));
    const ownerEmail = `sahip-${t.slug}@senaryo.test`;
    ok(await y.post('/api/kullanicilar').send({ email: ownerEmail, name: 'Sahip (sentetik)', role: 'OWNER', password: PW, scopes: [{ businessId: biz }] }));
    const link = ok(await y.post(`/api/sube-ayarlari/${br}/baglanti`).send({ label: 'Kasa tableti' }));
    const token = new URL(`http://x${link.path}`).searchParams.get('b')!;

    // 2) Personel: QR zorunlu; bağlantısız giriş reddedilir, bağlantıyla girer ve doğrudan şube paneline yönlenir
    const z = request.agent(app.getHttpServer());
    expect((await z.post('/api/auth/giris').send({ email, password: PW })).status).not.toBe(200);
    const g = ok(await z.post('/api/auth/giris').send({ email, password: PW, branchLink: token }), 200);
    expect(g.home).toBe('/sube');
    expect((await z.get('/api/panel')).status).toBe(403);

    // 3) Vardiya: kör sayım 500 = beklenen 500 → fark yok
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '500' }));
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, branchId: br } })).toBe(0);
    const cat = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Temizlik' } });
    const exp = (amount: string, description: string) => z.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', amount).field('categoryId', cat.id).field('description', description).field('paidFrom', 'CASH');

    // 4) Masraflar: kendiliğinden onay koşulları
    const e1 = ok(await exp('150', 'Deterjan'));
    expect(e1).toMatchObject({ status: 'APPROVED', autoApproved: true });
    const e2 = ok(await exp('250', 'Cam silme hizmeti'));
    expect(e2).toMatchObject({ status: 'PENDING', autoApproved: false });
    expect(e2.reasons.join(' ')).toMatch(/belge/i);
    const e3 = ok(await exp('280', 'Paspas'));
    expect(e3.status).toBe('PENDING'); // 150 + 280 > günlük 400
    expect(e3.reasons.join(' ')).toMatch(/günlük/i);
    // Belgeden taslak: limit içinde olsa da merkez onayı
    app.get(OcrService).recognizer = async () => RECEIPT;
    const up = ok(await z.post('/api/sube/belgeden-masraf').attach('file', png('senaryo'), 'IMG_0077.png'));
    let draft = (await z.get(`/api/sube/taslak/${up.id}`)).body;
    for (let i = 0; i < 50 && draft.status === 'READING'; i++) {
      await new Promise((x) => setTimeout(x, 100));
      draft = (await z.get(`/api/sube/taslak/${up.id}`)).body;
    }
    app.get(OcrService).recognizer = null;
    expect(draft.status).toBe('READY');
    expect(draft.suggestion.amount).toBe('120.00');
    const e4 = ok(await z.post(`/api/sube/taslak/${up.id}/gonder`).send({ idempotencyKey: key(), amount: draft.suggestion.amount, categoryId: cat.id, description: 'Dosya', paidFrom: 'CASH' }));
    expect(e4).toMatchObject({ status: 'PENDING', autoApproved: false });

    // 5) Merkeze nakit gönderimi (600) ve gün sonu: Z 2.000, kart 800 → nakit satış 1.200
    //    Beklenen kasa = 500 + 1.200 − (150 + 250 + 120) − 600 = 580
    const rm = ok(await z.post('/api/sube/merkeze-nakit').send({ idempotencyKey: key(), amount: '600', carrier: 'Bölge sorumlusu' }));
    const close = ok(await z.post('/api/sube/vardiya-kapat').send({ counted: '580', zReportTotal: '2000', cardTotal: '800' }), 200);
    expect(close).toMatchObject({ salesPending: true, countDeferred: true, hasDifference: false });
    expect(JSON.stringify((await z.get('/api/sube/durum')).body)).not.toMatch(/expected|balance/i);

    // Onaylar beklerken veri sağlığı: sonuç geçici, nedenleri yazılı
    const h0 = (await y.get(`/api/panel/veri-sagligi?compare=custom&from=${monthStart}&to=${today}&today=${today}&businessId=${biz}`)).body;
    const appr0 = h0.businesses[0].branches[0].checks.find((c: { key: string }) => c.key === 'APPROVALS');
    expect(appr0).toMatchObject({ state: 'missing', affectsResult: true });
    expect(appr0.detail).toMatch(/gün sonu satışı onay bekliyor/);
    expect(appr0.detail).toMatch(/nakit gönderimi teslim alınmadı/);

    // 6) Merkez: masrafları onaylar/reddeder, gün sonu satışını yazar, nakdi teslim alır
    ok(await y.post(`/api/sube-onaylari/${e2.id}/onayla`).send({}), 200);
    ok(await y.post(`/api/sube-onaylari/${e4.id}/onayla`).send({}), 200);
    ok(await y.post(`/api/sube-onaylari/${e3.id}/reddet`).send({ note: 'Paspas merkezden gönderildi' }), 200);
    const days = (await y.get('/api/sube-gun-sonlari')).body;
    const day = days.items.find((x: { id: string }) => x.id === close.id);
    expect(day).toMatchObject({ cashSales: '1200.00', posAccount: { id: pos }, waitingRemittances: 1 });
    const dec = ok(await y.post(`/api/sube-gun-sonlari/${close.id}/karar`).send({ action: 'post' }), 200);
    expect(dec).toMatchObject({ status: 'POSTED', count: null, countWaiting: true }); // teslim alınmamış nakit var
    expect(days.remittances.find((r: { id: string }) => r.id === rm.id)).toMatchObject({ declared: '600.00', status: 'PENDING' });
    expect(days.accounts.map((a: { id: string }) => a.id)).toContain(cCash);
    const rc = ok(await y.post(`/api/sube-nakit-teslimleri/${rm.id}/teslim-al`).send({ toAccountId: cCash, counted: '600' }), 200);
    expect(rc).toMatchObject({ status: 'RECEIVED', difference: '0.00', count: { difference: '0.00' } });

    // 7) Kasa ve hesaplar: defter = sayım; sahte sayım farkı yok
    const bal = async (id: string) => (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "moneyAccountId" = ${id}::uuid`)[0].s;
    expect(Number(await bal(bCash))).toBe(580);
    expect(Number(await bal(cCash))).toBe(600);
    expect(Number(await bal(pos))).toBe(800);
    const cc = await t.db.cashCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: bCash } });
    expect(cc.difference.toFixed(2)).toBe('0.00');
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(0);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, branchId: br } })).toBe(0);

    // 8) Grup Finans Paneli: gelir 2.000; gider 520 (reddedilen 280 yok); nakit 580 + 600; POS 800; sonuç 1.480 (maliyet yok → geçici)
    const p = (await y.get(`/api/panel?compare=custom&from=${monthStart}&to=${today}&today=${today}&businessId=${biz}`)).body;
    expect(p.kpis.netRevenue.current).toBe('2000.00');
    expect(p.kpis.costsAndExpenses.current).toBe('520.00');
    expect(p.kpis.availableCash.current).toBe('1180.00');
    expect(p.kpis.posPending.current).toBe('800.00');
    expect(p.kpis.managementResult).toMatchObject({ current: '1480.00', status: 'provisional' });
    const h1 = (await y.get(`/api/panel/veri-sagligi?compare=custom&from=${monthStart}&to=${today}&today=${today}&businessId=${biz}`)).body;
    expect(h1.businesses[0].branches[0].checks.find((c: { key: string }) => c.key === 'APPROVALS').state).toBe('ok');
    expect(h1.businesses[0].checks.find((c: { key: string }) => c.key === 'STOCK_COST')).toMatchObject({ state: 'missing', affectsResult: true });

    // 9) Patron Özeti: aynı rakamlar, yalnız toplu; kişi, şube, açıklama yok
    const o = request.agent(app.getHttpServer());
    ok(await o.post('/api/auth/giris').send({ email: ownerEmail, password: PW }), 200);
    const s = (await o.get(`/api/ozet?compare=mtd&today=${today}&businessId=${biz}`)).body;
    expect(s.headline.netRevenue.value).toBe('2000.00');
    expect(s.headline.costsAndExpenses.value).toBe('520.00');
    expect(s.headline.managementResult).toMatchObject({ value: '1480.00', status: 'provisional' });
    expect(s.headline.availableCash.value).toBe('1180.00');
    expect(s.balances.posPending.value).toBe('800.00');
    const json = JSON.stringify(s);
    for (const secret of ['Zeynep', 'Deterjan', 'Paspas', 'Meydan kasası', 'Bölge sorumlusu']) expect(json).not.toContain(secret);
    expect((await o.get('/api/sube-gun-sonlari')).status).toBe(403);
    expect((await o.get(`/api/panel/veri-sagligi?businessId=${biz}`)).status).toBe(403);
  });
});
