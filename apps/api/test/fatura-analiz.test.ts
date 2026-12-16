/**
 * Akıllı fatura analizi ve yönetici ayarlı eşikler: medyan, fiyat/miktar etkisi, eşik değişikliği, yetki.
 * Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { freshTenant, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const ELEC = readFileSync(join(__dirname, '../../../docs/ornek-dosyalar/e-fatura/gelen-elektrik-sentetik.xml'), 'utf8');
/** kWh fiyatı ve miktarı değiştirilmiş tutarlı sentetik fatura */
const variant = (no: string, date: string, qty: number, price: number) => {
  const line = (qty * price).toFixed(2);
  const ext = (qty * price + 500).toFixed(2);
  const lineTax = (qty * price * 0.2).toFixed(2);
  const tax = ((qty * price + 500) * 0.2).toFixed(2);
  const inc = ((qty * price + 500) * 1.2).toFixed(2);
  return ELEC.replace('ORN2026000000123', no)
    .replace('7D1A2B3C-4E5F-4A6B-8C9D-0E1F2A3B4C5D', randomUUID().toUpperCase())
    .replace('<cbc:IssueDate>2026-11-12</cbc:IssueDate>', `<cbc:IssueDate>${date}</cbc:IssueDate>`)
    .replace('<cbc:InvoicedQuantity unitCode="KWH">2400</cbc:InvoicedQuantity>', `<cbc:InvoicedQuantity unitCode="KWH">${qty}</cbc:InvoicedQuantity>`)
    .replace('<cbc:PriceAmount currencyID="TRY">2.50</cbc:PriceAmount>', `<cbc:PriceAmount currencyID="TRY">${price.toFixed(2)}</cbc:PriceAmount>`)
    .replace('<cbc:LineExtensionAmount currencyID="TRY">6000.00</cbc:LineExtensionAmount>', `<cbc:LineExtensionAmount currencyID="TRY">${line}</cbc:LineExtensionAmount>`)
    .replace(/6500\.00/g, ext)
    .replace(/1300\.00/g, tax)
    .replace(/7800\.00/g, inc)
    .replace('<cbc:TaxAmount currencyID="TRY">1200.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxAmount currencyID="TRY">1200.00</cbc:TaxAmount>', `<cbc:TaxAmount currencyID="TRY">${lineTax}</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxAmount currencyID="TRY">${lineTax}</cbc:TaxAmount>`);
};
type Agent = Awaited<ReturnType<typeof login>>;
const upload = async (a: Agent, businessId: string, xml: string) => {
  const r = await a.post('/api/e-fatura/yukle').field('businessId', businessId).field('direction', 'IN').attach('files', Buffer.from(xml), 'f.xml');
  expect(r.status).toBe(201);
  return r.body.created[0].id as string;
};

describe('Akıllı fatura analizi', () => {
  it('son üç faturanın medyanı, fiyat etkisi; miktar artışı uyarı değil; eşikleri yalnız yönetici değiştirir', async () => {
    const t = await freshTenant('analiz');
    const f = await login(app, `finans1@${t.slug}.test`);
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    await upload(f, A, variant('E1', '2026-08-10', 2000, 2.0));
    await upload(f, A, variant('E2', '2026-09-10', 2000, 2.2));
    await upload(f, A, variant('E3', '2026-10-10', 2000, 2.1));
    // Fiyat artışı: 2,10 medyana göre 2,52 → %20, etki 0,42 × 2000 = 840
    const up = await upload(f, A, variant('E4', '2026-11-10', 2000, 2.52));
    const d = (await f.get(`/api/e-fatura/${up}`)).body.price;
    const kwh = d.analysis.lines.find((l: { unit: string }) => l.unit === 'kWh');
    expect(kwh.baseline.price).toBe('2.1000');
    expect(kwh.baseline.invoices.map((i: { number: string }) => i.number)).toEqual(['E3', 'E2', 'E1']);
    expect(kwh.changePct).toBe('20.0');
    expect(kwh.priceEffect).toBe('840.00');
    expect(d.alert).toBe(true);
    expect(d.thresholds).toEqual({ unitPricePct: 15, totalPct: 30, minEffect: 100 });

    // Miktar artışı (aynı fiyat, 3 kat tüketim): fiyat uyarısı yok
    const qty = await upload(f, A, variant('E5', '2026-11-11', 6000, 2.1));
    const q = (await f.get(`/api/e-fatura/${qty}`)).body.price;
    expect(q.analysis.total.driver).toBe('QUANTITY');
    expect(q.alert).toBe(false);

    // Finans çalışanı eşik değiştiremez; yönetici %25 yapınca %20'lik artış uyarı olmaz
    const cur = (await f.get('/api/kontrol-ayarlari')).body;
    expect(cur).toMatchObject({ unitPricePct: 15, totalPct: 30, estimatePct: 20, canEdit: false });
    const body = { unitPricePct: 25, totalPct: 40, estimatePct: 20, minEffect: 100, digestHour: 9, reminderDays: [7, 3, 1, 0], escalateDays: 3, emailEnabled: false, pushEnabled: false };
    expect((await f.put('/api/kontrol-ayarlari').send(body)).status).toBe(403);
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.get('/api/kontrol-ayarlari')).status).toBe(403);
    expect((await y.put('/api/kontrol-ayarlari').send({ ...body, unitPricePct: 0 })).status).toBe(400);
    const saved = await y.put('/api/kontrol-ayarlari').send(body);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ unitPricePct: 25, totalPct: 40, canEdit: true });
    const d2 = (await f.get(`/api/e-fatura/${up}`)).body.price;
    expect(d2.alert).toBe(false);
    expect(d2.thresholds.unitPricePct).toBe(25);
    const due = (await f.get('/api/odenecekler')).body;
    expect(due.thresholds).toMatchObject({ unitPricePct: 25, totalPct: 40, cardVariancePct: 20 });

    // Başka müşteri bu ayardan etkilenmez
    const t2 = await freshTenant('analiz2');
    const o = await login(app, `yonetici@${t2.slug}.test`);
    expect((await o.get('/api/kontrol-ayarlari')).body.unitPricePct).toBe(15);
  });
});
