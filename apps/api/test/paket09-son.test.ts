/**
 * Paket 09.16–09.21 son tamamlamalar: cari işlemleri (ödeme ve vade durumu ayrı), karşı taraf türleri, ortak hareketleri
 * ve raporu, şube personel ihtiyacı (görev bazlı eksik, mola), personel kartından hesap ve davet. Gerçek PostgreSQL, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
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
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind && !a.informal)!.id;
const branchOf = async (t: T, businessId: string) => (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, businessId, validTo: null } }))!.branchId;

describe('09.16 cari işlemleri ve ödeme durumu', () => {
  it('peşin alış, kısmi ödeme ve gecikmiş kısmi ödeme; ödeme ve vade durumu ayrı; aylık özet', async () => {
    const t = await freshTenant('cari-durum');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const sup = ok(await y.post('/api/cariler').send({ name: 'Deneme Tedarik Ltd', kind: 'SUPPLIER' })).id;
    // Peşin alış: cari bakiyesi sıfır ama işlem ve ödeme geçmişi kalır
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'EXPENSE_PAID', date: core.addDaysIso(today, -3), amount: '1250', category: 'Elektrik', accountId: acc(t, A, 'BANK'), counterpartyId: sup, documentNo: 'P-1', idempotencyKey: key() }));
    // Kısmi ödeme, vade gelmedi
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'EXPENSE_ACCRUED', date: core.addDaysIso(today, -2), dueDate: core.addDaysIso(today, 30), amount: '10000', category: 'Elektrik', counterpartyId: sup, documentNo: 'F-2', waybillNo: 'I-2', idempotencyKey: key() }));
    // Gecikmiş kısmi ödeme (ayrı carı, karışmasın)
    const sup2 = ok(await y.post('/api/cariler').send({ name: 'Gecikme Tedarik', kind: 'SUPPLIER' })).id;
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'EXPENSE_ACCRUED', date: core.addDaysIso(today, -20), dueDate: core.addDaysIso(today, -5), amount: '10000', category: 'Elektrik', counterpartyId: sup2, idempotencyKey: key() }));
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'PAYABLE_PAYMENT', date: core.addDaysIso(today, -10), amount: '3000', accountId: acc(t, A, 'CASH'), counterpartyId: sup2, idempotencyKey: key() }));
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'PAYABLE_PAYMENT', date: core.addDaysIso(today, -1), amount: '4000', accountId: acc(t, A, 'BANK'), counterpartyId: sup, idempotencyKey: key() }));

    const r = ok(await y.get(`/api/cariler/${sup}/islemler`), 200);
    const cash = r.purchases.items.find((i: { invoiceNo: string }) => i.invoiceNo === 'P-1');
    expect(cash).toMatchObject({ total: '1250.00', paid: '1250.00', remaining: '0.00', paymentStatus: 'PAID', dueStatus: 'CLOSED', paymentStatusLabel: 'Ödendi' });
    expect(cash.payments[0]).toMatchObject({ atOnce: true, method: 'Banka', recordedBy: expect.any(String) });
    const part = r.purchases.items.find((i: { invoiceNo: string }) => i.invoiceNo === 'F-2');
    expect(part).toMatchObject({ total: '10000.00', paid: '4000.00', remaining: '6000.00', paymentStatus: 'PARTIAL', dueStatus: 'NOT_DUE', waybillNo: 'I-2', lastPaymentDate: core.addDaysIso(today, -1) });
    expect(part.payments[0]).toMatchObject({ amount: '4000.00', method: 'Banka', account: expect.any(String) });
    expect(r.purchases.payments).toHaveLength(1);
    const list = ok(await y.get('/api/cariler?q=Deneme'), 200);
    expect(list.items[0]).toMatchObject({ payable: '6000.00' });

    const late = ok(await y.get(`/api/cariler/${sup2}/islemler`), 200).purchases.items[0];
    expect(late).toMatchObject({ paymentStatus: 'PARTIAL', dueStatus: 'OVERDUE', overdueDays: 5, remaining: '7000.00', dueStatusLabel: 'Vadesi geçti' });

    const per = ok(await y.get(`/api/cariler/${sup}/donemler`), 200);
    const sum = (k: 'purchases' | 'payments') => per.monthly.reduce((s: number, m: Record<string, string>) => s + Number(m[k]), 0);
    expect(sum('purchases')).toBe(11250);
    expect(sum('payments')).toBe(5250);
    expect(per.yearly.at(-1)).toMatchObject({ payableEnd: '6000.00' });
  });

  it('karşı taraf türleri: iç transfer cari oluşturmaz; kamu kurumu, ortak ve personel kendi türünde', async () => {
    const t = await freshTenant('cari-taraf');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'CASH_SALE', date: today, amount: '5000', accountId: acc(t, A, 'BANK'), idempotencyKey: key() }));
    const before = await t.db.counterparty.count({ where: { tenantId: t.tenantId } });
    ok(await y.post('/api/transferler').send({ fromAccountId: acc(t, A, 'BANK'), toAccountId: acc(t, A, 'CASH'), amount: '800', date: today, purpose: 'Kasa-banka aktarımı', idempotencyKey: key() }));
    expect(await t.db.counterparty.count({ where: { tenantId: t.tenantId } })).toBe(before);
    const sgk = ok(await y.post('/api/cariler').send({ name: 'SGK İl Müdürlüğü', kind: 'SUPPLIER', partyClass: 'PUBLIC' })).id;
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'EXPENSE_PAID', date: today, amount: '900', category: 'Elektrik', accountId: acc(t, A, 'BANK'), counterpartyId: sgk, idempotencyKey: key() }));
    const p = ok(await y.post('/api/ortaklar').send({ businessId: A, name: 'Ortak Deneme' })).id;
    ok(await y.post(`/api/ortaklar/${p}/hareket`).send({ type: 'PARTNER_WITHDRAWAL', date: today, amount: '500', accountId: acc(t, A, 'BANK'), idempotencyKey: key() }));
    const h = ok(await y.get(`/api/hareketler?from=${today}&to=${today}`), 200);
    const types = h.items.map((i: { type: string; party: { type: string } }) => [i.type, i.party.type]);
    expect(types).toEqual(expect.arrayContaining([['EXPENSE', 'PUBLIC'], ['PARTNER_WITHDRAWAL', 'PARTNER'], ['TRANSFER', 'INTERNAL']]));
    expect(h.items.filter((i: { party: { type: string } }) => i.party.type === 'INTERNAL').length).toBeGreaterThan(0);
    // Ortak adı yalnız izinli kullanıcıya
    const f = await login(app, `finans1@${t.slug}.test`);
    const hf = ok(await f.get(`/api/hareketler?from=${today}&to=${today}`), 200);
    const pw = hf.items.find((i: { type: string }) => i.type === 'PARTNER_WITHDRAWAL');
    if (pw) expect(pw.party).toMatchObject({ type: 'PARTNER', name: null });
    expect(JSON.stringify(hf)).not.toContain('Ortak Deneme');
  });
});

describe('09.17 ortak hareketleri', () => {
  it('doğrudan ödeme, ortak adına ödeme, ortaktan giriş ve şirket adına ödeme ayrı; kârlılık bozulmaz; hassas veri', async () => {
    const t = await freshTenant('ortak-hrk');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const B = t.businesses.B;
    const p = ok(await y.post('/api/ortaklar').send({ businessId: A, name: 'Patron Bir' })).id;
    const p2 = ok(await y.post('/api/ortaklar').send({ businessId: B, name: 'Patron Bir' })).id;
    const third = ok(await y.post('/api/cariler').send({ name: 'Okul Ücreti Kurumu', kind: 'SUPPLIER', partyClass: 'OTHER' })).id;
    const sup = ok(await y.post('/api/cariler').send({ name: 'Malzeme Tedarik', kind: 'SUPPLIER' })).id;
    const pl = async () => (await t.db.journalLine.groupBy({ by: ['kind'], where: { tenantId: t.tenantId, kind: { in: ['REVENUE', 'OPEX', 'COGS', 'CONTRA_REVENUE'] } }, _sum: { amount: true } })).map((g) => [g.kind, g._sum.amount?.toString()]);
    const plBefore = await pl();
    const mv = (id: string, body: Record<string, unknown>) => y.post(`/api/ortaklar/${id}/hareket`).send({ date: today, idempotencyKey: key(), ...body });
    ok(await mv(p, { type: 'PARTNER_WITHDRAWAL', amount: '5000', accountId: acc(t, A, 'BANK') }));
    ok(await mv(p, { type: 'PAID_FOR_PARTNER', amount: '2000', accountId: acc(t, A, 'BANK'), counterpartyId: third }));
    ok(await mv(p, { type: 'DIVIDEND_PAYMENT', amount: '1500', accountId: acc(t, A, 'BANK') }));
    ok(await mv(p, { type: 'PARTNER_ADVANCE', amount: '700', accountId: acc(t, A, 'CASH') }));
    ok(await mv(p, { type: 'PARTNER_DEPOSIT', amount: '1000', accountId: acc(t, A, 'BANK') }));
    ok(await mv(p2, { type: 'PARTNER_WITHDRAWAL', amount: '300', accountId: acc(t, B, 'BANK') }));
    // Nakit/gider dışı hareketlerde kasa/banka değişmez; faaliyet sonucu değişmez
    expect(await pl()).toEqual(plBefore);
    // Ortağın şirket adına ödemesi: tedarikçi borcunu kapatır, kasa değişmez; gider olarak seçilirse tek kez gider
    ok(await y.post('/api/hareketler').send({ businessId: A, type: 'EXPENSE_ACCRUED', date: today, amount: '400', category: 'Elektrik', counterpartyId: sup, idempotencyKey: key() }));
    ok(await mv(p, { type: 'PARTNER_PAID_FOR_COMPANY', amount: '400', target: 'PAYABLE', counterpartyId: sup }));
    const cari = ok(await y.get(`/api/cariler/${sup}/islemler`), 200).purchases.items[0];
    expect(cari).toMatchObject({ paymentStatus: 'PAID' });
    ok(await mv(p, { type: 'PARTNER_PAID_FOR_COMPANY', amount: '300', target: 'EXPENSE', category: 'Elektrik' }));
    expect((await mv(p, { type: 'PARTNER_PAID_FOR_COMPANY', amount: '300', target: 'EXPENSE', category: 'Elektrik', accountId: acc(t, A, 'BANK') })).status).toBe(422);
    expect((await mv(p, { type: 'PARTNER_WITHDRAWAL', amount: '1', accountId: acc(t, A, 'BANK'), target: 'EXPENSE', category: 'Elektrik' })).status).toBe(422);

    const rep = ok(await y.get(`/api/ortaklar/rapor?from=${core.addDaysIso(today, -1)}&to=${today}&grain=day`), 200);
    expect(rep.totals).toMatchObject({ toPartnerDirect: '7500.00', onBehalfThirdParty: '2000.00', totalOut: '9500.00', fromPartner: '1000.00', netCashOut: '8500.00', expenseRecognized: '300.00' });
    const ra = rep.rows.find((r: { partnerId: string }) => r.partnerId === p);
    expect(ra).toMatchObject({ toPartnerDirect: '7200.00', business: expect.any(String) });
    expect(ra.series[0].period).toBe(today);
    expect(rep.rows.find((r: { partnerId: string }) => r.partnerId === p2)).toMatchObject({ toPartnerDirect: '300.00' });
    const card = ok(await y.get(`/api/ortaklar/${p}`), 200);
    expect(card.byType.map((x: { type: string }) => x.type)).toEqual(expect.arrayContaining(['PAID_FOR_PARTNER', 'PARTNER_PAID_FOR_COMPANY', 'DIVIDEND_PAYMENT']));
    expect(card.moves.find((m: { type: string }) => m.type === 'PAID_FOR_PARTNER')).toMatchObject({ flow: 'OUT_THIRD_PARTY', counterparty: 'Okul Ücreti Kurumu' });
    const oz = ok(await y.get(`/api/ortaklar/ozet?from=${today}&to=${today}`), 200);
    expect(oz).toMatchObject({ paidToPartners: '9500.00', receivedFromPartners: '1000.00', netCashOut: '8500.00' });
    expect(JSON.stringify(oz)).not.toContain('Patron Bir');
    // Ters kayıt düşülür
    const j = await t.db.journal.findFirstOrThrow({ where: { tenantId: t.tenantId, partnerId: p2 } });
    ok(await y.post(`/api/hareketler/${j.id}/ters-kayit`).send({ reason: 'Yanlış giriş deneme' }));
    expect(ok(await y.get(`/api/ortaklar/ozet?from=${today}&to=${today}`), 200).paidToPartners).toBe('9200.00');
    // Hassas: finans çalışanı ve patron erişemez
    for (const u of [`finans1@${t.slug}.test`, `patron@${t.slug}.test`]) {
      const a = await login(app, u);
      for (const url of [`/api/ortaklar/rapor?from=${today}&to=${today}`, `/api/ortaklar/ozet?from=${today}&to=${today}`, `/api/ortaklar/${p}`]) {
        const r = await a.get(url);
        expect(r.status, `${u} ${url}`).toBe(403);
        expect(JSON.stringify(r.body)).not.toContain('Patron Bir');
      }
    }
  });
});

describe('09.18 personel ihtiyacı ve 09.19 karttan hesap', () => {
  async function setup(label: string) {
    const t = await freshTenant(label);
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const br = await branchOf(t, A);
    const roles = ok(await y.get('/api/personel/gorevler'), 200).items as { id: string; name: string }[];
    const role = (n: string) => roles.find((r) => r.name === n)!.id;
    const mkEmp = async (name: string, jobRole: string) => {
      const id = ok(await y.post('/api/personel').send({ businessId: A, branchId: br, fullName: name, title: 'Personel', monthlySalary: '30000.00', startDate: '2026-01-01' })).id as string;
      ok(await y.put(`/api/personel/${id}/kart`).send({ jobRoleId: role(jobRole) }), 200);
      return id;
    };
    return { t, y, A, br, role, mkEmp };
  }

  it('görev bazlı eksik, fazla ve mola kaynaklı eksik; kişi iki görevi karşılamaz; tanım yoksa uyarı yok', async () => {
    const { t, y, br, role, mkEmp } = await setup('ihtiyac');
    const PW = 'Ihtiyac-Sube-2026!';
    const email = `mgr-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Şube Müdürü', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_manager'], scopes: [{ branchId: br }] }));
    const m = request.agent(app.getHttpServer());
    ok(await m.post('/api/auth/giris').send({ email, password: PW }), 200);
    const ws = core.addDaysIso(core.weekStartOf(today), 7);
    const sat = core.addDaysIso(ws, 5);
    const mon = ws;
    const b1 = await mkEmp('Barista Bir', 'Barista');
    const b2 = await mkEmp('Barista İki', 'Barista');
    const g1 = await mkEmp('Garson Bir', 'Garson');
    const k1 = await mkEmp('Kasiyer Bir', 'Kasiyer');
    // Tanım yokken uyarı yok
    const p0 = ok(await m.get(`/api/sube/program?hafta=${ws}`), 200);
    expect(p0.coverage.defined).toBe(false);
    expect(p0.coverage.days.every((d: { shortages: unknown[] }) => d.shortages.length === 0)).toBe(true);
    const kn0 = ok(await y.get(`/api/personel/kim-nerede?tarih=${sat}&branchId=${br}`), 200);
    expect(kn0.byBranch[0]).toMatchObject({ needsDefined: false, understaffed: false, missingToday: null });
    // İhtiyaç: Cumartesi 16:00–00:00 3 barista, 1 garson; hafta içi 08–16 1 kasiyer
    ok(await m.post('/api/sube/program/ihtiyac').send({ scope: 'DOW', weekday: 6, jobRoleId: role('Barista'), start: '16:00', end: '00:00', count: 3 }), 200);
    ok(await m.post('/api/sube/program/ihtiyac').send({ scope: 'DOW', weekday: 6, jobRoleId: role('Garson'), start: '16:00', end: '00:00', count: 1 }), 200);
    ok(await m.post('/api/sube/program/ihtiyac').send({ scope: 'WEEKDAY', jobRoleId: role('Kasiyer'), start: '08:00', end: '16:00', count: 1 }), 200);
    expect((await m.post('/api/sube/program/ihtiyac').send({ scope: 'DOW', jobRoleId: role('Barista'), start: '16:00', end: '00:00', count: 1 })).status).toBe(422);
    // 2 barista + garson (barista sayılmaz) + kasiyer molası 12:00–12:30
    ok(await m.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [b1, b2], dates: [sat], start: '16:00', end: '00:00', jobRoleId: role('Barista') }));
    ok(await m.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [g1], dates: [sat], start: '16:00', end: '00:00', jobRoleId: role('Garson') }));
    ok(await m.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [k1], dates: [mon], start: '08:00', end: '16:00', breakMinutes: 30, breakStart: '12:00', jobRoleId: role('Kasiyer') }));
    expect((await m.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [k1], dates: [core.addDaysIso(ws, 1)], start: '08:00', end: '16:00', breakMinutes: 30, breakStart: '15:45', jobRoleId: role('Kasiyer') })).status).toBe(422);
    const p = ok(await m.get(`/api/sube/program?hafta=${ws}`), 200);
    expect(p.coverage.defined).toBe(true);
    const dSat = p.coverage.days.find((d: { date: string }) => d.date === sat);
    expect(dSat.scope).toBe('DOW');
    expect(dSat.shortages).toEqual([expect.objectContaining({ jobRole: 'Barista', start: '16:00', end: '24:00', need: 3, planned: 2, gap: 1, status: 'SHORT' })]);
    expect(dSat.missingTotal).toBe(1);
    const dMon = p.coverage.days.find((d: { date: string }) => d.date === mon);
    expect(dMon.shortages).toEqual([expect.objectContaining({ jobRole: 'Kasiyer', start: '12:00', end: '12:30', breakCaused: true, status: 'UNPLANNED' })]);
    // Salı: kasiyer ihtiyacı var, kimse planlanmadı
    expect(p.coverage.days.find((d: { date: string }) => d.date === core.addDaysIso(ws, 1)).unplanned[0]).toMatchObject({ jobRole: 'Kasiyer', start: '08:00', end: '16:00' });
    // Fazla planlama
    const g2 = await mkEmp('Garson İki', 'Garson');
    ok(await m.post('/api/sube/program/ata').send({ weekStart: ws, employeeIds: [g2], dates: [sat], start: '16:00', end: '00:00', jobRoleId: role('Garson') }));
    const p2 = ok(await m.get(`/api/sube/program?hafta=${ws}`), 200);
    expect(p2.coverage.days.find((d: { date: string }) => d.date === sat).overstaffed[0]).toMatchObject({ jobRole: 'Garson', planned: 2, need: 1 });
    // Merkez Kim Nerede: ihtiyaca göre eksik
    const kn = ok(await y.get(`/api/personel/kim-nerede?tarih=${sat}&saat=18:00&branchId=${br}`), 200);
    expect(kn.byBranch[0]).toMatchObject({ needsDefined: true, missingToday: 1, missingNow: 1, understaffed: true });
    // Merkez ihtiyaç listesi; personel ihtiyaç tanımlayamaz
    expect(ok(await y.get(`/api/personel/ihtiyac?branchId=${br}`), 200).items).toHaveLength(3);
  });

  it('personel kartından hesap ve davet; mükerrer hesap yok; yetki yükseltme yok', async () => {
    const { t, y, br, mkEmp } = await setup('kart-hesap');
    const e = await mkEmp('Hesap Deneme', 'Barista');
    const email = `kart-${t.slug}@sube.test`;
    // Şube personeline merkez izni verilemez
    expect((await y.post(`/api/personel/${e}/kullanici`).send({ email, role: 'BRANCH_STAFF', permissions: ['approve'] })).status).toBe(422);
    const r = ok(await y.post(`/api/personel/${e}/kullanici`).send({ email, role: 'BRANCH_STAFF', branchManager: true }));
    expect(r.invite.path).toMatch(/^\/davet\/[A-Za-z0-9_-]{40,}$/);
    const emp = await t.db.employee.findUniqueOrThrow({ where: { id: e } });
    expect(emp.userId).toBe(r.userId);
    const u = await t.db.user.findUniqueOrThrow({ where: { id: r.userId } });
    expect(u.permissions).toEqual(['branch_manager']);
    expect(await t.db.userScope.findMany({ where: { userId: r.userId } })).toEqual([expect.objectContaining({ branchId: br, businessId: null })]);
    // Belirteç saklanmaz (yalnız özet)
    expect(JSON.stringify(await t.db.userInvite.findMany({ where: { userId: r.userId } }))).not.toContain(r.invite.path.split('/').pop());
    // Mükerrer: aynı kart ikinci kez, aynı e-posta başka kartta
    expect((await y.post(`/api/personel/${e}/kullanici`).send({ email: `x-${email}`, role: 'BRANCH_STAFF' })).body.code).toBe('CARD_HAS_USER');
    const e2 = await mkEmp('Hesap İki', 'Garson');
    expect((await y.post(`/api/personel/${e2}/kullanici`).send({ email, role: 'BRANCH_STAFF' })).body.code).toBe('EMAIL_TAKEN');
    // Davetle parola belirleme; tek kullanımlık
    const tok = r.invite.path.split('/').pop();
    const anon = request.agent(app.getHttpServer());
    expect(ok(await anon.get(`/api/auth/davet/${tok}`), 200)).toEqual({ name: 'Hesap Deneme' });
    expect((await anon.post(`/api/auth/davet/${tok}`).send({ password: 'kisa' })).status).toBe(400);
    ok(await anon.post(`/api/auth/davet/${tok}`).send({ password: 'Davet-Parola-2026!' }), 200);
    expect((await anon.post(`/api/auth/davet/${tok}`).send({ password: 'Davet-Parola-2026!' })).status).toBe(401);
    expect((await anon.get(`/api/auth/davet/${tok}`)).status).toBe(404);
    const m = request.agent(app.getHttpServer());
    const lg = ok(await m.post('/api/auth/giris').send({ email, password: 'Davet-Parola-2026!' }), 200);
    expect(lg.home).toBe('/sube');
    // Yetki yükseltme: şube yöneticisi ve finans çalışanı hesap açamaz, kullanıcı yönetemez
    const f = await login(app, `finans1@${t.slug}.test`);
    for (const a of [m, f]) {
      expect((await a.post(`/api/personel/${e2}/kullanici`).send({ email: `y-${email}`, role: 'CENTER_ADMIN' })).status).toBe(403);
      expect((await a.post('/api/kullanicilar').send({ email: `z-${email}`, name: 'Zz', role: 'CENTER_ADMIN', password: 'Uzun-Parola-2026!' })).status).toBe(403);
    }
    // Yeniden davet eskiyi geçersiz kılar
    const again = ok(await y.post(`/api/personel/${e}/davet`));
    const old = await t.db.userInvite.count({ where: { userId: r.userId, revokedAt: null, usedAt: null } });
    expect(old).toBe(1);
    expect(again.invite.path).not.toBe(r.invite.path);
  });
});
