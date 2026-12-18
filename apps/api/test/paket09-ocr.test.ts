/**
 * Paket 09.3/09.4: alan doğrulaması taslağa yazılır (sarı uyarı, değer kendiliğinden düzeltilmez); PDF ve HEIC okunur;
 * aynı fatura fotoğraf + PDF veya e-Fatura (XML) olarak geldiyse işaretlenir. Okuyucu taklidi, gerçek PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, login, makeApp } from './helpers';
import { OcrService } from '../src/documents/ocr.service';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ OCR_ENABLED: 'on' });
});
afterAll(async () => {
  await app?.close();
});

const PW = 'Sube-Parola-2026!';
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}`)]);
const pdf = (seed: string) => Buffer.from(`%PDF-1.4\n% sentetik ${seed}\n`);
const heic = (seed: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypheic'), Buffer.alloc(4), Buffer.from(`sentetik-${seed}`)]);
const FIS = (vat: string) => `ORNEK TEMIZLIK TIC. LTD. STI.
VKN 1234567890
TARIH 17.12.2026 SAAT 10:41
FIS NO 0042
DETERJAN %20 60,00
SUNGER %20 40,62
TOPKDV ${vat}
TOPLAM 100,62
NAKIT 100,62`;
const INVOICE = `ORNEK HIZMET A.S.
VKN 1234567890
FATURA NO: ABC2026000000123
TARIH 16.12.2026
DANISMANLIK HIZMETI %20 1.200,00
KDV %20 200,00
GENEL TOPLAM 1.200,00`;

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = t.branches.find((b) => b.code === 'KF-01')!;
  const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
  await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false });
  await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0, ocrMonthlyLimit: null });
  const email = `p9-${t.slug}@sube.test`;
  expect((await y.post('/api/kullanicilar').send({ email, name: 'Personel (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] })).status).toBe(201);
  const a = request.agent(app.getHttpServer());
  expect((await a.post('/api/auth/giris').send({ email, password: PW })).status).toBe(200);
  return { t, y, a, br };
}
const waitDraft = async (a: ReturnType<typeof request.agent>, id: string) => {
  for (let i = 0; i < 60; i++) {
    const r = await a.get(`/api/sube/taslak/${id}`);
    if (r.body.status !== 'READING') return r.body;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('Taslak okunmadı');
};

describe('Paket 09 belge okuma', () => {
  it('REGRESYON: yanlış okunan KDV (26,37 / beklenen 16,77) taslakta sarı uyarı; tutar ve KDV kendiliğinden değişmez', async () => {
    const { a } = await setup('p9-kdv');
    app.get(OcrService).recognizer = async () => ({ text: FIS('26,37'), lines: [{ text: 'TOPKDV 26,37', conf: 64 }] });
    const up = await a.post('/api/sube/belgeden-masraf').attach('file', png('kdv'), 'fis.png');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const d = await waitDraft(a, up.body.id);
    expect(d.status).toBe('READY');
    const v = d.suggestion.validation;
    const vat = v.fields.find((f: { key: string }) => f.key === 'vatAmounts');
    expect(vat).toMatchObject({ value: '26.37', status: 'WARN', expected: '16.77', engineConf: 64 });
    expect(d.suggestion.amount).toBe('100.62');
  });

  it('PDF ve HEIC kabul edilir ve okuma kuyruğuna girer (eskiden PDF atlanıyordu)', async () => {
    const { t, a } = await setup('p9-pdf');
    app.get(OcrService).recognizer = async () => FIS('16,77');
    for (const [buf, name] of [[pdf('1'), 'fis.pdf'], [heic('1'), 'IMG_0001.HEIC']] as const) {
      const up = await a.post('/api/sube/belgeden-masraf').attach('file', buf, name);
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const d = await waitDraft(a, up.body.id);
      expect(d.status).toBe('READY');
      expect(d.suggestion.amount).toBe('100.62');
    }
    const jobs = await t.db.ocrJob.findMany({ where: { tenantId: t.tenantId } });
    expect(jobs.map((j) => j.status).sort()).toEqual(['DONE', 'DONE']);
    const docs = await t.db.document.findMany({ where: { tenantId: t.tenantId }, select: { mimeType: true } });
    expect(docs.map((d) => d.mimeType).sort()).toEqual(['application/pdf', 'image/heic']);
  });

  it('aynı fatura PDF ve fotoğraf olarak gelirse ikincisi benzer belge olarak işaretlenir (kayıt birleştirilmez)', async () => {
    const { t, a } = await setup('p9-cift');
    app.get(OcrService).recognizer = async () => INVOICE;
    const u1 = await a.post('/api/sube/belgeden-masraf').attach('file', pdf('inv'), 'fatura.pdf');
    await waitDraft(a, u1.body.id);
    const u2 = await a.post('/api/sube/belgeden-masraf').attach('file', png('inv-foto'), 'fatura-foto.png');
    await waitDraft(a, u2.body.id);
    const docs = await t.db.document.findMany({ where: { tenantId: t.tenantId }, orderBy: { createdAt: 'asc' } });
    expect(docs).toHaveLength(2);
    expect(docs[1].duplicateOfId).toBe(docs[0].id);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DUPLICATE_DOCUMENT' } })).toBeGreaterThanOrEqual(1);
  });

  it('e-Fatura (XML) kaydı varsa finansal alanlar XML’den alınır, farklar not edilir ve belge işaretlenir', async () => {
    const { t, a } = await setup('p9-xml');
    const biz = (await t.db.business.findFirstOrThrow({ where: { tenantId: t.tenantId } })).id;
    await t.db.eInvoice.create({ data: { tenantId: t.tenantId, businessId: biz, direction: 'IN', ettn: '11111111-2222-3333-4444-555555555555', number: 'ABC2026000000123', issueDate: new Date('2026-12-16'), currency: 'TRY', partyName: 'Örnek Hizmet A.Ş. (sentetik)', partyTaxId: '1234567890', taxExclusive: '1000', taxAmount: '200', withholding: '0', payable: '1200', lines: [], notes: [], source: 'NETTE', fileName: 'x.xml', fileSha256: 'sentetik-xml' } });
    // Okuma tarihi yanlış okumuş (16 yerine 18)
    app.get(OcrService).recognizer = async () => INVOICE.replace('16.12.2026', '18.12.2026');
    const up = await a.post('/api/sube/belgeden-masraf').attach('file', png('xml'), 'fatura.png');
    await waitDraft(a, up.body.id);
    const doc = await t.db.document.findFirstOrThrow({ where: { tenantId: t.tenantId } });
    const ex = doc.extracted as { date: string; total: string; structured: { source: string; differences: string[] } };
    expect(ex.structured.source).toBe('XML');
    expect(ex.date).toBe('2026-12-16');
    expect(ex.total).toBe('1200.00');
    expect(ex.structured.differences.join(' ')).toMatch(/Okunan tarih 2026-12-18/);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DUPLICATE_DOCUMENT', refId: doc.id } })).toBe(1);
  });
});
