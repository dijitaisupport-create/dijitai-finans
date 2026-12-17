/**
 * Paket 09.5 / 09.14: OCR test merkezi kayıt oluşturmaz (yalıtım), yalnız yönetici erişir, karşılaştırma yalnız
 * doğru/yanlış sayısı saklar; acil durdurma ve sunucu genelinde tek okuma kirası.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp, owner } from './helpers';
import { OcrService } from '../src/documents/ocr.service';
import { OcrDeferred } from '../src/documents/ocr-runner';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ OCR_ENABLED: 'off', OCR_LAB_ENABLED: 'on' });
});
afterAll(async () => {
  await owner().$executeRawUnsafe(`UPDATE ocr_control SET stopped = false, "stoppedReason" = NULL, "leaseHolder" = NULL, "leaseUntil" = NULL WHERE id = 1`);
  await app?.close();
});

const FIS = readFileSync(path.join(__dirname, 'fixtures/sentetik/fis-coklu-kdv.jpg'));
const COUNT_TABLES = ['document', 'document_content', 'ocr_job', 'expense_draft', 'branch_expense', 'journal', 'journal_line', 'counterparty', 'stock_movement', 'e_invoice', 'review_item'];

describe('Belge Okuma ve OCR Test Merkezi', () => {
  it('okuma hiçbir finansal kayıt veya belge oluşturmaz; okunan alanlar, doğrulama, süre ve bellek döner', async () => {
    const t = await freshTenant('ocrlab');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const db = owner();
    const counts = async () => Object.fromEntries(await Promise.all(COUNT_TABLES.map(async (tb) => [tb, Number((await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM ${tb} WHERE "tenantId" = $1::uuid`, t.tenantId))[0].n)])));
    const before = await counts();
    const r = await y.post('/api/ocr-test-merkezi/oku').field('method', 'otomatik').attach('file', FIS, 'fis.jpg');
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    expect(r.body.stored).toBe(false);
    expect(r.body.processedImage).toMatch(/^data:image\/jpeg;base64,/);
    expect(r.body.validation.fields.length).toBe(17);
    expect(r.body.durationMs).toBeGreaterThan(0);
    expect(r.body.peakRssMb).toBeGreaterThan(0);
    expect(r.body.prep.steps.join(' ')).toMatch(/Karşılaştırılan yöntemler/);
    expect(await counts()).toEqual(before);

    // Karşılaştırma: değer saklanmaz, yalnız doğru/yanlış
    const fields = r.body.validation.fields.map((f: { key: string; value: string | null }) => ({ key: f.key, read: f.value, actual: f.key === 'date' ? '17.12.2026' : f.key === 'total' ? '9.999,99' : null }));
    const c = await y.post('/api/ocr-test-merkezi/karsilastir').send({ kind: 'FIS', sampleOrigin: 'SYNTHETIC', sourceKind: 'image', method: r.body.prep.method, durationMs: r.body.durationMs, peakRssMb: r.body.peakRssMb, fields });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body).toMatchObject({ checked: 2, correct: 1 });
    const run = await db.ocrTestRun.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    expect(JSON.stringify(run)).not.toMatch(/9999|ORNEK|MARKET/);
    // 09.21: alan bazında okunan/doğru değer yalnız yanıtta; hatalı ve boş ayrı
    expect(c.body.fields.find((f: { key: string }) => f.key === 'total')).toMatchObject({ status: 'WRONG', actual: '9.999,99' });
    expect(c.body).toMatchObject({ wrong: 1 });
    const rep = await y.get('/api/ocr-test-merkezi/rapor');
    // Sentetik sonuç gerçek doğruluk bölümüne karışmaz
    const real = rep.body.sections.find((x: { origin: string }) => x.origin === 'REAL');
    const syn = rep.body.sections.find((x: { origin: string }) => x.origin === 'SYNTHETIC');
    expect(real.total).toMatchObject({ runs: 0, pct: null });
    expect(syn.byKind[0]).toMatchObject({ kind: 'FIS', runs: 1, checked: 2, correct: 1, wrong: 1, empty: 0, pct: 50 });
    expect(syn.byField.find((f: { key: string }) => f.key === 'total')).toMatchObject({ checked: 1, correct: 0, wrong: 1 });
    expect(rep.body.byKind).toEqual([]);
    // Örnek türü seçilmeden karşılaştırma kaydedilmez
    expect((await y.post('/api/ocr-test-merkezi/karsilastir').send({ kind: 'FIS', sourceKind: 'image', method: null, durationMs: null, peakRssMb: null, fields })).status).toBe(400);
    expect(await counts()).toEqual(before);

    // Yetki: finans çalışanı ve patron erişemez
    for (const u of [`finans1@${t.slug}.test`, `patron@${t.slug}.test`]) {
      const a = await login(app, u);
      expect((await a.get('/api/ocr-test-merkezi')).status).toBe(403);
      expect((await a.post('/api/ocr-test-merkezi/oku').attach('file', FIS, 'fis.jpg')).status).toBe(403);
      expect((await a.get('/api/ocr-test-merkezi/rapor')).status).toBe(403);
    }
  }, 120000);

  it('acil durdurma: okuma reddedilir, kuyruktaki işler deneme sayılmadan bekler; kaldırınca devam eder', async () => {
    const t = await freshTenant('ocrstop');
    const y = await login(app, `yonetici@${t.slug}.test`);
    expect((await y.post('/api/ocr-test-merkezi/acil-durdurma').send({ stopped: true })).status).toBe(422);
    const s = await y.post('/api/ocr-test-merkezi/acil-durdurma').send({ stopped: true, reason: 'Sunucu belleği ölçülüyor' });
    expect(s.body).toMatchObject({ stopped: true, reason: 'Sunucu belleği ölçülüyor' });
    const r = await y.post('/api/ocr-test-merkezi/oku').attach('file', FIS, 'fis.jpg');
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('OCR_STOPPED');
    expect(await app.get(OcrService).processTenant(t.tenantId)).toEqual({ done: 0, failed: 0, skipped: 0, deferred: 0 });
    expect((await y.post('/api/ocr-test-merkezi/acil-durdurma').send({ stopped: false })).body.stopped).toBe(false);
    expect(await owner().auditLog.count({ where: { tenantId: t.tenantId, action: { in: ['ocr.emergency_stop', 'ocr.resume'] } } })).toBe(2);
  });

  it('sunucu genelinde tek okuma: başka süreç kirayı tutuyorsa okuma ertelenir; kira süresi dolunca alınır', async () => {
    const db = owner();
    await db.$executeRawUnsafe(`UPDATE ocr_control SET "leaseHolder" = 'baska-surec', "leaseUntil" = now() + interval '60 seconds' WHERE id = 1`);
    const ocr = app.get(OcrService);
    await expect(ocr.runner.read(FIS, { method: 'yok' })).rejects.toBeInstanceOf(OcrDeferred);
    await db.$executeRawUnsafe(`UPDATE ocr_control SET "leaseUntil" = now() - interval '1 second' WHERE id = 1`);
    const o = await ocr.runner.read(FIS, { method: 'yok' });
    expect(o.text.length).toBeGreaterThan(20);
    const c = await db.$queryRawUnsafe<{ leaseHolder: string | null }[]>(`SELECT "leaseHolder" FROM ocr_control WHERE id = 1`);
    expect(c[0].leaseHolder).toBeNull();
  }, 60000);

  it('OCR_LAB_ENABLED kapalıysa ekran açılmaz', async () => {
    const off = await makeApp({ OCR_LAB_ENABLED: 'off' });
    try {
      const t = await freshTenant('ocrlaboff');
      const y = await login(off, `yonetici@${t.slug}.test`);
      const r = await y.post('/api/ocr-test-merkezi/oku').attach('file', FIS, 'fis.jpg');
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('OCR_LAB_DISABLED');
    } finally {
      await off.close();
    }
  });
});
