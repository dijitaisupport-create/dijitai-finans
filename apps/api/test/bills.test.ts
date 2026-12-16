/**
 * Faturalar ve masraflar: gider başlıkları, ödenecekler (vade hatırlatma), fiyat farkı uyarısı,
 * irsaliye, cari ayrıntısı ve resmi/elden maaş — gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import * as core from '@dijitai-finans/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
type Agent = Awaited<ReturnType<typeof login>>;
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind)!.id;
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const iso = (d: Date) => d.toISOString().slice(0, 10);
// Sunucu takvim günü Europe/Istanbul'dur: UTC günüyle 00:00–03:00 TSİ arasında kayar
const daysFromToday = (n: number) => iso(new Date(Date.parse(`${core.todayInTz()}T12:00:00Z`) + n * 86400000));

const ELEC = readFileSync(join(__dirname, '../../../docs/ornek-dosyalar/e-fatura/gelen-elektrik-sentetik.xml'), 'utf8');
/** Aynı tedarikçiden ikinci (sentetik) fatura: kWh birim fiyatı 2,50 → 3,10 (+%24), irsaliye referanslı */
const ELEC2 = ELEC.replace('ORN2026000000123', 'ORN2026000000456')
  .replace('7D1A2B3C-4E5F-4A6B-8C9D-0E1F2A3B4C5D', randomUUID().toUpperCase())
  .replace('<cbc:IssueDate>2026-11-12</cbc:IssueDate>', '<cbc:IssueDate>2026-12-05</cbc:IssueDate><cac:DespatchDocumentReference><cbc:ID>IRS-2026-77</cbc:ID><cbc:IssueDate>2026-12-04</cbc:IssueDate></cac:DespatchDocumentReference>')
  .replace('<cbc:PriceAmount currencyID="TRY">2.50</cbc:PriceAmount>', '<cbc:PriceAmount currencyID="TRY">3.10</cbc:PriceAmount>')
  // Tutarlı bir fatura: 2400 kWh × 3,10 = 7.440; toplam 7.940 + %20 KDV
  .replace('<cbc:LineExtensionAmount currencyID="TRY">6000.00</cbc:LineExtensionAmount>', '<cbc:LineExtensionAmount currencyID="TRY">7440.00</cbc:LineExtensionAmount>')
  .replace(/6500\.00/g, '7940.00')
  .replace(/1300\.00/g, '1588.00')
  .replace(/7800\.00/g, '9528.00')
  .replace('<cbc:TaxAmount currencyID="TRY">1200.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxAmount currencyID="TRY">1200.00</cbc:TaxAmount>', '<cbc:TaxAmount currencyID="TRY">1488.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxAmount currencyID="TRY">1488.00</cbc:TaxAmount>');

const upload = (a: Agent, businessId: string, xml: string, name: string) => a.post('/api/e-fatura/yukle').field('businessId', businessId).field('direction', 'IN').attach('files', Buffer.from(xml), name);
const catId = async (a: Agent, name: string) => ((await a.get('/api/gider-kalemleri')).body.items as { id: string; name: string }[]).find((c) => c.name === name)!.id;

