/**
 * Belge ve dekontlar — gerçek PostgreSQL + HTTP API. Dosyalar sentetik baytlardır.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const PDF = Buffer.from('%PDF-1.4\n% sentetik test belgesi\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
type T = Awaited<ReturnType<typeof freshTenant>>;
const bankOf = (t: T, businessId: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === 'BANK')!.id;

describe('Belgeler', () => {
  it('harekete dekont eklenir, indirilir, aynı dosya ikinci kez eklenmez; belgeli hareket eksik listesinden çıkar; kaldırma gerekçeli', async () => {
    const t = await freshTenant('belge');
    const a = await login(app, `finans1@${t.slug}.test`);
    const j = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '1250', accountId: bankOf(t, t.businesses.A), category: 'Temizlik' });
    expect(j.status).toBe(201);
    const miss1 = (await a.get('/api/belgeler/eksik?month=2026-11')).body;
    expect(miss1.items.some((i: { journalId: string }) => i.journalId === j.body.id)).toBe(true);
    expect(miss1.items.find((i: { journalId: string }) => i.journalId === j.body.id).amount).toBe('1250.00');

    // Uzantı değil içerik denetlenir
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', Buffer.from('<script>alert(1)</script>'), 'dekont.pdf')).body.code).toBe('FILE_TYPE');
    const up = await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', PDF, '../../dekont "kasım".pdf');
    expect(up.status).toBe(201);
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', PDF, 'tekrar.pdf')).status).toBe(409);
    const list = (await a.get(`/api/belgeler?journalId=${j.body.id}`)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ fileName: 'dekont kasım.pdf', mimeType: 'application/pdf', kind: 'RECEIPT' });
    const dl = await a.get(`/api/belgeler/${up.body.id}/indir`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(dl.body as Buffer, PDF)).toBe(0);
    expect(((await a.get('/api/belgeler/eksik?month=2026-11')).body.items as { journalId: string }[]).some((i) => i.journalId === j.body.id)).toBe(false);

    expect((await a.post(`/api/belgeler/${up.body.id}/kaldir`).send({ reason: 'x' })).status).toBe(400);
    expect((await a.post(`/api/belgeler/${up.body.id}/kaldir`).send({ reason: 'Yanlış dekont yüklendi' })).status).toBe(201);
    expect((await a.get(`/api/belgeler/${up.body.id}/indir`)).status).toBe(410);
    expect(((await a.get('/api/belgeler/eksik?month=2026-11')).body.items as { journalId: string }[]).some((i) => i.journalId === j.body.id)).toBe(true);
    // Kaldırıldıktan sonra doğru dosya eklenebilir
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', PNG, 'dekont.png')).status).toBe(201);
  });

  it('belge izni olmayan, patron, kapsam dışı ve başka müşteri erişemez; maaş belgesi bordro izni ister', async () => {
    const t = await freshTenant('belgeyetki');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const j = await y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '300', accountId: bankOf(t, t.businesses.A), category: 'Kırtasiye' });
    const doc = (await y.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'INVOICE').attach('file', PDF, 'fatura.pdf')).body.id;
    const f2 = await login(app, `finans2@${t.slug}.test`); // belge izni yok
    expect((await f2.get(`/api/belgeler?journalId=${j.body.id}`)).status).toBe(403);
    expect((await f2.get(`/api/belgeler/${doc}/indir`)).status).toBe(403);
    const p = await login(app, `patron@${t.slug}.test`);
    for (const r of [await p.get(`/api/belgeler/${doc}/indir`), await p.get('/api/belgeler/eksik')]) {
      expect(r.status).toBe(403);
      expect(r.body?.toString?.() ?? '').not.toContain('%PDF');
    }
    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    expect((await other.get(`/api/belgeler/${doc}/indir`)).status).toBe(404);

    // Maaş kaydı: belge izni olan ama bordro izni olmayan finans çalışanı göremez
    const emp = (await y.post('/api/personel').send({ businessId: t.businesses.A, fullName: 'Belge Personel (sentetik)', title: 'Personel', monthlySalary: '20000' })).body.id;
    const sal = await y.post(`/api/personel/${emp}/maas`).send({ period: '2026-11', date: '2026-11-30', accountId: bankOf(t, t.businesses.A), idempotencyKey: key() });
    await y.post('/api/belgeler').field('journalId', sal.body.id).field('kind', 'RECEIPT').attach('file', PDF, 'maas-dekont.pdf');
    const f1 = await login(app, `finans1@${t.slug}.test`); // belge izni var, bordro yok
    expect((await f1.get(`/api/belgeler?journalId=${sal.body.id}`)).status).toBe(403);
    expect(((await f1.get('/api/belgeler/eksik?month=2026-11')).body.items as { journalId: string }[]).some((i) => i.journalId === sal.body.id)).toBe(false);
  });
});
