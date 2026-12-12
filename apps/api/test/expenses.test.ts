/**
 * Yönetilen gider kalemleri ve masraf kartları — gerçek PostgreSQL + HTTP API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { todayInTz } from '@dijitai-finans/core';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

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
const BANK_A = 'Merkez Kafe Banka (TL)';

async function cat(a: Awaited<ReturnType<typeof login>>, name: string): Promise<string> {
  return (await a.get('/api/gider-kalemleri')).body.items.find((c: { name: string }) => c.name === name).id;
}

describe('Gider kalemleri (yönetilen liste)', () => {
  it('listede olmayan kalemle hareket girilmez; ad farkı kanonik ada çevrilir; tür uyuşmazlığı reddedilir', async () => {
    const t = await freshTenant('kalem');
    const a = await login(app, `finans1@${t.slug}.test`);
    const base = { idempotencyKey: key(), businessId: t.businesses.A, date: '2026-11-05', amount: '100', accountId: accountId(t, BANK_A) };
    const bad = await a.post('/api/hareketler').send({ ...base, type: 'EXPENSE_PAID', category: 'elektrik faturası' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('UNKNOWN_CATEGORY');
    const ok = await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'EXPENSE_PAID', category: '  ELEKTRİK ' });
    expect(ok.status).toBe(201);
    const j = (await a.get(`/api/hareketler/${ok.body.id}`)).body;
    expect(j.lines.find((l: { kind: string }) => l.kind === 'OPEX').category).toBe('Elektrik');
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'COST_PAID', category: 'Elektrik' })).body.code).toBe('CATEGORY_KIND');

    // Yalnız merkez yöneticisi kalem ekler; tekrar eden ad reddedilir
    expect((await a.post('/api/gider-kalemleri').send({ name: 'Güvenlik hizmeti', kind: 'OPEX' })).status).toBe(403);
    const y = await login(app, `yonetici@${t.slug}.test`);
    expect((await y.post('/api/gider-kalemleri').send({ name: 'Güvenlik hizmeti', kind: 'OPEX' })).status).toBe(201);
    expect((await y.post('/api/gider-kalemleri').send({ name: 'güvenlik  HİZMETİ', kind: 'OPEX' })).status).toBe(409);
    const id = await cat(y, 'Güvenlik hizmeti');
    expect((await y.put(`/api/gider-kalemleri/${id}`).send({ active: false })).status).toBe(200);
    expect((await a.post('/api/hareketler').send({ ...base, idempotencyKey: key(), type: 'EXPENSE_PAID', category: 'Güvenlik hizmeti' })).body.code).toBe('UNKNOWN_CATEGORY');
    expect((await y.put(`/api/gider-kalemleri/${await cat(y, 'Personel maaşı')}`).send({ active: false })).status).toBe(422);
  });
});

describe('Masraf kartları', () => {
  it('kart takvimi: beklenen tutar tahmindir, kayıt gerçek tutarla girilir, aynı dönem ikinci kez girilmez, ters kayıttan sonra yeniden girilir', async () => {
    const t = await freshTenant('masraf');
    const a = await login(app, `finans1@${t.slug}.test`);
    const supp = (await a.post('/api/cariler').send({ name: 'Örnek Elektrik Dağıtım', kind: 'SUPPLIER' })).body.id;
    const card = await a.post('/api/masraf-kartlari').send({
      name: 'Kafe Çarşı elektrik', businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), categoryId: await cat(a, 'Elektrik'), counterpartyId: supp,
      intervalMonths: 1, dueDay: 20, amountMode: 'ESTIMATED', amount: '6500', startMonth: '2026-10',
    });
    expect(card.status).toBe(201);
    const rent = await a.post('/api/masraf-kartlari').send({
      name: 'Kafe Çarşı kira', businessId: t.businesses.A, branchId: branchId(t, 'KF-01'), categoryId: await cat(a, 'İşyeri kirası (ödenen)'),
      intervalMonths: 3, dueDay: 5, amountMode: 'FIXED', amount: '25000', startMonth: '2026-10',
    });
    expect(rent.status).toBe(201);
    // Sabit kart tutarsız olamaz; maaş kalemi karta bağlanmaz; müşteri carisi masraf kartına konmaz
    expect((await a.post('/api/masraf-kartlari').send({ name: 'Eksik', businessId: t.businesses.A, categoryId: await cat(a, 'Su'), dueDay: 5, amountMode: 'FIXED', startMonth: '2026-10' })).status).toBe(400);
    expect((await a.post('/api/masraf-kartlari').send({ name: 'Maaş', businessId: t.businesses.A, categoryId: await cat(a, 'Personel maaşı'), dueDay: 5, amountMode: 'ESTIMATED', startMonth: '2026-10' })).body.code).toBe('PAYROLL_CARD');

    let cal = (await a.get('/api/masraf-kartlari/takvim?month=2026-11')).body;
    expect(cal.items).toHaveLength(1); // kira üç ayda bir (10, 1, 4…)
    expect(cal.items[0]).toMatchObject({ dueDate: '2026-11-20', status: 'OVERDUE', expected: { value: '6500.00', basis: 'ESTIMATE' }, recorded: null });
    expect(cal.totals.pendingExpected).toBe('6500.00');
    // Tahmin gerçekleşmiş gider değildir
    const p0 = (await a.get(`/api/panel?compare=custom&from=2026-11-01&to=2026-11-30&businessId=${t.businesses.A}`)).body;
    expect(p0.kpis.opex.current ?? '0.00').toBe('0.00');

    const k = key();
    const body = { period: '2026-11', date: '2026-11-18', amount: '7150.40', mode: 'ACCRUED', idempotencyKey: k };
    const r1 = await a.post(`/api/masraf-kartlari/${card.body.id}/kaydet`).send(body);
    expect(r1.status).toBe(201);
    expect((await a.post(`/api/masraf-kartlari/${card.body.id}/kaydet`).send(body)).body).toMatchObject({ id: r1.body.id, created: false }); // tekrar deneme
    const dup = await a.post(`/api/masraf-kartlari/${card.body.id}/kaydet`).send({ ...body, idempotencyKey: key() });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('ALREADY_RECORDED');

    cal = (await a.get('/api/masraf-kartlari/takvim?month=2026-11')).body;
    expect(cal.items[0]).toMatchObject({ status: 'RECORDED', recorded: { amount: '7150.40' }, variance: '650.40', variancePct: '10.0' });
    // Vadeli kayıt: karttaki cariye borç, vade kart günü
    const j = (await a.get(`/api/hareketler/${r1.body.id}`)).body;
    expect(j.dueDate).toBe('2026-11-20');
    expect(j.lines.find((l: { kind: string }) => l.kind === 'PAYABLE').counterpartyId).toBe(supp);
    expect(j.lines.find((l: { kind: string }) => l.kind === 'OPEX')).toMatchObject({ category: 'Elektrik', branchId: branchId(t, 'KF-01') });
    const p1 = (await a.get(`/api/panel?compare=custom&from=2026-11-01&to=2026-11-30&businessId=${t.businesses.A}`)).body;
    expect(p1.kpis.opex.current).toBe('7150.40');

    // Ters kayıttan sonra aynı dönem yeniden girilebilir
    const y = await login(app, `yonetici@${t.slug}.test`);
    expect((await y.post(`/api/hareketler/${r1.body.id}/ters-kayit`).send({ reason: 'Tutar yanlış girildi' })).status).toBe(201);
    cal = (await a.get('/api/masraf-kartlari/takvim?month=2026-11')).body;
    expect(cal.items[0].status).toBe('OVERDUE');
    const r2 = await a.post(`/api/masraf-kartlari/${card.body.id}/kaydet`).send({ ...body, idempotencyKey: key(), amount: '7100', mode: 'PAID', accountId: accountId(t, BANK_A) });
    expect(r2.status).toBe(201);

    // Ödemesi olmayan ay ve pasif kart
    expect((await a.post(`/api/masraf-kartlari/${rent.body.id}/kaydet`).send({ ...body, idempotencyKey: key(), mode: 'PAID', accountId: accountId(t, BANK_A) })).body.code).toBe('NOT_DUE');
    expect((await a.put(`/api/masraf-kartlari/${rent.body.id}`).send({ active: false })).status).toBe(200);
    const list = (await a.get('/api/masraf-kartlari')).body;
    expect(list.find((c: { id: string }) => c.id === rent.body.id)).toMatchObject({ active: false, intervalMonths: 3, amount: '25000.00' }); // kısmi güncelleme diğer alanları değiştirmez
    expect(list.find((c: { id: string }) => c.id === card.body.id).lastRecorded).toMatchObject({ period: '2026-11', amount: '7100.00' });
    expect((await a.post(`/api/masraf-kartlari/${rent.body.id}/kaydet`).send({ ...body, period: '2026-10', idempotencyKey: key(), mode: 'PAID', accountId: accountId(t, BANK_A) })).body.code).toBe('CARD_INACTIVE');
  });

  it('tahmini tutarı olmayan kart son kayıtların ortalamasını önerir; bugünün ayında yaklaşan durum', async () => {
    const t = await freshTenant('masraf2');
    const a = await login(app, `finans1@${t.slug}.test`);
    const c = (await a.post('/api/masraf-kartlari').send({ name: 'Merkez su', businessId: t.businesses.A, categoryId: await cat(a, 'Su'), dueDay: 28, amountMode: 'ESTIMATED', startMonth: '2026-09' })).body.id;
    let cal = (await a.get('/api/masraf-kartlari/takvim?month=2026-09')).body;
    expect(cal.items[0].expected).toEqual({ value: null, basis: 'NONE' });
    expect(cal.totals.pendingUnknown).toBe(1);
    for (const [m, v] of [['2026-09', '100'], ['2026-10', '200']]) {
      expect((await a.post(`/api/masraf-kartlari/${c}/kaydet`).send({ period: m, date: `${m}-27`, amount: v, mode: 'PAID', accountId: accountId(t, BANK_A), idempotencyKey: key() })).status).toBe(201);
    }
    cal = (await a.get('/api/masraf-kartlari/takvim?month=2026-11')).body;
    expect(cal.items[0].expected).toEqual({ value: '150.00', basis: 'AVERAGE' });
    const now = (await a.get('/api/masraf-kartlari/takvim')).body;
    expect(now.month).toBe(todayInTz().slice(0, 7));
  });

  it('kapsam ve rol: patron göremez, kapsam dışı işletmenin kartı görünmez/yazılamaz, başka müşteri 404', async () => {
    const t = await freshTenant('masraf3');
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const c = (await f1.post('/api/masraf-kartlari').send({ name: 'Gizli kart A', businessId: t.businesses.A, categoryId: await cat(f1, 'Su'), dueDay: 5, amountMode: 'FIXED', amount: '999.99', startMonth: '2026-10' })).body.id;
    const p = await login(app, `patron@${t.slug}.test`);
    for (const url of ['/api/masraf-kartlari', '/api/masraf-kartlari/takvim', '/api/gider-kalemleri']) {
      const r = await p.get(url);
      expect(r.status, url).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain('999.99');
    }
    const f2 = await login(app, `finans2@${t.slug}.test`); // yalnız B ve D
    expect(JSON.stringify((await f2.get('/api/masraf-kartlari')).body)).not.toContain('Gizli kart A');
    expect(JSON.stringify((await f2.get('/api/masraf-kartlari/takvim?month=2026-10')).body)).not.toContain('Gizli kart A');
    expect((await f2.post(`/api/masraf-kartlari/${c}/kaydet`).send({ period: '2026-10', date: '2026-10-05', amount: '1', mode: 'ACCRUED', idempotencyKey: key() })).status).toBe(404);
    expect((await f2.post('/api/masraf-kartlari').send({ name: 'Kapsam dışı', businessId: t.businesses.A, categoryId: await cat(f2, 'Su'), dueDay: 5, amountMode: 'ESTIMATED', startMonth: '2026-10' })).status).toBe(403);
    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    expect((await other.put(`/api/masraf-kartlari/${c}`).send({ active: false })).status).toBe(404);
  });
});
