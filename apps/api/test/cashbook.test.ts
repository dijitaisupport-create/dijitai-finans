/**
 * Kasa defteri, belgesiz (faturasız) kasa ve günlük kasa girişi — gerçek PostgreSQL + HTTP API, sentetik veri.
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
type Group = { key: string; total: string; items: { label: string; total: string }[] };
const grp = (s: { groups: Group[] }, k: string) => s.groups.find((g) => g.key === k);

async function refs(t: T, admin: Awaited<ReturnType<typeof login>>) {
  const sources = (await admin.get('/api/gelir-kaynaklari')).body.items as { id: string; name: string }[];
  const cats = (await admin.get('/api/gider-kalemleri')).body.items as { id: string; name: string; cashGroup: string }[];
  return { src: (n: string) => sources.find((s) => s.name === n)!.id, cat: (n: string) => cats.find((c) => c.name === n)!, informalKasa: accountId(t, 'OP-03 Belgesiz Kasa') };
}

describe('Belgesiz kasa ve kasa defteri', () => {
  it('günlük giriş tek işlemde: hasılat, fatura, fişsiz masraf, elden nakit çıkışı, sayım; defter kuruşu kuruşuna tutar, tekrar gönderim yeni hareket üretmez', async () => {
    const t = await freshTenant('kasadefter');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const r = await refs(t, admin);
    expect(r.cat('Elektrik').cashGroup).toBe('BILL');
    expect(r.cat('İşyeri kirası (ödenen)').cashGroup).toBe('RENT');
    const biz = t.businesses.B;
    const br = branchId(t, 'OP-03');
    expect((await admin.post('/api/hareketler').send({ idempotencyKey: key(), type: 'OPENING', businessId: biz, branchId: br, date: '2026-12-01', amount: '500', accountId: r.informalKasa })).status).toBe(201);

    const prep = (await admin.get(`/api/kasa-defteri/gunluk-hazirlik?accountId=${r.informalKasa}&date=2026-12-02`)).body;
    expect(prep.account.informal).toBe(true);
    expect(prep.balanceBefore).toBe('500.00');

    const body = {
      accountId: r.informalKasa,
      date: '2026-12-02',
      idempotencyKey: key(),
      activityId: act(t, 'PARKING'),
      incomes: [
        { incomeSourceId: r.src('Otopark günlük hasılat'), amount: '6000', vehicleCount: 71 },
        { incomeSourceId: r.src('Otopark abonelik'), amount: '1500', memo: 'Aylık abone' },
      ],
      expenses: [
        { categoryId: r.cat('Elektrik').id, amount: '800' },
        { categoryId: r.cat('Temizlik').id, amount: '150', memo: 'Fişsiz deterjan' },
        { categoryId: r.cat('İşyeri kirası (ödenen)').id, amount: '2000' },
      ],
      ownerDraw: { amount: '3000', memo: 'Akşam teslim' },
      counted: '1990',
    };
    const d1 = await admin.post('/api/kasa-defteri/gunluk').send(body);
    expect(d1.status).toBe(201);
    expect(d1.body).toMatchObject({ posted: 6, created: 6 });
    // beklenen = 500 + 7.500 − 2.950 − 3.000 = 2.050; sayılan 1.990 → fark −60
    // Fark yetkili onayına kadar deftere yazılmaz: defter bakiyesi beklenen tutarda kalır
    expect(d1.body.count).toMatchObject({ expected: '2050.00', counted: '1990.00', difference: '-60.00', diffStatus: 'PENDING', journalId: null });
    expect(d1.body.balanceAfter).toBe('2050.00');

    // Aynı formun tekrar gönderimi: yeni hareket yok, sayım hatası yok
    const d2 = await admin.post('/api/kasa-defteri/gunluk').send(body);
    expect(d2.status).toBe(201);
    expect(d2.body).toMatchObject({ posted: 6, created: 0, balanceAfter: '2050.00' });
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(7); // açılış + 6; fark henüz yok
    const ap = await admin.post(`/api/mutabakat/kasa-sayim/${d1.body.count.id}/onayla`).send({ note: 'Sayım tekrarlandı, eksik doğru' });
    expect(ap.status, JSON.stringify(ap.body)).toBe(201);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(8); // + onaylanan sayım farkı

    // Belgesiz kasada kayıtlar faturasız; eksik belge listesine düşmez
    const js = await t.db.journal.findMany({ where: { tenantId: t.tenantId, type: { not: 'OPENING' } } });
    expect(js.every((j) => j.invoiceless)).toBe(true);
    const missing = (await admin.get(`/api/belgeler/eksik?month=2026-12&businessId=${biz}`)).body;
    expect(missing.items.filter((i: { journalId: string }) => js.some((j) => j.id === i.journalId))).toHaveLength(0);

    const book = (await admin.get(`/api/kasa-defteri?accountId=${r.informalKasa}&month=2026-12&today=2026-12-10`)).body;
    expect(book.current).toMatchObject({ opening: '0.00', inflow: '8000.00', outflow: '6010.00', closing: '1990.00' });
    expect(grp(book.current, 'SALES')!.items).toEqual([
      { label: 'Otopark günlük hasılat', total: '6000.00', count: 1 },
      { label: 'Otopark abonelik', total: '1500.00', count: 1 },
    ]);
    expect(grp(book.current, 'BILL')!.total).toBe('800.00');
    expect(grp(book.current, 'RENT')!.total).toBe('2000.00');
    expect(grp(book.current, 'MAINT')!.total).toBe('150.00');
    expect(grp(book.current, 'OWNER_OUT')!.total).toBe('3000.00');
    expect(grp(book.current, 'COUNT_OUT')!.total).toBe('60.00');
    expect(book.accounts[0]).toMatchObject({ informal: true, balance: '1990.00' });
    expect(book.counts[0]).toMatchObject({ date: '2026-12-02', difference: '-60.00' });
    expect(book.lines.find((l: { label: string }) => l.label === 'Otopark günlük hasılat').memo).toContain('Araç sayısı: 71');
    // Cari / ekstre: her satırda kalan; en eski satır açılış, en yeni satır kapanış
    expect(book.listOpening).toBe('0.00');
    expect(book.lines[0].balance).toBe('1990.00');
    expect(book.lines.at(-1)).toMatchObject({ type: 'OPENING', balance: '500.00' });
    const dayBook = (await admin.get(`/api/kasa-defteri?accountId=${r.informalKasa}&month=2026-12&day=2026-12-02&today=2026-12-10`)).body;
    expect(dayBook.listOpening).toBe('500.00');

    // Elden nakit çıkışı gelir/gider değildir: faaliyet sonucu = 7.500 − 2.950 (− 60 kasa farkı)
    const kinds = await t.db.journalLine.groupBy({ by: ['kind'], where: { tenantId: t.tenantId }, _sum: { amount: true } });
    const k = (n: string) => kinds.find((x) => x.kind === n)?._sum.amount?.toFixed(2);
    expect(k('OWNER')).toBe('3000.00');
    expect(k('REVENUE')).toBe('-7500.00');

    // Ters kayıt: elden nakit çıkışı düzeltilirse defterde aynı grupta sıfırlanır
    const draw = js.find((j) => j.type === 'OWNER_DRAW')!;
    expect((await admin.post(`/api/hareketler/${draw.id}/ters-kayit`).send({ reason: 'Yanlış kasa seçildi', date: '2026-12-03' })).status).toBe(201);
    const book2 = (await admin.get(`/api/kasa-defteri?accountId=${r.informalKasa}&month=2026-12&today=2026-12-10`)).body;
    expect(grp(book2.current, 'OWNER_OUT')!.total).toBe('0.00');
    expect(grp(book2.current, 'OWNER_IN')).toBeUndefined();
    expect(book2.current.closing).toBe('4990.00');
    expect((await t.db.journal.findFirst({ where: { tenantId: t.tenantId, reversalOfId: draw.id } }))!.invoiceless).toBe(true);
  });

  it('bu ay ile geçen ayın aynı gün aralığı ve tam ay; önceki değer sıfırsa yüzde yok; tahmini ay sonu ayrı', async () => {
    const t = await freshTenant('kasakarsi');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const kasa = accountId(t, 'OP-01 Kasa');
    const biz = t.businesses.B;
    const br = branchId(t, 'OP-01');
    const post = (b: object) => admin.post('/api/hareketler').send({ idempotencyKey: key(), businessId: biz, branchId: br, accountId: kasa, ...b });
    expect((await post({ type: 'CASH_SALE', date: '2026-11-05', amount: '5000', activityId: act(t, 'PARKING') })).status).toBe(201);
    expect((await post({ type: 'CASH_SALE', date: '2026-11-20', amount: '4000', activityId: act(t, 'PARKING') })).status).toBe(201);
    expect((await post({ type: 'CASH_SALE', date: '2026-12-03', amount: '6000', activityId: act(t, 'PARKING') })).status).toBe(201);
    expect((await post({ type: 'EXPENSE_PAID', date: '2026-12-04', amount: '700', category: 'Su' })).status).toBe(201);
    expect((await post({ type: 'OWNER_CONTRIBUTION', date: '2026-12-05', amount: '1000' })).status).toBe(201);
    const b = (await admin.get(`/api/kasa-defteri?accountId=${kasa}&month=2026-12&today=2026-12-10`)).body;
    expect(b.periods.current).toEqual({ from: '2026-12-01', to: '2026-12-10' });
    expect(b.periods.previous).toEqual({ from: '2026-11-01', to: '2026-11-10' });
    const row = (k: string) => b.comparison.find((c: { key: string }) => c.key === k);
    expect(row('SALES')).toMatchObject({ current: '6000.00', previous: '5000.00', previousFull: '9000.00', difference: '1000.00', percent: '20.0' });
    expect(row('BILL')).toMatchObject({ current: '700.00', previous: '0.00', percent: null });
    expect(row('OWNER_IN')).toMatchObject({ current: '1000.00' });
    expect(b.current).toMatchObject({ opening: '9000.00', closing: '15300.00' });
    expect(b.previousFull.closing).toBe('9000.00');
    expect(b.pending).not.toBeNull();
    expect(b.pending.projectedClosing).toBe((15300 - Number(b.pending.total)).toFixed(2));
    // Geçmiş ay: tam ay, önceki tam ayla; tahmin yok
    const nov = (await admin.get(`/api/kasa-defteri?accountId=${kasa}&month=2026-11&today=2026-12-10`)).body;
    expect(nov).toMatchObject({ isCurrentMonth: false, pending: null, periods: { current: { from: '2026-11-01', to: '2026-11-30' } } });
    expect((await admin.get(`/api/kasa-defteri?accountId=${kasa}&month=2027-01&today=2026-12-10`)).status).toBe(422);
    // Gelir kaynağı yalnız satışta; mükerrer kaynak adı reddedilir
    expect((await post({ type: 'EXPENSE_PAID', date: '2026-12-04', amount: '10', category: 'Su', incomeSourceId: (await admin.get('/api/gelir-kaynaklari')).body.items[0].id })).status).toBe(400);
    expect((await admin.post('/api/gelir-kaynaklari').send({ name: 'otopark ABONELİK' })).status).toBe(409);
    expect((await admin.post('/api/gelir-kaynaklari').send({ name: 'Vale hizmeti' })).status).toBe(201);
    // Maaş günlük girişten girilmez
    const cats = (await admin.get('/api/gider-kalemleri')).body.items as { id: string; name: string }[];
    const pay = await admin.post('/api/kasa-defteri/gunluk').send({ accountId: kasa, date: '2026-12-05', idempotencyKey: key(), expenses: [{ categoryId: cats.find((c) => c.name === 'Personel maaşı')!.id, amount: '100' }] });
    expect(pay.status).toBe(422);
    expect(pay.body.code).toBe('PAYROLL_SCREEN');
  });

  it('izin: belgesiz kasa defteri, kaydı ve ayrıntısı ayrı izin ister; toplamlar değişmez; patron yalnız toplamı görür', async () => {
    const t = await freshTenant('kasaizin');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const fin = await login(app, `finans1@${t.slug}.test`);
    const patron = await login(app, `patron@${t.slug}.test`);
    const r = await refs(t, admin);
    const biz = t.businesses.B;
    const br = branchId(t, 'OP-03');
    const ok = await admin.post('/api/hareketler').send({ idempotencyKey: key(), type: 'CASH_SALE', businessId: biz, branchId: br, activityId: act(t, 'PARKING'), date: '2026-12-02', amount: '4000', accountId: r.informalKasa, incomeSourceId: r.src('Otopark günlük hasılat') });
    expect(ok.status).toBe(201);
    expect((await admin.post('/api/hareketler').send({ idempotencyKey: key(), type: 'OWNER_DRAW', businessId: biz, branchId: br, date: '2026-12-03', amount: '2500', accountId: r.informalKasa })).status).toBe(201);

    // Finans çalışanı (izin yok)
    expect((await fin.get(`/api/kasa-defteri?accountId=${r.informalKasa}`)).status).toBe(403);
    expect((await fin.get('/api/kasa-defteri?informal=1')).status).toBe(403);
    expect((await fin.get(`/api/hareketler/${ok.body.id}`)).status).toBe(403);
    expect((await fin.get(`/api/hesaplar/hareketler?accountId=${r.informalKasa}`)).status).toBe(403);
    const denied = await fin.post('/api/hareketler').send({ idempotencyKey: key(), type: 'CASH_SALE', businessId: biz, branchId: br, date: '2026-12-04', amount: '100', accountId: r.informalKasa });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('PERMISSION_REQUIRED');
    expect((await fin.post('/api/kasa-defteri/gunluk').send({ accountId: r.informalKasa, date: '2026-12-04', idempotencyKey: key(), counted: '0' })).status).toBe(403);
    const all = (await fin.get('/api/kasa-defteri?month=2026-12&today=2026-12-10')).body;
    expect(all.accounts.some((a: { id: string }) => a.id === r.informalKasa)).toBe(false);
    const list = (await fin.get('/api/hareketler?from=2026-12-01&to=2026-12-31')).body;
    expect(list.items.some((i: { id: string }) => i.id === ok.body.id)).toBe(false);
    const meta = (await fin.get('/api/meta')).body;
    expect(meta.accounts.some((a: { id: string }) => a.id === r.informalKasa)).toBe(false);
    expect((await fin.put(`/api/hesaplar/${r.informalKasa}/belgesiz`).send({ informal: false })).status).toBe(403);
    // Toplamlar herkes için aynı: kaynak listesi gizlenen kaydı sayar
    const drill = (await fin.get(`/api/panel/kaynak?metric=netRevenue&from=2026-12-01&to=2026-12-31&businessId=${biz}`)).body;
    const drillA = (await admin.get(`/api/panel/kaynak?metric=netRevenue&from=2026-12-01&to=2026-12-31&businessId=${biz}`)).body;
    expect(drill.total).toBe(drillA.total);
    expect(drill.hiddenInformal).toBe(1);
    expect(drillA.hiddenInformal).toBe(0);

    // Yönetici: belgesiz işareti yalnız kasada
    expect((await admin.put(`/api/hesaplar/${accountId(t, 'Kent Otopark Banka (TL)')}/belgesiz`).send({ informal: true })).status).toBe(422);

    // Patron: yalnız toplam, hesap adı ve satır yok; genel kayıt uçları kapalı
    const s = await patron.get('/api/ozet?month=2026-12&today=2026-12-10');
    expect(s.status).toBe(200);
    expect(s.body.cash.informal).toMatchObject({ accounts: 1, balance: '1500.00', inflow: '4000.00', outflow: '2500.00' });
    expect(s.body.cash.ownerNet.value).toBe('2500.00');
    expect(JSON.stringify(s.body)).not.toContain('OP-03');
    expect(JSON.stringify(s.body)).not.toContain('belgesiz');
    expect((await patron.get(`/api/kasa-defteri?accountId=${r.informalKasa}`)).status).toBe(403);
    expect((await patron.get('/api/kasa-defteri')).status).toBe(403);
    expect((await patron.post('/api/kasa-defteri/gunluk').send({ accountId: r.informalKasa, date: '2026-12-04', idempotencyKey: key(), counted: '0' })).status).toBe(403);
  });

  it('firmasız nakit birimi (lunapark): tek adımda birim, belgesiz kasa ve gelir kaynağı; kendi carisi; yetki sınırı', async () => {
    const t = await freshTenant('nakitbirim');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const fin = await login(app, `finans1@${t.slug}.test`);
    const boss = await login(app, `patron@${t.slug}.test`);
    expect((await fin.post('/api/nakit-birimleri').send({ name: 'Lunapark' })).status).toBe(403);
    expect((await boss.post('/api/nakit-birimleri').send({ name: 'Lunapark' })).status).toBe(403);
    const u = await admin.post('/api/nakit-birimleri').send({ name: 'Lunapark' });
    expect(u.status).toBe(201);
    expect((await admin.post('/api/nakit-birimleri').send({ name: 'lunapark' })).status).toBe(409);
    const biz = await t.db.business.findUniqueOrThrow({ where: { id: u.body.id } });
    expect(biz.standalone).toBe(true);
    expect(await t.db.legalEntityMapping.count({ where: { businessId: biz.id } })).toBe(0);
    const acc = await t.db.moneyAccount.findUniqueOrThrow({ where: { id: u.body.accountId } });
    expect(acc).toMatchObject({ kind: 'CASH', informal: true, businessId: biz.id, branchId: null, name: 'Lunapark Kasası' });
    const list = (await admin.get('/api/isletmeler')).body as { id: string; standalone: boolean }[];
    expect(list.find((b) => b.id === biz.id)!.standalone).toBe(true);
    const src = ((await admin.get('/api/gelir-kaynaklari')).body.items as { id: string; name: string }[]).find((s) => s.name === 'Lunapark hasılatı')!;
    expect(src.id).toBe(u.body.incomeSourceId);
    const cat = ((await admin.get('/api/gider-kalemleri')).body.items as { id: string; name: string }[]).find((c) => c.name === 'Temizlik')!;

    const prep = (await admin.get(`/api/kasa-defteri/gunluk-hazirlik?accountId=${acc.id}&date=2026-12-03`)).body;
    expect(prep.suggestedActivityId).toBe(u.body.activityId);
    expect(prep.sources[0].name).toBe('Lunapark hasılatı');
    // Gelen nakit gelir, masraf ve elden çıkış; birimin carisi kendi kasa defteri
    const d = await admin.post('/api/kasa-defteri/gunluk').send({
      accountId: acc.id, date: '2026-12-03', idempotencyKey: key(), activityId: u.body.activityId,
      incomes: [{ incomeSourceId: src.id, amount: '4000' }],
      expenses: [{ categoryId: cat.id, amount: '250' }],
      ownerDraw: { amount: '3000' },
    });
    expect(d.status).toBe(201);
    const book = (await admin.get(`/api/kasa-defteri?businessId=${biz.id}&month=2026-12&today=2026-12-10`)).body;
    expect(book.accounts.map((a: { id: string }) => a.id)).toEqual([acc.id]);
    expect(book.current).toMatchObject({ inflow: '4000.00', outflow: '3250.00', closing: '750.00' });
    expect(grp(book.current, 'SALES')!.items).toEqual([{ label: 'Lunapark hasılatı', total: '4000.00', count: 1 }]);
    expect(grp(book.current, 'OWNER_OUT')).toMatchObject({ label: 'Elden nakit çıkışı', total: '3000.00' });
    expect(book.lines.map((l: { balance: string }) => l.balance)).toEqual(['750.00', '3750.00', '4000.00']);

    // Belgesiz kasa izni olmayan finans çalışanı birimin defterini göremez
    expect([403, 404]).toContain((await fin.get(`/api/kasa-defteri?accountId=${acc.id}`)).status);
    // Patron genel kayıt uçlarına erişemez
    expect((await boss.get(`/api/kasa-defteri?accountId=${acc.id}`)).status).toBe(403);
  });
});
