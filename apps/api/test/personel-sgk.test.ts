/**
 * Personel ve SGK: bordro ayrıntısı, işveren maliyeti, ciro oranı, maaş geçmişi, SGK tahakkuk/ödeme/kalan,
 * elden teslim uygunluk ve inceleme. Mevzuat oranı kullanılmaz; tutarlar elle girilir. Gerçek PostgreSQL + HTTP API.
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
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind)!.id;
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const PDF = Buffer.from('%PDF-1.4\n% sentetik teslim tutanağı\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n');

describe('Personel ve SGK', () => {
  it('bordro ayrıntısı, işveren maliyeti, ciro oranı ve maaş geçmişi; bordro izni olmayan görmez', async () => {
    const t = await freshTenant('bordro');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    // Pilot verisinde başka personel yok sayılır: yeni şube satırını izole etmek için B işletmesinin şubesiz merkezi kullanılır
    const B = t.businesses.B;
    expect((await y.post('/api/personel').send({ businessId: B, fullName: 'Brüt Kişi (sentetik)', title: 'Muhasebe', monthlySalary: '30000', grossSalary: '25000' })).body.code).toBe('GROSS_BELOW_NET');
    const e = await y.post('/api/personel').send({ businessId: B, fullName: 'Brüt Kişi (sentetik)', title: 'Muhasebe', monthlySalary: '30000', officialSalary: '22000', grossSalary: '40000', bonusMonthly: '2000', mealAllowance: '3000', transportAllowance: '1000', sgkEmployee: '5600', sgkMonthly: '8000', payChannel: 'MIXED', startDate: '2026-10-01' });
    expect(e.status).toBe(201);
    const id = e.body.id;
    // Merkez satırına ciro (aynı ay): 108.000 net satış → maliyet 54.000 = %50
    expect((await y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'CASH_SALE', businessId: B, branchId: null, allocation: 'CENTER', date: '2026-11-15', amount: '108000', accountId: acc(t, B, 'CASH') })).status).toBe(201);
    const list = (await y.get(`/api/personel?month=2026-11&businessId=${B}`)).body;
    const me = list.items.find((x: { id: string }) => x.id === id);
    expect(me).toMatchObject({ grossSalary: '40000.00', bonusMonthly: '2000.00', mealAllowance: '3000.00', transportAllowance: '1000.00', sgkEmployee: '5600.00', sgkMonthly: '8000.00', payChannel: 'MIXED', employerCost: '54000.00' });
    const row = list.byBranch.find((b: { businessId: string; branchId: string | null }) => b.businessId === B && b.branchId === null);
    const others = row.headcount - 1;
    if (others === 0) {
      expect(row).toMatchObject({ gross: '40000.00', bonus: '2000.00', meal: '3000.00', transport: '1000.00', sgkEmployee: '5600.00', sgk: '8000.00', totalCost: '54000.00', revenue: '108000.00', costToRevenuePct: '50.0', revenuePerEmployee: '108000.00' });
    } else {
      expect(Number(row.revenue)).toBe(108000);
      expect(row.costToRevenuePct).toBe(((Number(row.totalCost) / 108000) * 100).toFixed(1));
    }

    // Maaş değişikliği geçmişe yazılır; ilgisiz alan (unvan) geçmiş oluşturmaz
    expect((await y.put(`/api/personel/${id}`).send({ title: 'Muhasebe sorumlusu' })).status).toBe(200);
    expect((await y.put(`/api/personel/${id}`).send({ monthlySalary: '33000', grossSalary: '44000', effectiveFrom: '2026-12-01', changeReason: 'Yıllık artış' })).status).toBe(200);
    const h = (await y.get(`/api/personel/${id}/maas-gecmisi`)).body.items;
    expect(h).toHaveLength(2);
    expect(h[0]).toMatchObject({ effectiveFrom: '2026-12-01', monthlySalary: '33000.00', grossSalary: '44000.00', reason: 'Yıllık artış' });
    expect(h[1]).toMatchObject({ effectiveFrom: '2026-10-01', monthlySalary: '30000.00', reason: 'İşe giriş' });

    // Bordro izni olmayan: maaş, geçmiş, SGK ve elden teslim kapalı; ciro/çalışan başına ciro açık
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const l2 = (await f2.get('/api/personel')).body;
    expect(JSON.stringify(l2)).not.toMatch(/grossSalary|employerCost|sgkEmployee|costToRevenuePct|monthlyPayroll/);
    expect((await f2.get(`/api/personel/${id}/maas-gecmisi`)).status).toBe(403);
    expect((await f2.get('/api/personel/sgk')).status).toBe(403);
    expect((await f2.get('/api/personel/elden-teslimler')).status).toBe(403);
    void A;
  });

  it('SGK tahakkuk, kısmi kurum ödemesi ve kalan; aynı dönem ikinci kez tahakkuk edilemez', async () => {
    const t = await freshTenant('sgk');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const body = { businessId: A, period: '2026-11', employeeShare: '14000', employerShare: '20000', date: '2026-11-30', dueDate: '2026-12-26', idempotencyKey: key() };
    const r = await y.post('/api/personel/sgk-tahakkuk').send(body);
    expect(r.status).toBe(201);
    // Aynı istek tekrarı yeni kayıt açmaz; farklı istekle aynı dönem reddedilir
    expect((await y.post('/api/personel/sgk-tahakkuk').send(body)).body.id).toBe(r.body.id);
    const dup = await y.post('/api/personel/sgk-tahakkuk').send({ ...body, idempotencyKey: key() });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toContain('zaten girildi');
    // Gider: işçi ve işveren payı ayrı kalem, toplam bir kez
    const j = (await y.get(`/api/hareketler/${r.body.id}`)).body;
    const opex = (j.lines as { kind: string; amount: string; category: string }[]).filter((l) => l.kind === 'OPEX').map((l) => [l.category, l.amount]).sort();
    expect(opex).toEqual([['SGK işveren primi', '20000.00'], ['SGK işçi payı', '14000.00']]);

    let s = (await y.get('/api/personel/sgk?month=2026-11')).body;
    let row = s.items.find((x: { businessId: string }) => x.businessId === A);
    expect(row.period).toMatchObject({ employeeShare: '14000.00', employerShare: '20000.00', accrued: '34000.00', paid: '0.00', remaining: '34000.00' });
    // Kurum ödemesi cari üzerinden (kısmi)
    expect((await y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'PAYABLE_PAYMENT', businessId: A, date: '2026-12-10', amount: '20000', accountId: acc(t, A, 'BANK'), counterpartyId: s.counterpartyId })).status).toBe(201);
    s = (await y.get('/api/personel/sgk?month=2026-11')).body;
    row = s.items.find((x: { businessId: string }) => x.businessId === A);
    expect(row.period).toMatchObject({ accrued: '34000.00', paid: '20000.00', remaining: '14000.00' });
    expect(s.totals.remaining).toBe('14000.00');
    // Başka işletmenin SGK borcu ayrı
    expect(s.items.find((x: { businessId: string }) => x.businessId === t.businesses.B).remainingTotal).toBe('0.00');
    // Tutar sıfır olamaz, tarih kuralı
    expect((await y.post('/api/personel/sgk-tahakkuk').send({ ...body, period: '2026-10', employeeShare: '0', employerShare: '0', date: '2026-10-31', idempotencyKey: key() })).status).toBeGreaterThanOrEqual(400);
  });

  it('elden teslim: belge ve tutar kontrolü, yetkili inceleme; onay izni olmayan inceleyemez', async () => {
    const t = await freshTenant('elden');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const br = branchOf(t, 'KF-01');
    const e = (await y.post('/api/personel').send({ businessId: A, branchId: br, fullName: 'Elden Kişi (sentetik)', title: 'Garson', monthlySalary: '30000', officialSalary: '22000', payChannel: 'MIXED' })).body.id;
    const pay = await y.post(`/api/personel/${e}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: acc(t, A, 'BANK'), cashAmount: '8000', cashAccountId: acc(t, A, 'CASH'), idempotencyKey: key() });
    expect(pay.status).toBe(201);
    let l = (await y.get('/api/personel/elden-teslimler?month=2026-11')).body;
    let it1 = l.items.find((x: { journalId: string }) => x.journalId === pay.body.id);
    expect(it1).toMatchObject({ amount: '8000.00', hasDocument: false, review: null });
    expect(it1.issues).toEqual(['Teslim belgesi (imzalı tutanak veya dekont) eklenmemiş']);
    // Belge eklenince uygun
    expect((await y.post('/api/belgeler').field('journalId', pay.body.id).field('kind', 'RECEIPT').attach('file', PDF, 'teslim-tutanagi.pdf')).status).toBe(201);
    l = (await y.get('/api/personel/elden-teslimler?month=2026-11')).body;
    it1 = l.items.find((x: { journalId: string }) => x.journalId === pay.body.id);
    expect(it1.issues).toEqual([]);
    // İnceleme: gerekçe zorunlu; finans çalışanı (onay izni yok) inceleyemez
    expect((await y.post(`/api/personel/elden-teslimler/${pay.body.id}/inceleme`).send({ status: 'APPROVED', note: '' })).status).toBe(400);
    const f1 = await login(app, `finans1@${t.slug}.test`);
    expect((await f1.post(`/api/personel/elden-teslimler/${pay.body.id}/inceleme`).send({ status: 'APPROVED', note: 'Uygun' })).status).toBe(403);
    expect((await y.post(`/api/personel/elden-teslimler/${pay.body.id}/inceleme`).send({ status: 'APPROVED', note: 'İmzalı tutanak kontrol edildi' })).status).toBe(200);
    l = (await y.get('/api/personel/elden-teslimler?month=2026-11')).body;
    expect(l.items.find((x: { journalId: string }) => x.journalId === pay.body.id).review).toMatchObject({ status: 'APPROVED', note: 'İmzalı tutanak kontrol edildi' });
    expect(l.summary).toMatchObject({ count: 1, amount: '8000.00', withIssues: 0, unreviewed: 0 });
    // Elden kısmı olmayan kayıt incelenemez
    const e2 = (await y.post('/api/personel').send({ businessId: A, branchId: br, fullName: 'Banka Kişi (sentetik)', title: 'Garson', monthlySalary: '25000', payChannel: 'BANK' })).body.id;
    const p2 = await y.post(`/api/personel/${e2}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: acc(t, A, 'BANK'), idempotencyKey: key() });
    expect((await y.post(`/api/personel/elden-teslimler/${p2.body.id}/inceleme`).send({ status: 'APPROVED', note: 'Deneme' })).status).toBe(422);
  });
});
