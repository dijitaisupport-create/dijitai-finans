/**
 * Paket 09.6: Z raporu nakit toplamı ve POS raporları gün sonuyla karşılaştırılır. Raporlar satış OLUŞTURMAZ (tek kaynak
 * gün sonu girişi); fark merkez incelemesine bir kez düşer; aynı cihazın iki kapanış raporu toplanır; POS raporu kayıtlı
 * cihazla eşleştirilir. Okuyucu taklidi, gerçek PostgreSQL, sentetik veri.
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

const PW = 'Z-POS-Okuma-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const ago = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}-${Math.random()}`)]);
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const trDate = today.split('-').reverse().join('.');
const Z = (cash: string) => `SENTETIK KAFE
Z RAPORU
TARIH ${trDate} SAAT 23:41
Z NO: 0188
TOPLAM SATIS 88.250,00
NET TOPLAM 88.250,00
NAKIT ${cash}
KREDI KARTI 63.250,00
KDV %10 8.022,73`;
const POS = (bank: string, term: string, batch: string, net: string) => `${bank}
UYE ISYERI NO 000123456
TERMINAL NO: ${term}
GUN SONU RAPORU
${trDate.replace(/\./g, '/')} 23:55
BATCH NO ${batch}
NET TUTAR ${net}`;

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = t.branches.find((b) => b.code === 'KF-01')!;
  const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
  ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
  ok(await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0, ocrMonthlyLimit: null }), 200);
  const email = `zp-${t.slug}@sube.test`;
  ok(await y.post('/api/kullanicilar').send({ email, name: 'Kasiyer (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
  const z = request.agent(app.getHttpServer());
  ok(await z.post('/api/auth/giris').send({ email, password: PW }), 200);
  const pos1 = t.accounts.find((a) => a.branchId === br.id && a.kind === 'POS_PENDING')!.id;
  const pos2 = ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, branchId: br.id, name: 'Garanti POS (sentetik)', kind: 'POS_PENDING' })).id;
  const a = ok(await y.post(`/api/sube-ayarlari/${br.id}/pos-cihazlari`).send({ name: 'Kasa POS', bankName: 'Akbank', terminalNo: 'PA781234', posAccountId: pos1, commissionRate: '2,5', settlementDays: 1, activeFrom: ago(30) })).id;
  const b = ok(await y.post(`/api/sube-ayarlari/${br.id}/pos-cihazlari`).send({ name: 'Bar POS', bankName: 'Garanti BBVA', terminalNo: 'GR559876', posAccountId: pos2, commissionRate: '2,5', settlementDays: 1, activeFrom: ago(30) })).id;
  return { t, y, z, br, a, b };
}
/** Görüntüdeki sentetik işarete göre okunan metin (yükleme sırasından bağımsız) */
const feed = (texts: Record<string, string>) => {
  app.get(OcrService).recognizer = async (buf: Buffer) => {
    const m = buf.toString('latin1').match(/sentetik-([a-z0-9]+)-/);
    return (m && texts[m[1]]) ?? '';
  };
};
const settle = async (z: request.Agent) => {
  for (let i = 0; i < 80; i++) {
    const f = (await z.get('/api/sube/gun-sonu')).body;
    if (f.documents?.length && f.documents.every((d: { reading: string }) => d.reading !== 'PENDING')) return f;
    await app.get(OcrService).tick?.().catch(() => undefined);
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('okuma bitmedi');
};

describe('Paket 09.6 Z/POS okuma', () => {
  it('Z nakit toplamı ve iki POS cihazı (biri iki kapanış) öneri olarak gelir, doğru cihazla eşleşir; uyumlu gün sonunda fark kaydı yok ve rapor satış oluşturmaz', async () => {
    const { t, z, a, b } = await setup('zp-uyum');
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    feed({ z: Z('25.000,00'), a: POS('AKBANK', 'PA781234', '41', '32.500,00'), b1: POS('GARANTI BBVA', 'GR559876', '7', '18.750,00'), b2: POS('GARANTI BBVA', 'GR559876', '8', '12.000,00') });
    ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.png'));
    ok(await z.post('/api/sube/belge').field('posTerminalId', a).attach('file', png('a'), 'a.png'));
    ok(await z.post('/api/sube/belge').field('posTerminalId', b).attach('file', png('b1'), 'b1.png'));
    ok(await z.post('/api/sube/belge').field('posTerminalId', b).attach('file', png('b2'), 'b2.png'));
    const journalBefore = await t.db.journalLine.count({ where: { tenantId: t.tenantId } });
    const f = await settle(z);
    const zd = f.documents.find((d: { docType: string }) => d.docType === 'Z_RAPORU');
    expect(zd.suggestion.fields.cash).toBe('25000.00');
    expect(zd.suggestion.fields.net).toBe('88250.00');
    const pa = f.documents.find((d: { posTerminalId: string }) => d.posTerminalId === a);
    expect(pa.suggestion.fields.net).toBe('32500.00');
    expect(pa.suggestion.device).toMatchObject({ status: 'MATCH', terminalId: a });
    expect(pa.suggestion.fields.bank).toBe('Akbank');
    expect(JSON.stringify(f)).not.toContain('000123456');
    const pb = f.documents.filter((d: { posTerminalId: string }) => d.posTerminalId === b);
    if (pb.some((d: { suggestion: unknown }) => !d.suggestion)) console.log(JSON.stringify(f.documents, null, 1), JSON.stringify(await t.db.ocrJob.findMany({ select: { status: true, error: true, documentId: true } })));
    expect(pb.map((d: { suggestion: { fields: { reportNo: string } } }) => d.suggestion.fields.reportNo).sort()).toEqual(['7', '8']);
    // Okuma hiçbir finansal kayıt üretmez
    expect(await t.db.journalLine.count({ where: { tenantId: t.tenantId } })).toBe(journalBefore);

    const r = ok(await z.post('/api/sube/gun-sonu').send({ idempotencyKey: key(), cashSales: '25000', pos: [{ terminalId: a, amount: '32500' }, { terminalId: b, amount: '18750', closeRef: '7' }, { terminalId: b, amount: '12000', closeRef: '8' }], other: [], missingDocs: [], counted: '25000' }));
    expect(r.totals.total).toBe('88250.00');
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DAY_END_SOURCE_DIFF' } })).toBe(0);
  });

  it('Z nakit satışı ile girilen nakit farklıysa merkez incelemesine bir kez düşer; okunmayan rapor sıfır sayılmaz', async () => {
    const { t, z, a, b } = await setup('zp-fark');
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    feed({ z: Z('24.000,00'), a: POS('AKBANK', 'PA781234', '41', '32.500,00') });
    ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.png'));
    ok(await z.post('/api/sube/belge').field('posTerminalId', a).attach('file', png('a'), 'a.png'));
    ok(await z.post('/api/sube/belge').field('posTerminalId', b).attach('file', png('b'), 'b.png'));
    await settle(z);
    ok(await z.post('/api/sube/gun-sonu').send({ idempotencyKey: key(), cashSales: '25000', pos: [{ terminalId: a, amount: '32500' }, { terminalId: b, amount: '30750' }], other: [], missingDocs: [], counted: '25000' }));
    const items = await t.db.reviewItem.findMany({ where: { tenantId: t.tenantId, kind: 'DAY_END_SOURCE_DIFF' } });
    expect(items).toHaveLength(1);
    expect(items[0].title).toMatch(/Z raporu nakit satış/);
    expect(items[0].title).not.toMatch(/Bar POS/); // okunamayan rapor karşılaştırılmaz
    expect(items[0].amount?.toFixed(2)).toBe('1000.00');
  });

  it('rapordaki terminal başka cihazınsa o cihaz önerilir; cihaz kendiliğinden değişmez', async () => {
    const { z, a, b } = await setup('zp-cihaz');
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    feed({ x: POS('GARANTI BBVA', 'GR559876', '9', '1.000,00') });
    ok(await z.post('/api/sube/belge').field('posTerminalId', a).attach('file', png('x'), 'x.png'));
    const f = await settle(z);
    expect(f.documents[0].posTerminalId).toBe(a);
    expect(f.documents[0].suggestion.device).toMatchObject({ status: 'MATCH', terminalId: b });
  });
});
