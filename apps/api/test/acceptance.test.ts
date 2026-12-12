/**
 * CLAUDE.md §7 ilk sürüm kabul senaryoları — gerçek PostgreSQL + HTTP API.
 * Her senaryo kendi sentetik müşterisinde bağımsız çalışır.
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
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const act = (t: T, code: string) => t.activities.find((a) => a.code === code)!.id;
const NOV = 'compare=custom&from=2026-11-01&to=2026-11-30';

describe('Kabul senaryoları', () => {
  it('1) Kafe 10.000 kart satışı, ertesi gün 9.750 banka girişi', async () => {
    const t = await freshTenant('kafe');
    const a = await login(app, `finans1@${t.slug}.test`);
    const biz = t.businesses.A;
    const sale = await a.post('/api/hareketler').send({ type: 'CARD_SALE', idempotencyKey: key(), businessId: biz, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date: '2026-11-03', amount: '10000', accountId: accountId(t, 'KF-01 Bekleyen POS') });
    expect(sale.status).toBe(201);
    const k = key();
    const settle = { posAccountId: accountId(t, 'KF-01 Bekleyen POS'), bankAccountId: accountId(t, 'Merkez Kafe Banka (TL)'), gross: '10000', net: '9750', date: '2026-11-04', idempotencyKey: k };
    expect((await a.post('/api/pos/gecis').send(settle)).status).toBe(201);
    // Tekrar deneme yeni hareket üretmez
    const again = await a.post('/api/pos/gecis').send(settle);
    expect(again.body.created).toBe(false);

    const p = (await a.get(`/api/panel?${NOV}&businessId=${biz}`)).body;
    expect(p.kpis.netRevenue.current).toBe('10000.00');
    expect(p.kpis.opex.current).toBe('250.00');
    expect(p.kpis.posPending.current).toBe('0.00');
    expect(p.kpis.availableCash.measure).toBe('point_balance');
    const comm = p.expenseDiffs.find((e: { category: string }) => e.category === 'POS komisyonu');
    expect(comm.current).toBe('250.00');
    const sales = (await a.get(`/api/hareketler?businessId=${biz}&type=SALE&from=2026-11-01&to=2026-11-30`)).body.items;
    expect(sales).toHaveLength(1);
    const bank = (await a.get(`/api/panel/kaynak?metric=availableCash&from=2026-11-01&to=2026-11-30&businessId=${biz}`)).body;
    expect(bank.total).toBe('9750.00');
  });

  it('2) Otopark 6.000 nakit, 1.000 gider, açılış 500 → beklenen 5.500, sayım 5.400 → fark −100', async () => {
    const t = await freshTenant('otopark');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.B;
    const br = branchId(t, 'OP-01');
    const kasa = accountId(t, 'OP-01 Kasa');
    expect((await admin.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: biz, branchId: br, date: '2026-11-01', amount: '500', accountId: kasa })).status).toBe(201);
    expect((await admin.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: biz, branchId: br, activityId: act(t, 'PARKING'), date: '2026-11-01', amount: '6000', accountId: kasa, vehicleCount: 70 })).status).toBe(201);
    expect((await admin.post('/api/hareketler').send({ type: 'EXPENSE_PAID', idempotencyKey: key(), businessId: biz, branchId: br, date: '2026-11-01', amount: '1000', accountId: kasa, category: 'Temizlik' })).status).toBe(201);
    const c = await admin.post('/api/mutabakat/kasa-sayim').send({ accountId: kasa, date: '2026-11-01', counted: '5400' });
    expect(c.status).toBe(201);
    expect(c.body.expected).toBe('5500.00');
    expect(c.body.difference).toBe('-100.00');
    const q = (await admin.get('/api/mutabakat/kuyruk')).body;
    expect(q.items.some((i: { kind: string; amount: string }) => i.kind === 'CASH_COUNT_DIFF' && i.amount === '-100.00')).toBe(true);
    // Açılış bakiyesi gelir değildir
    const p = (await admin.get(`/api/panel?${NOV}&businessId=${biz}`)).body;
    expect(p.kpis.netRevenue.current).toBe('6000.00');
  });

  it('3) Aylık kira 30.000, tahsilat 18.000 → gelir 30.000, nakit girişi 18.000, alacak 12.000', async () => {
    const t = await freshTenant('kira');
    const a = await login(app, `finans1@${t.slug}.test`);
    const lease = t.leases.find((l) => l.monthlyRent.toString() === '30000')!;
    const biz = lease.businessId;
    expect((await a.post('/api/hareketler').send({ type: 'RENT_ACCRUAL', idempotencyKey: key(), businessId: biz, date: '2026-11-01', amount: '30000', leaseId: lease.id })).status).toBe(201);
    expect((await a.post('/api/hareketler').send({ type: 'COLLECTION', idempotencyKey: key(), businessId: biz, date: '2026-11-06', amount: '18000', accountId: accountId(t, 'Çarşı Gayrimenkul Banka (TL)'), leaseId: lease.id })).status).toBe(201);
    const p = (await a.get(`/api/panel?${NOV}&businessId=${biz}`)).body;
    expect(p.kpis.netRevenue.current).toBe('30000.00');
    expect(p.kpis.collections.current).toBe('18000.00');
    expect(p.kpis.receivables.current).toBe('12000.00');
    const leases = (await a.get('/api/kira-sozlesmeleri')).body;
    expect(leases.find((l: { id: string }) => l.id === lease.id).outstanding).toBe('12000.00');
  });

  it('4) Kasadan bankaya 8.000: toplam nakit ve sonuç değişmez', async () => {
    const t = await freshTenant('transfer');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.A;
    const kasa = accountId(t, 'KF-01 Kasa');
    await admin.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: biz, branchId: branchId(t, 'KF-01'), date: '2026-11-01', amount: '10000', accountId: kasa });
    const before = (await admin.get(`/api/panel?${NOV}&businessId=${biz}`)).body.kpis;
    const tr = await admin.post('/api/transferler').send({ fromAccountId: kasa, toAccountId: accountId(t, 'Merkez Kafe Banka (TL)'), amount: '8000', date: '2026-11-02', purpose: 'Kasa-banka aktarımı', idempotencyKey: key() });
    expect(tr.status).toBe(201);
    expect(tr.body.verificationStatus).toBe('VERIFIED');
    const after = (await admin.get(`/api/panel?${NOV}&businessId=${biz}`)).body.kpis;
    expect(after.availableCash.current).toBe(before.availableCash.current);
    expect(after.managementResult.current).toBe(before.managementResult.current);
    expect(after.collections.current).toBe('0.00');
  });

  it('5) A → B 20.000 iç fon transferi: zıt nakit değişimi, grup net sıfır, gelir yok, doğrulama ayrı kişide', async () => {
    const t = await freshTenant('interco');
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const [A, B] = [t.businesses.A, t.businesses.B];
    await admin.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: A, date: '2026-11-01', amount: '50000', accountId: accountId(t, 'Merkez Kafe Banka (TL)') });
    const g0 = (await admin.get(`/api/panel?${NOV}`)).body.kpis;
    const a0 = (await admin.get(`/api/panel?${NOV}&businessId=${A}`)).body.kpis;
    const b0 = (await admin.get(`/api/panel?${NOV}&businessId=${B}`)).body.kpis;
    const tr = await f1.post('/api/transferler').send({ fromAccountId: accountId(t, 'Merkez Kafe Banka (TL)'), toAccountId: accountId(t, 'Kent Otopark Banka (TL)'), amount: '20000', date: '2026-11-05', idempotencyKey: key() });
    expect(tr.status).toBe(201);
    expect(tr.body.verificationStatus).toBe('UNVERIFIED');
    const g1 = (await admin.get(`/api/panel?${NOV}`)).body.kpis;
    const a1 = (await admin.get(`/api/panel?${NOV}&businessId=${A}`)).body.kpis;
    const b1 = (await admin.get(`/api/panel?${NOV}&businessId=${B}`)).body.kpis;
    const delta = (x: { current: string }, y: { current: string }) => (Number(y.current) - Number(x.current)).toFixed(2);
    expect(delta(a0.availableCash, a1.availableCash)).toBe('-20000.00');
    expect(delta(b0.availableCash, b1.availableCash)).toBe('20000.00');
    expect(delta(g0.availableCash, g1.availableCash)).toBe('0.00');
    expect(g1.netRevenue.current).toBe('0.00');
    expect(g1.intercoNet.current).toBe('0.00');
    expect(a1.intercoNet.current).toBe('-20000.00');
    // Görevler ayrılığı: giren kişi doğrulayamaz
    expect((await f1.post(`/api/transferler/${tr.body.id}/dogrula`).send({ decision: 'VERIFIED' })).status).toBe(403);
    expect((await admin.post(`/api/transferler/${tr.body.id}/dogrula`).send({ decision: 'VERIFIED' })).status).toBe(201);
  });

  it('6) Merkezden aynı işletmenin şubesine 100 birim: merkez −100, şube +100, toplam değişmez, gider yok', async () => {
    const t = await freshTenant('stok');
    const a = await login(app, `finans1@${t.slug}.test`);
    const before = (await a.get('/api/stok/bakiye')).body as { warehouse: string; item: string; quantity: string; warehouseId: string; itemId: string }[];
    const center = before.find((r) => r.warehouse === 'Merkez Kafe Ana Depo' && r.item === 'Kahve çekirdeği')!;
    const branch = before.find((r) => r.warehouse === 'KF-01 Depo' && r.item === 'Kahve çekirdeği')!;
    const panelBefore = (await a.get(`/api/panel?${NOV}`)).body.kpis;
    const r = await a.post('/api/stok/transfer').send({ itemId: center.itemId, fromWarehouseId: center.warehouseId, toWarehouseId: branch.warehouseId, quantity: 100, date: '2026-11-10' });
    expect(r.status).toBe(201);
    expect(r.body.crossBusiness).toBe(false);
    const after = (await a.get('/api/stok/bakiye')).body as typeof before;
    const q = (w: string) => Number(after.find((x) => x.warehouse === w && x.item === 'Kahve çekirdeği')!.quantity);
    expect(q('Merkez Kafe Ana Depo') - Number(center.quantity)).toBe(-100);
    expect(q('KF-01 Depo') - Number(branch.quantity)).toBe(100);
    const total = (rows: typeof before) => rows.filter((x) => x.item === 'Kahve çekirdeği').reduce((s, x) => s + Number(x.quantity), 0);
    expect(total(after)).toBe(total(before));
    const panelAfter = (await a.get(`/api/panel?${NOV}`)).body.kpis;
    expect(panelAfter.costsAndExpenses.current).toBe(panelBefore.costsAndExpenses.current);
  });

  it('7) Aynı dosya iki kez yüklenir → ikinci yüklemede ek finansal hareket yok', async () => {
    const t = await freshTenant('aktarim');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = accountId(t, 'Kent Otopark Banka (TL)');
    const csv = 'Tarih;Açıklama;Tutar;Dekont No\n03.11.2026;Kira tahsilatı;12.500,00;D-1\n04.11.2026;Elektrik faturası;-3.250,40;D-2\n05.11.2026;POS geçişi;9.750,00;D-3\nhatalı;;abc;\n';
    const up = async () => {
      const r = await a.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'ekstre.csv');
      expect(r.status).toBe(201);
      return r.body;
    };
    const first = await up();
    expect(first.previouslyImported).toBeNull();
    const d1 = (await a.get(`/api/aktarim/${first.id}`)).body;
    expect(d1.mapping).toMatchObject({ date: 'Tarih', amount: 'Tutar', description: 'Açıklama', reference: 'Dekont No' });
    expect(d1.counts).toMatchObject({ rows: 4, valid: 3, errors: 1 });
    const c1 = await a.post(`/api/aktarim/${first.id}/onayla`).send({});
    expect(c1.body.posted).toBe(3);
    const cashAfter1 = (await a.get(`/api/panel/kaynak?metric=availableCash&from=2026-11-01&to=2026-11-30&businessId=${t.businesses.B}`)).body;
    expect(cashAfter1.total).toBe('18999.60');

    const second = await up();
    expect(second.previouslyImported).not.toBeNull();
    const d2 = (await a.get(`/api/aktarim/${second.id}`)).body;
    expect(d2.counts).toMatchObject({ valid: 0, duplicates: 3, errors: 1 });
    const c2 = await a.post(`/api/aktarim/${second.id}/onayla`).send({});
    expect(c2.body.posted).toBe(0);
    const cashAfter2 = (await a.get(`/api/panel/kaynak?metric=availableCash&from=2026-11-01&to=2026-11-30&businessId=${t.businesses.B}`)).body;
    expect(cashAfter2.total).toBe(cashAfter1.total);
    expect(cashAfter2.journalCount).toBe(cashAfter1.journalCount);
    // Hatalı satır raporu
    const rep = await a.get(`/api/aktarim/${first.id}/hata-raporu`);
    expect(rep.status).toBe(200);
    expect(rep.text).toContain('Tarih okunamadı');
    // Kaynağa ulaşım: yevmiye kaydı dosya özetini ve satırı gösterir
    const posted = d1.rows.find((r: { reference: string }) => r.reference === 'D-1');
    const row = (await a.get(`/api/aktarim/${first.id}`)).body.rows.find((r: { reference: string }) => r.reference === 'D-1');
    expect(posted).toBeTruthy();
    const j = (await a.get(`/api/hareketler/${row.journalId}`)).body;
    expect(j.source).toMatchObject({ kind: 'import', fileName: 'ekstre.csv', rowNumber: 2 });
  });

  it('8) Patron detay adresine veya dışa aktarıma erişir → sunucu reddeder, yanıt hassas alan içermez', async () => {
    const t = await freshTenant('patron');
    const f1 = await login(app, `finans1@${t.slug}.test`);
    await f1.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date: '2026-11-03', amount: '1234.56', accountId: accountId(t, 'KF-01 Kasa'), memo: 'GIZLI-ACIKLAMA' });
    const j = (await f1.get('/api/hareketler?from=2026-11-01&to=2026-11-30')).body.items[0];
    const p = await login(app, `patron@${t.slug}.test`);
    const me = (await p.get('/api/auth/ben')).body;
    expect(me.home).toBe('/ozet');
    const forbidden = [
      '/api/hareketler', `/api/hareketler/${j.id}`, `/api/panel?${NOV}`, `/api/panel/kaynak?metric=netRevenue&from=2026-11-01&to=2026-11-30`, '/api/panel/aylik',
      '/api/hesaplar', '/api/aktarim', `/api/aktarim/${j.id}/hata-raporu`, '/api/kullanicilar', '/api/meta', '/api/isletmeler', '/api/kira-sozlesmeleri', '/api/mutabakat/kuyruk', '/api/transferler', '/api/stok/bakiye',
    ];
    for (const url of forbidden) {
      const r = await p.get(url);
      expect(r.status, url).toBe(403);
      const body = JSON.stringify(r.body);
      expect(body).not.toContain('GIZLI');
      expect(body).not.toContain('1234.56');
      expect(Object.keys(r.body).sort()).toEqual(['code', 'message', 'statusCode']);
    }
    for (const [url, body] of [['/api/hareketler', {}], ['/api/transferler', {}], [`/api/hareketler/${j.id}/ters-kayit`, { reason: 'deneme deneme' }]] as const) {
      expect((await p.post(url).send(body)).status, url).toBe(403);
    }
    const ozet = await p.get('/api/ozet?compare=full_month&month=2026-11');
    expect(ozet.status).toBe(200);
    const txt = JSON.stringify(ozet.body);
    expect(ozet.body.headline.netRevenue.value).toBe('1234.56');
    for (const s of ['GIZLI', 'memo', 'Kiracı', 'fullName', 'monthlySalary', 'ibanLast4', 'lesseeName', 'category', 'journal', 'email', 'Personel']) expect(txt, s).not.toContain(s);
    // Değiştirilmiş filtre: kapsam dışı işletme/şube veya bilinmeyen parametre
    const limited = await login(app, `patron2@${t.slug}.test`);
    expect((await limited.get(`/api/ozet?businessId=${t.businesses.A}`)).status).toBe(403);
    expect((await limited.get(`/api/ozet?branchId=${branchId(t, 'KF-01')}`)).status).toBe(403);
    expect((await limited.get('/api/ozet?detail=1')).status).toBe(400);
    const lim = (await limited.get('/api/ozet?compare=full_month&month=2026-11')).body;
    expect(lim.headline.netRevenue).toMatchObject({ value: null, status: 'missing' }); // A işletmesinin satışı görünmez; kayıt yok = eksik
    expect(lim.options.businesses.map((b: { id: string }) => b.id)).toEqual([t.businesses.D]);
  });

  it('9) Şube aynı tarihte ikinci işletmeye bağlanır → reddedilir, geçmiş ilişki korunur', async () => {
    const t = await freshTenant('sube');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const br = branchId(t, 'KF-02');
    // Aynı tarihten başlayan ikinci bağ (mevcut bağ 2024-01-01'de başladı)
    const r = await admin.post(`/api/subeler/${br}/baglanti`).send({ businessId: t.businesses.B, validFrom: '2024-01-01' });
    expect(r.status).toBe(409);
    // Doğrudan veritabanı seviyesinde de çakışma engellenir
    await expect(t.db.branchAssignment.create({ data: { tenantId: t.tenantId, branchId: br, businessId: t.businesses.B, validFrom: new Date('2025-06-01T00:00:00Z') } })).rejects.toThrow();
    const list = (await admin.get('/api/isletmeler')).body;
    const a = list.find((b: { id: string }) => b.id === t.businesses.A);
    expect(a.branches.find((b: { id: string }) => b.id === br)).toMatchObject({ validFrom: '2024-01-01', validTo: null, current: true });
    // Geçerli devir: ileri tarihte yeni işletme; geçmiş kapanır ama korunur
    expect((await admin.post(`/api/subeler/${br}/baglanti`).send({ businessId: t.businesses.B, validFrom: '2026-12-01' })).status).toBe(201);
    const list2 = (await admin.get('/api/isletmeler')).body;
    expect(list2.find((b: { id: string }) => b.id === t.businesses.A).branches.find((b: { id: string }) => b.id === br)).toMatchObject({ validTo: '2026-11-30', current: false });
  });

  it('10) Satış var, maliyet verisi yok → kâr kesinleşmez, eksik kaynak gösterilir', async () => {
    const t = await freshTenant('maliyet');
    await t.db.dataSource.deleteMany({ where: { tenantId: t.tenantId, businessId: t.businesses.A, kind: 'COSTS' } });
    const a = await login(app, `finans1@${t.slug}.test`);
    await a.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date: '2026-11-03', amount: '5000', accountId: accountId(t, 'KF-01 Kasa') });
    const p = (await a.get(`/api/panel?${NOV}`)).body;
    expect(p.kpis.managementResult.status).toBe('provisional');
    expect(p.coverage.missingSources).toContain('Merkez Kafe maliyet');
    const ozet = (await (await login(app, `patron@${t.slug}.test`)).get('/api/ozet?compare=full_month&month=2026-11')).body;
    expect(ozet.headline.managementResult.status).toBe('provisional');
    expect(ozet.missingSources).toContain('Merkez Kafe maliyet');
    const m = (await a.get('/api/panel/aylik?end=2026-11&months=3')).body.months;
    expect(m[0].status).toBe('missing'); // veri olmayan ay sıfırla doldurulmaz
    expect(m[0].netRevenue).toBeNull();
    expect(m[2].status).toBe('provisional');
  });
});