describe('Faturalar ve masraflar', () => {
  it('gider başlıkları: SGK, tadilat, faturalar ayrı başlıkta; işletme/şube kırılımı ve geçen ay karşılaştırması', async () => {
    const t = await freshTenant('basliklar');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const cats = (await y.get('/api/gider-kalemleri')).body.items as { name: string; cashGroup: string }[];
    const g = (n: string) => cats.find((c) => c.name === n)?.cashGroup;
    expect(g('SGK işveren primi')).toBe('SGK');
    expect(g('Tadilat')).toBe('MAINT');
    expect(g('Temizlik')).toBe('MAINT');
    expect(g('Elektrik')).toBe('BILL');

    const A = t.businesses.A;
    const br = branchOf(t, 'KF-01');
    const bank = acc(t, A, 'BANK');
    const post = (date: string, category: string, amount: string, branchId: string | null = br) => y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: A, branchId, ...(branchId ? {} : { allocation: 'CENTER' }), date, amount, accountId: bank, category });
    for (const [d, c, a, b] of [
      ['2026-10-10', 'Elektrik', '1000', br],
      ['2026-11-10', 'Elektrik', '1500', br],
      ['2026-11-12', 'SGK işveren primi', '4000', null],
      ['2026-11-20', 'Tadilat', '2500', br],
    ] as const) expect((await post(d, c, a, b)).status).toBe(201);

    const r = (await y.get('/api/gider-basliklari?month=2026-11')).body;
    expect(r.isCurrentMonth).toBe(false);
    expect(r.measure).toBe('period_total');
    const h = (k: string) => r.headings.find((x: { key: string }) => x.key === k);
    expect(h('BILL')).toMatchObject({ current: '1500.00', previous: '1000.00', difference: '500.00', percent: '50.0' });
    expect(h('SGK')).toMatchObject({ current: '4000.00', previous: '0.00', percent: null });
    expect(h('MAINT').current).toBe('2500.00');
    expect(r.totals.current).toBe('8000.00');
    const branchRow = r.units.find((u: { branchId: string | null }) => u.branchId === br);
    expect(branchRow.headings).toMatchObject({ BILL: '1500.00', MAINT: '2500.00' });
    expect(r.units.find((u: { branchId: string | null }) => u.branchId === null)).toMatchObject({ allocation: 'CENTER', current: '4000.00' });
    // Gelecek ay seçilemez
    expect((await y.get('/api/gider-basliklari?month=2099-01')).status).toBe(422);
  });

  it('ödenecekler: vadesi geçen ve yaklaşan borç, kısmi ödeme FIFO ile; cari sayfasında alınan/ödenen ve sıradaki vade', async () => {
    const t = await freshTenant('odenecek');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const cp = await y.post('/api/cariler').send({ name: 'Deneme Malzeme Tedarik (sentetik)', kind: 'SUPPLIER' });
    expect(cp.status).toBe(201);
    const cpId = cp.body.id as string;
    const accrue = (date: string, dueDate: string, amount: string) => y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_ACCRUED', businessId: A, branchId: branchOf(t, 'KF-01'), date, dueDate, amount, category: 'Diğer gider', counterpartyId: cpId });
    const today = daysFromToday(0);
    expect((await accrue(daysFromToday(-20), daysFromToday(-5), '3000')).status).toBe(201);
    expect((await accrue(daysFromToday(-2), daysFromToday(3), '2000')).status).toBe(201);
    expect((await accrue(daysFromToday(-1), daysFromToday(30), '1000')).status).toBe(201);
    // 1.000 kısmi ödeme en eski borçtan düşer
    expect((await y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'PAYABLE_PAYMENT', businessId: A, date: today, amount: '1000', accountId: acc(t, A, 'BANK'), counterpartyId: cpId })).status).toBe(201);

    const d = (await y.get(`/api/odenecekler?businessId=${A}`)).body;
    const mine = d.payables.filter((p: { counterpartyId: string }) => p.counterpartyId === cpId);
    expect(mine.map((p: { status: string; open: string }) => [p.status, p.open])).toEqual([
      ['OVERDUE', '2000.00'],
      ['DUE_SOON', '2000.00'],
      ['LATER', '1000.00'],
    ]);
    expect(mine[0].daysOverdue).toBe(5);
    expect(d.summary.payableTotal).toBe('5000.00');
    expect(Number(d.summary.overdue.amount)).toBeGreaterThanOrEqual(2000);

    const c = (await y.get(`/api/cariler/${cpId}`)).body;
    expect(c.nextDue.payable).toMatchObject({ dueDate: daysFromToday(-5), amount: '2000.00', openItems: 3 });
    const curMonth = today.slice(0, 7);
    expect(c.months.current).toBe(curMonth);
    // Bu ayki alınan: yalnız bu ay tarihli tahakkuklar; ödenen 1.000
    expect(c.flows.payable.current.decrease).toBe('1000.00');
    expect(Number(c.flows.payable.current.increase) + Number(c.flows.payable.previous.increase)).toBe(6000);

    // Patron ve başka müşteri erişemez
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.get('/api/odenecekler')).status).toBe(403);
    expect((await p.get('/api/gider-basliklari')).status).toBe(403);
    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    const od = (await other.get('/api/odenecekler')).body;
    expect(od.payables.some((x: { counterpartyId: string }) => x.counterpartyId === cpId)).toBe(false);
    expect((await other.get(`/api/cariler/${cpId}`)).status).toBe(404);
  });

  it('aynı tedarikçinin yeni faturasında birim fiyat artışı uyarı verir; irsaliye okunur ve kaydedilir; cari fatura listesinde görünür', async () => {
    const t = await freshTenant('fiyat');
    const f = await login(app, `finans1@${t.slug}.test`);
    const A = t.businesses.A;
    const r1 = await upload(f, A, ELEC, 'elektrik-1.xml');
    expect(r1.status).toBe(201);
    const id1 = r1.body.created[0].id;
    const ok1 = await f.post(`/api/e-fatura/${id1}/onayla`).send({ idempotencyKey: key(), createCounterparty: true, categoryId: await catId(f, 'Elektrik') });
    expect(ok1.status).toBe(201);

    const r2 = await upload(f, A, ELEC2, 'elektrik-2.xml');
    expect(r2.status).toBe(201);
    const id2 = r2.body.created[0].id;
    const d2 = (await f.get(`/api/e-fatura/${id2}`)).body;
    expect(d2).toMatchObject({ waybillNo: 'IRS-2026-77', waybillDate: '2026-12-04' });
    expect(d2.price.previous.number).toBe('ORN2026000000123');
    expect(d2.price.alert).toBe(true);
    expect(d2.price.changes).toEqual([expect.objectContaining({ previousPrice: '2.50', currentPrice: '3.10', unit: 'kWh', changePct: '24.0' })]);
    expect(d2.warnings.some((w: string) => /birim fiyat|%24/i.test(w))).toBe(true);
    const list = (await f.get('/api/e-fatura')).body.items as { id: string; priceAlert: boolean }[];
    expect(list.find((x) => x.id === id2)!.priceAlert).toBe(true);
    const posted = (await f.get('/api/e-fatura?status=POSTED')).body.items as { id: string; priceAlert: boolean }[];
    expect(posted.find((x) => x.id === id1)!.priceAlert).toBe(false);

    // Onayda irsaliye düzeltilebilir; gelecek tarihli irsaliye reddedilir
    const cpId = ((await f.get('/api/cariler')).body.items as { id: string; name: string }[]).find((c) => c.name === d2.partyName)!.id;
    expect((await f.post(`/api/e-fatura/${id2}/onayla`).send({ idempotencyKey: key(), counterpartyId: cpId, categoryId: await catId(f, 'Elektrik'), waybillNo: 'IRS-2026-77', waybillDate: '2099-01-01' })).status).toBe(422);
    expect((await f.post(`/api/e-fatura/${id2}/onayla`).send({ idempotencyKey: key(), counterpartyId: cpId, categoryId: await catId(f, 'Elektrik'), waybillNo: 'IRS-2026-77B', waybillDate: '2026-12-04' })).status).toBe(201);
    expect((await f.get(`/api/e-fatura/${id2}`)).body.waybillNo).toBe('IRS-2026-77B');

    const y = await login(app, `yonetici@${t.slug}.test`);
    const od = (await y.get('/api/odenecekler')).body;
    expect(od.alerts.invoices.some((a: { id: string }) => a.id === id2)).toBe(true);
    const c = (await y.get(`/api/cariler/${cpId}`)).body;
    expect(c.invoices.map((i: { number: string }) => i.number)).toEqual(['ORN2026000000456', 'ORN2026000000123']);
    expect(c.invoices[0]).toMatchObject({ waybillNo: 'IRS-2026-77B', priceAlert: true, status: 'POSTED' });
    expect(c.invoices[0].items.length).toBeGreaterThan(0);
  });

  it('maaş resmi ve elden ayrılır: gider tek, para iki hesaptan çıkar; şube özetinde resmi/elden/SGK; elden net maaştan büyük olamaz', async () => {
    const t = await freshTenant('maasayrim');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const br = branchOf(t, 'KF-01');
    expect((await y.post('/api/personel').send({ businessId: A, branchId: br, fullName: 'Deneme Kişi (sentetik)', title: 'Barista', monthlySalary: '30000', officialSalary: '35000' })).body.code).toBeTruthy();
    const e = await y.post('/api/personel').send({ businessId: A, branchId: br, fullName: 'Deneme Kişi (sentetik)', title: 'Barista', monthlySalary: '30000', officialSalary: '22000', sgkMonthly: '7500' });
    expect(e.status).toBe(201);
    const id = e.body.id;
    const bank = acc(t, A, 'BANK');
    const cash = acc(t, A, 'CASH');
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAmount: '31000', cashAccountId: cash, idempotencyKey: key() })).status).toBe(422);
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAmount: '8000', cashAccountId: acc(t, t.businesses.B, 'CASH'), idempotencyKey: key() })).status).toBeGreaterThanOrEqual(400);
    const pay = await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAmount: '8000', cashAccountId: cash, idempotencyKey: key() });
    expect(pay.status).toBe(201);
    const j = (await y.get(`/api/hareketler/${pay.body.id}`)).body;
    const lines = j.lines as { kind: string; amount: string; account: string | null; category: string | null }[];
    const nameOf = (aid: string) => t.accounts.find((a) => a.id === aid)!.name;
    expect(lines.filter((l) => l.kind === 'OPEX').map((l) => l.amount)).toEqual(['30000.00']);
    expect(lines.filter((l) => l.account === nameOf(bank)).map((l) => [l.amount, l.category])).toEqual([['-22000.00', 'Resmi maaş ödemesi']]);
    expect(lines.filter((l) => l.account === nameOf(cash)).map((l) => [l.amount, l.category])).toEqual([['-8000.00', 'Elden maaş ödemesi']]);

    const list = (await y.get('/api/personel?month=2026-11')).body;
    const me = list.items.find((x: { id: string }) => x.id === id);
    expect(me).toMatchObject({ officialSalary: '22000.00', cashSalary: '8000.00', sgkMonthly: '7500.00', paidSplit: { official: '22000.00', cash: '8000.00' } });
    const row = list.byBranch.find((b: { branchId: string | null }) => b.branchId === br);
    // Şubede pilot verisinden başka personel de var: yalnız bu kartın resmi/elden/SGK'sı girildi
    expect(row).toMatchObject({ official: '22000.00', cash: '8000.00', sgk: '7500.00', paidThisMonth: '30000.00', splitMissing: row.headcount - 1, sgkMissing: row.headcount - 1, unpaid: row.headcount - 1 });
    expect(Number(row.totalCost)).toBe(Number(row.monthlyPayroll) + 7500);
    expect(Number(row.official) + Number(row.cash) + Number(row.unsplit)).toBe(Number(row.monthlyPayroll));

    // Bordro izni olmayan kullanıcı maaş/SGK görmez
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const l2 = (await f2.get('/api/personel')).body;
    expect(JSON.stringify(l2)).not.toMatch(/sgkMonthly|officialSalary|cashSalary|monthlyPayroll/);
  });
});
