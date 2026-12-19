import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp } from './helpers';
import { setTenantPlan } from '../src/admin/plan';

/** Paket 10.1 — müşteri dosya alanı envanteri: tekil içerik, kaldırılan belge, izin eki, logo, bütünlük, başarısız yükleme */
let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
}, 120000);
afterAll(async () => app?.close());

const pdf = (tag: string, kb = 3) => Buffer.concat([Buffer.from(`%PDF-1.4\n% sentetik depolama ${tag}\n`), Buffer.alloc(kb * 1024, 0x20), Buffer.from('\n%%EOF\n')]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500, 1)]);

describe('Paket 10.1 — dosya alanı', () => {
  it('aynı dosya iki kayda eklenince kota bir kez sayar; izin eki ve logo dahil; rapor dosya adı içermez; yalnız merkez yöneticisi', async () => {
    const t = await freshTenant('dp1');
    const a = await login(app, `finans1@${t.slug}.test`);
    const y = await login(app, `yonetici@${t.slug}.test`);
    const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!.id;
    const j1 = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '100', accountId: bank, category: 'Temizlik' });
    const j2 = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-08', amount: '200', accountId: bank, category: 'Temizlik' });
    const f = pdf('ortak', 10);
    for (const j of [j1, j2]) expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'INVOICE').attach('file', f, 'gizli-tedarikci-adi.pdf')).status).toBe(201);
    const other = pdf('tekil', 5);
    const d3 = await a.post('/api/belgeler').field('journalId', j1.body.id).field('kind', 'RECEIPT').attach('file', other, 'dekont.pdf');
    expect(d3.status).toBe(201);
    expect((await a.post(`/api/belgeler/${d3.body.id}/kaldir`).send({ reason: 'Yanlış kayda eklendi' })).status).toBe(201);
    // İzin eki ve logo (sentetik, doğrudan)
    const emp = (await t.db.employee.findFirst({ where: { tenantId: t.tenantId, branchId: { not: null } } }))!;
    const lr = await t.db.leaveRequest.create({ data: { tenantId: t.tenantId, employeeId: emp.id, branchId: emp.branchId!, kind: 'SICK_LEAVE', dateFrom: new Date('2026-12-01'), dateTo: new Date('2026-12-02'), requestedById: t.users.admin } });
    await t.db.leaveAttachment.create({ data: { tenantId: t.tenantId, leaveRequestId: lr.id, fileName: 'rapor.pdf', mimeType: 'application/pdf', size: 2048, sha256: 'x'.repeat(64), content: new Uint8Array(2048), createdById: t.users.admin } });
    await t.db.business.update({ where: { id: t.businesses.A }, data: { passLogo: new Uint8Array(PNG), passLogoType: 'image/png' } });

    const r = await y.get('/api/kurulum/depolama');
    expect(r.status).toBe(200);
    const inv = r.body.categories.find((c: { key: string }) => c.key === 'INVOICE');
    expect(inv).toMatchObject({ files: 2, bytes: 2 * f.length });
    expect(r.body.categories.find((c: { key: string }) => c.key === 'RECEIPT')).toMatchObject({ files: 1, removedFiles: 1, removedBytes: other.length });
    expect(r.body.leaveAttachments).toEqual({ files: 1, bytes: 2048 });
    expect(r.body.passLogos).toEqual({ files: 1, bytes: PNG.length });
    expect(r.body.totals.physicalBytes).toBe(2 * f.length + other.length + 2048 + PNG.length);
    expect(r.body.totals.uniqueBytes).toBe(f.length + other.length + 2048 + PNG.length);
    expect(r.body.totals.duplicateBytes).toBe(f.length);
    expect(r.body.integrity).toEqual({ missingContent: 0, orphanContent: 0, sizeMismatch: 0 });
    expect(r.body.notStored.map((n: { key: string }) => n.key)).toContain('einvoice_xml');
    expect(JSON.stringify(r.body)).not.toMatch(/gizli-tedarikci|dekont\.pdf|rapor\.pdf/);
    for (const who of ['patron', 'finans1']) expect((await (await login(app, `${who}@${t.slug}.test`)).get('/api/kurulum/depolama')).status).toBe(403);
  });

  it('bütünlük: içeriği olmayan belge ve boyut uyuşmazlığı ayrı raporlanır; başarısız yüklemeler kodlarıyla sayılır', async () => {
    const t = await freshTenant('dp2');
    const a = await login(app, `finans1@${t.slug}.test`);
    const y = await login(app, `yonetici@${t.slug}.test`);
    const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!.id;
    const j = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '100', accountId: bank, category: 'Temizlik' });
    const ok = await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', pdf('b1'), 'a.pdf');
    expect(ok.status).toBe(201);
    // Yarım kalmış (içeriksiz) belge ve bozuk boyut: sentetik olarak sahip rolüyle
    await t.db.document.create({ data: { tenantId: t.tenantId, businessId: t.businesses.A, journalId: j.body.id, kind: 'OTHER', fileName: 'yarim.pdf', mimeType: 'application/pdf', size: 10, sha256: 'y'.repeat(64) } });
    await t.db.$executeRawUnsafe(`UPDATE document SET size = size + 1 WHERE id = '${ok.body.id}'`);
    // Başarısız yüklemeler: tür hatası, aynı dosya, kota
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', Buffer.from('düz metin'), 'x.txt')).status).toBe(422);
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', pdf('b1'), 'a.pdf')).status).toBe(409);
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '0' });
    expect((await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', pdf('b2'), 'b.pdf')).status).toBe(422);
    const r = await y.get('/api/kurulum/depolama');
    expect(r.body.integrity).toEqual({ missingContent: 1, orphanContent: 0, sizeMismatch: 1 });
    const codes = Object.fromEntries(r.body.failedUploads30d.map((f: { code: string; count: number }) => [f.code, f.count]));
    expect(codes).toMatchObject({ FILE_TYPE: 1, DUPLICATE_DOCUMENT: 1, QUOTA_EXCEEDED: 1 });
  });

  it('kota dolunca mevcut belgeler açılır ve kaldırılabilir; finans kaydı girilebilir; lisans kartı "sınıra yakın" uyarır', async () => {
    const t = await freshTenant('dp3');
    const a = await login(app, `finans1@${t.slug}.test`);
    const y = await login(app, `yonetici@${t.slug}.test`);
    const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!.id;
    const j = await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '100', accountId: bank, category: 'Temizlik' });
    const d = await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'RECEIPT').attach('file', pdf('c1', 900), 'c.pdf');
    expect(d.status).toBe(201);
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '1' });
    const lic = (await y.get('/api/kurulum/lisans')).body.items.find((i: { kind: string }) => i.kind === 'documentMb');
    expect(lic).toMatchObject({ used: 1, limit: 1, full: true });
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '0' });
    const dl = await a.get(`/api/belgeler/${d.body.id}/indir`);
    expect(dl.status).toBe(200);
    expect(Buffer.from(dl.body).length).toBe(pdf('c1', 900).length);
    // Finansal kayıt belge kotasından etkilenmez
    expect((await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-09', amount: '50', accountId: bank, category: 'Temizlik' })).status).toBe(201);
    expect((await a.post(`/api/belgeler/${d.body.id}/kaldir`).send({ reason: 'Sınır testi kaldırma' })).status).toBe(201);
    // Kaldırma içeriği silmez (alan geri kazanılmaz, bilgi korunur)
    expect(await t.db.documentContent.count({ where: { tenantId: t.tenantId } })).toBe(1);
    // Sınıra yakın uyarısı: %80
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '5' });
    const big = await a.post('/api/belgeler').field('journalId', j.body.id).field('kind', 'INVOICE').attach('file', pdf('c2', 3000), 'd.pdf');
    expect(big.status).toBe(201);
    const near = (await y.get('/api/kurulum/lisans')).body.items.find((i: { kind: string }) => i.kind === 'documentMb');
    expect(near).toMatchObject({ used: 4, limit: 5, full: false, near: true });
  });
});
