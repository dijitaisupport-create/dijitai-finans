/**
 * Takip geliştirmeleri: masraf başlıkları, fatura hatırlatma ve aşırı artış uyarısı, maaşın resmî/elden kısmı ve SGK,
 * şube bazında personel maliyeti, fatura/irsaliye numarası ve cari özeti, kasa defterinde bugün özeti.
 * Gerçek PostgreSQL + HTTP API; tüm veriler sentetiktir.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as core from '@dijitai-finans/core';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
type Agent = Awaited<ReturnType<typeof login>>;
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind && !a.informal)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
async function cat(a: Agent, name: string) {
  const items = (await a.get('/api/gider-kalemleri')).body.items as { id: string; name: string; cashGroup: string }[];
  return items.find((c) => c.name === name)!;
}
const today = core.todayInTz();
const thisMonth = today.slice(0, 7);
const lastMonth = core.addMonths(thisMonth, -1);

describe('Masraf başlıkları ve fatura takibi', () => {
  it('giderler başlığa göre toplanır (SGK ve vergi, tadilat-temizlik ayrı); bu ay / geçen ay aynı ölçüyle; firma-şube kırılımı', async () => {
    const t = await freshTenant('baslik');
    const a = await login(app, `yonetici@${t.slug}.test`);
    expect((await cat(a, 'SGK primi (işveren)')).cashGroup).toBe('SGK_TAX');
    expect((await cat(a, 'Temizlik')).cashGroup).toBe('REPAIR');
    expect((await cat(a, 'POS komisyonu')).cashGroup).toBe('POS_FEE');
    const br = branchId(t, 'KF-01');
    const post = (category: string, date: string, amount: string) =>
      a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, branchId: br, date, amount, category, accountId: acc(t, t.businesses.A, 'BANK') });
    for (const [c, d, v] of [
      ['SGK primi (işveren)', '2026-11-10', '12000'], ['SGK primi (işveren)', '2026-12-10', '15000'],
      ['Temizlik', '2026-11-05', '400'], ['Elektrik', '2026-12-02', '3000'],
    ] as const) expect((await post(c, d, v)).status).toBe(201);
    const r = await a.get(`/api/masraf-basliklari?month=2026-12&today=2026-12-16&businessId=${t.businesses.A}`);
    expect(r.status).toBe(200);
    const h = (k: string) => r.body.heads.find((x: { key: string }) => x.key === k);
    expect(h('SGK_TAX')).toMatchObject({ label: 'SGK ve vergi', current: '15000.00', previous: '12000.00', difference: '3000.00', percent: '25.0' });
    expect(h('REPAIR')).toMatchObject({ current: '0.00', previous: '400.00', previousFull: '400.00' });
    expect(h('BILL')).toMatchObject({ current: '3000.00', previous: '0.00', percent: null });
    expect(h('SGK_TAX').units).toEqual([expect.objectContaining({ businessId: t.businesses.A, branchId: br, current: '15000.00' })]);
    expect(r.body.total).toMatchObject({ current: '18000.00', previous: '12400.00' });
    expect((await a.get('/api/masraf-basliklari?month=2099-01')).status).toBe(422);
    // Patron genel uçlara erişemez
    const boss = await login(app, `patron@${t.slug}.test`);
    expect((await boss.get('/api/masraf-basliklari')).status).toBe(403);
  });

  it('fatura takvimi: önceki fatura, aşırı artış işareti; kontrol listesinde aşırı artış ve yaklaşan fatura uyarısı', async () => {
    const t = await freshTenant('faturatakip');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const elek = await cat(a, 'Elektrik');
    const card = (await a.post('/api/masraf-kartlari').send({ name: 'Kafe elektrik', businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), categoryId: elek.id, dueDay: 1, amountMode: 'ESTIMATED', startMonth: '2026-10' })).body.id;
    const rec = (period: string, date: string, amount: string, documentNo?: string) =>
      a.post(`/api/masraf-kartlari/${card}/kaydet`).send({ period, date, amount, mode: 'PAID', accountId: acc(t, t.businesses.A, 'BANK'), idempotencyKey: key(), documentNo });
    expect((await rec(lastMonth, `${lastMonth}-02`, '1000')).status).toBe(201);
    const j = await rec(thisMonth, `${thisMonth}-01`, '1400', 'EL-2026-77');
    expect(j.status).toBe(201);
    const cal = (await a.get(`/api/masraf-kartlari/takvim?month=${thisMonth}`)).body;
    const item = cal.items.find((i: { card: { id: string } }) => i.card.id === card);
    expect(item).toMatchObject({ previous: { period: lastMonth, amount: '1000.00' }, changePct: '40.0', priceJump: true });
    expect(item.card.head).toBe('BILL');
    expect(cal.totals.priceJumps).toBe(1);
    const detail = (await a.get(`/api/hareketler/${j.body.id}`)).body;
    expect(detail.documentNo).toBe('EL-2026-77');

    // Vadesi 3 gün içinde olan girilmemiş fatura (bugünden sonraki bir gün vadeli kart)
    const due = core.addDays(today, 2);
    if (due.slice(0, 7) === thisMonth) {
      await a.post('/api/masraf-kartlari').send({ name: 'Kafe su', businessId: t.businesses.A, categoryId: (await cat(a, 'Su')).id, dueDay: Number(due.slice(8)), amountMode: 'ESTIMATED', amount: '500', startMonth: '2026-10' });
    }
    const q = (await a.get('/api/mutabakat/kuyruk')).body;
    expect(q.checks.some((c: { kind: string; title: string }) => c.kind === 'EXPENSE_PRICE_JUMP' && c.title.includes('Kafe elektrik') && c.title.includes('%40'))).toBe(true);
    if (due.slice(0, 7) === thisMonth) expect(q.checks.some((c: { kind: string; title: string }) => c.kind === 'EXPENSE_DUE_SOON' && c.title.includes('Kafe su'))).toBe(true);
  });
});

describe('Personel: resmî/elden maaş, SGK ve şube maliyeti', () => {
  it('elden kısım kasadan, resmî kısım bankadan tek kayıtla düşer; şube özeti doğru; tutarsız girişler reddedilir', async () => {
    const t = await freshTenant('maasbolme');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = branchId(t, 'KF-01');
    expect((await y.post('/api/personel').send({ businessId: t.businesses.A, branchId: br, fullName: 'Hatalı Kart (sentetik)', title: 'Barista', monthlySalary: '20000', cashSalary: '25000' })).body.code).toBe('CASH_SALARY');
    const id = (await y.post('/api/personel').send({ businessId: t.businesses.A, branchId: br, fullName: 'Deneme Personel (sentetik)', title: 'Barista', monthlySalary: '30000', cashSalary: '10000', sgkMonthly: '8500' })).body.id;
    const id2 = (await y.post('/api/personel').send({ businessId: t.businesses.A, branchId: br, fullName: 'İkinci Personel (sentetik)', title: 'Kasiyer', monthlySalary: '25000' })).body.id;
    const kasa = acc(t, t.businesses.A, 'CASH');
    const bank = acc(t, t.businesses.A, 'BANK');
    // Elden kısım net tutardan büyük olamaz; elden kısım için kasa gerekir
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAmount: '31000', cashAccountId: kasa, idempotencyKey: key() })).body.code).toBe('CASH_EXCEEDS_NET');
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAmount: '10000', idempotencyKey: key() })).body.code).toBe('CASH_ACCOUNT_REQUIRED');
    expect((await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAccountId: bank, cashAmount: '10000', idempotencyKey: key() })).body.code).toBe('ACCOUNT_KIND');
    const pay = await y.post(`/api/personel/${id}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bank, cashAccountId: kasa, idempotencyKey: key() });
    expect(pay.status).toBe(201);
    const lines = await t.db.journalLine.findMany({ where: { journalId: pay.body.id } });
    const sumOf = (pred: (l: (typeof lines)[number]) => boolean) => lines.filter(pred).reduce((s, l) => s + Number(l.amount), 0);
    expect(sumOf((l) => l.kind === 'OPEX')).toBe(30000);
    expect(sumOf((l) => l.moneyAccountId === bank)).toBe(-20000);
    expect(sumOf((l) => l.moneyAccountId === kasa)).toBe(-10000);
    const j = await t.db.journal.findUniqueOrThrow({ where: { id: pay.body.id } });
    expect(j.memo).toContain('resmî 20000.00, elden 10000.00');
    // Kasa defterinde elden kısım maaş olarak görünür (transfer değil)
    const book = (await y.get(`/api/kasa-defteri?accountId=${kasa}&month=2026-11&today=2026-12-16`)).body;
    expect(book.current.groups.find((g: { key: string }) => g.key === 'PAYROLL')).toMatchObject({ total: '10000.00' });
    expect(book.current.groups.some((g: { key: string }) => g.key === 'TRANSFER_OUT')).toBe(false);
    expect(book.current.expense).toBe('10000.00');

    const list = (await y.get(`/api/personel?month=2026-11&businessId=${t.businesses.A}`)).body;
    expect(list.items.find((e: { id: string }) => e.id === id)).toMatchObject({ monthlySalary: '30000.00', cashSalary: '10000.00', officialSalary: '20000.00', sgkMonthly: '8500.00' });
    const unit = list.byBranch.find((b: { branchId: string | null }) => b.branchId === br);
    // Şubede sentetik veriden gelen personel de var: toplamlar kartlardan türetilir
    const inUnit = list.items.filter((e: { branchId: string | null; active: boolean }) => e.branchId === br && e.active) as { monthlySalary: string }[];
    const payroll = inUnit.reduce((s2, e) => s2 + Number(e.monthlySalary), 0);
    expect(unit.headcount).toBe(inUnit.length);
    expect(unit).toMatchObject({ monthlyPayroll: payroll.toFixed(2), official: (payroll - 10000).toFixed(2), cash: '10000.00', sgk: '8500.00', sgkMissing: inUnit.length - 1, totalCost: (payroll + 8500).toFixed(2), paidThisMonth: '30000.00' });
    expect(id2).toBeTruthy();
    // Bordro izni olmayan finans çalışanı tutar görmez
    const fin = await login(app, `finans2@${t.slug}.test`);
    const fl = (await fin.get('/api/personel?month=2026-11')).body;
    if (fl.byBranch?.length) expect(fl.byBranch[0].monthlyPayroll).toBeUndefined();
    expect(JSON.stringify(fl)).not.toContain('8500.00');
  });
});

describe('Cari: alınan, ödenen, fatura ve irsaliye numarası', () => {
  it('vadeli malzeme alımı irsaliye numarasıyla cariye borç yazar; ödeme sonrası cari özeti bu ay alınan ve ödeneni gösterir', async () => {
    const t = await freshTenant('caritakip');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const supp = (await a.post('/api/cariler').send({ name: 'Örnek Toptancı (sentetik)', kind: 'SUPPLIER' })).body.id;
    const base = { businessId: t.businesses.A, branchId: branchId(t, 'KF-01') };
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'CASH_SALE', date: today, amount: '10', accountId: acc(t, t.businesses.A, 'CASH'), documentNo: 'X' })).status).toBe(400);
    const buy = await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'COST_ACCRUED', date: today, amount: '4800', category: 'Kafe malzeme maliyeti', counterpartyId: supp, dueDate: core.addDays(today, 30), documentNo: 'TPT-1001', waybillNo: 'IRS-55' });
    expect(buy.status).toBe(201);
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'PAYABLE_PAYMENT', date: today, amount: '3000', accountId: acc(t, t.businesses.A, 'BANK'), counterpartyId: supp })).status).toBe(201);
    const d = (await a.get(`/api/cariler/${supp}`)).body;
    expect(d.activity).toMatchObject({ month: thisMonth, purchased: { current: '4800.00' }, paid: { current: '3000.00' } });
    expect(d.statement.find((r: { journalId: string }) => r.journalId === buy.body.id)).toMatchObject({ documentNo: 'TPT-1001', waybillNo: 'IRS-55' });
    expect(d.payable.open).toBe('1800.00');
    expect(Array.isArray(d.invoices)).toBe(true);
    // Fatura numarası kayıttan sonra değiştirilemez (değişmezlik tetikleyicisi)
    await expect(t.db.journal.update({ where: { id: buy.body.id }, data: { documentNo: 'DEGISTI' } })).rejects.toThrow();
  });
});

describe('Kasa defteri: bugün özeti', () => {
  it('bugün gelen, masraf ve diğer çıkış ayrı; ay toplamıyla tutarlı', async () => {
    const t = await freshTenant('bugun');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const kasa = acc(t, t.businesses.A, 'CASH');
    const base = { businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), date: today, accountId: kasa };
    await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'CASH_SALE', amount: '2000' });
    await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'EXPENSE_PAID', amount: '300', category: 'Temizlik' });
    await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'OWNER_DRAW', amount: '500' });
    const book = (await a.get(`/api/kasa-defteri?accountId=${kasa}`)).body;
    expect(book.todaySummary).toMatchObject({ inflow: '2000.00', outflow: '800.00', expense: '300.00' });
    expect(Number(book.current.expense)).toBeGreaterThanOrEqual(300);
    const past = (await a.get(`/api/kasa-defteri?accountId=${kasa}&month=2026-10`)).body;
    expect(past.todaySummary).toBeNull();
  });
});
