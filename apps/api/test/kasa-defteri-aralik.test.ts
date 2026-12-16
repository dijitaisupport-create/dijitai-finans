/**
 * Paket 03/7 — kasa defteri: serbest tarih aralığı, dönem karşılaştırması, rakamdan filtreli detay,
 * kategori bazlı masraf dağılımı ve sayım farkının sayıma bağlanması. Sentetik veri, gerçek PostgreSQL.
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

describe('Kasa defteri: aralık, karşılaştırma, detay', () => {
  it('aralık ve önceki eşit dönem; kategori dağılımı; grup filtresi kalanı bozmaz; sayım farkı sayıma bağlı', async () => {
    const t = await freshTenant('kasaaralik');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const sources = (await admin.get('/api/gelir-kaynaklari')).body.items as { id: string; name: string }[];
    const cats = (await admin.get('/api/gider-kalemleri')).body.items as { id: string; name: string }[];
    const src = sources.find((s) => s.name === 'Otopark günlük hasılat')!.id;
    const cat = (n: string) => cats.find((c) => c.name === n)!.id;
    const kasa = accountId(t, 'OP-03 Belgesiz Kasa');
    const biz = t.businesses.B;
    const br = branchId(t, 'OP-03');
    expect((await admin.post('/api/hareketler').send({ idempotencyKey: key(), type: 'OPENING', businessId: biz, branchId: br, date: '2026-11-01', amount: '1000', accountId: kasa })).status).toBe(201);
    const day = (date: string, income: string, expenses: { c: string; a: string }[], counted?: string) =>
      admin.post('/api/kasa-defteri/gunluk').send({ accountId: kasa, date, idempotencyKey: key(), incomes: [{ incomeSourceId: src, amount: income }], expenses: expenses.map((e) => ({ categoryId: cat(e.c), amount: e.a })), ...(counted ? { counted } : {}) });
    // Önceki dönem (3–9 Aralık): 2.000 gelir, elektrik 300
    expect((await day('2026-12-05', '2000', [{ c: 'Elektrik', a: '300' }])).status).toBe(201);
    // Seçilen dönem (10–16 Aralık): 5.000 gelir, elektrik 500, temizlik 100; sayım 5.050 (beklenen 1000+2000−300+5000−600 = 7.100 → fark −2.050 değil, sayım bu gün)
    const d12 = await day('2026-12-12', '5000', [{ c: 'Elektrik', a: '500' }, { c: 'Temizlik', a: '100' }], '7000');
    expect(d12.status).toBe(201);
    // Fark yetkili onayıyla sayım gününe yazılır (onay sonradan verilse de kayıt 12 Aralık'a aittir)
    expect((await admin.post(`/api/mutabakat/kasa-sayim/${d12.body.count.id}/onayla`).send({ note: 'Eksik doğrulandı' })).status).toBe(201);

    const q = `/api/kasa-defteri?accountId=${kasa}&from=2026-12-10&to=2026-12-16&today=2026-12-16`;
    const b = (await admin.get(q)).body;
    expect(b.periods).toMatchObject({ custom: true, kind: 'custom', current: { from: '2026-12-10', to: '2026-12-16' }, previous: { from: '2026-12-03', to: '2026-12-09' } });
    expect(b.current.opening).toBe('2700.00');
    expect(b.current.inflow).toBe('5000.00');
    expect(b.previous.inflow).toBe('2000.00');
    // Sayım eksiği 100 (beklenen 7.100, sayılan 7.000) çıkıştadır ama masraf değildir
    expect(b.current.expense).toBe('600.00');
    expect(b.current.closing).toBe('7000.00');

    // Kategori dağılımı: pay, önceki dönem ve fark
    const elec = b.expenseByCategory.find((x: { label: string }) => x.label === 'Elektrik');
    const clean = b.expenseByCategory.find((x: { label: string }) => x.label === 'Temizlik');
    expect(elec).toMatchObject({ total: '500.00', previous: '300.00', difference: '200.00', share: '83.3' });
    expect(clean).toMatchObject({ total: '100.00', previous: '0.00', share: '16.7' });

    // Sayım dönemde listelenir ve fark kaydı sayıma bağlanır
    expect(b.countsInPeriod).toHaveLength(1);
    expect(b.countsInPeriod[0]).toMatchObject({ date: '2026-12-12', expected: '7100.00', counted: '7000.00', difference: '-100.00' });
    expect(b.countDifferenceTotal).toBe('-100.00');
    const diffLine = b.lines.find((l: { group: string }) => l.group === 'COUNT_OUT');
    expect(diffLine.cashCountId).toBe(b.countsInPeriod[0].id);
    expect(diffLine.journalId).toBe(b.countsInPeriod[0].journalId);

    // Rakamdan detaya: yalnız fatura grubu, Elektrik kalemi; kalan sütunu tüm hareketlerle hesaplanmış kalır
    const f = (await admin.get(`${q}&group=BILL&item=Elektrik`)).body;
    expect(f.filter).toMatchObject({ group: 'BILL', item: 'Elektrik' });
    expect(f.lines).toHaveLength(1);
    expect(f.lines[0]).toMatchObject({ amount: '-500.00', label: 'Elektrik' });
    const all = b.lines.find((l: { journalId: string }) => l.journalId === f.lines[0].journalId);
    expect(f.lines[0].balance).toBe(all.balance);
    // Özet rakamlar filtreden etkilenmez
    expect(f.current.inflow).toBe('5000.00');

    // Geçen yıl karşılaştırması: geçen yıl kayıt yok → sıfır, yüzde üretilmez
    const ly = (await admin.get(`${q}&compare=gecen-yil`)).body;
    expect(ly.periods.previous).toEqual({ from: '2025-12-10', to: '2025-12-16' });
    expect(ly.previous.inflow).toBe('0.00');
    expect(ly.comparison.find((c: { key: string }) => c.key === 'SALES').percent).toBeNull();
  });

  it('geçersiz aralıklar reddedilir', async () => {
    const t = await freshTenant('kasaaralik2');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const base = '/api/kasa-defteri?today=2026-12-16';
    expect((await admin.get(`${base}&from=2026-12-10`)).status).toBe(400);
    expect((await admin.get(`${base}&from=2026-12-16&to=2026-12-10`)).body.code).toBe('RANGE_INVALID');
    expect((await admin.get(`${base}&from=2026-12-10&to=2026-12-20`)).body.code).toBe('FUTURE_PERIOD');
    expect((await admin.get(`${base}&from=2025-01-01&to=2026-12-16`)).body.code).toBe('RANGE_TOO_LONG');
    expect((await admin.get(`${base}&from=2026-12-01&to=2026-12-10&month=2026-12`)).body.code).toBe('RANGE_CONFLICT');
    expect((await admin.get(`${base}&group=bill`)).status).toBe(400);
  });
});
