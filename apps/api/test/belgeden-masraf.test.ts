/**
 * Paket 05: fotoğraftan masraf taslağı. Okunan alanlar ve öneriler yalnız taslaktır; belgeden gelen masraf limit içinde
 * olsa bile merkez onayı olmadan deftere yazılmaz. Gerçek PostgreSQL + HTTP API, sentetik veri, okuyucu taklidi.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';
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
const RECEIPT = `ORNEK TEMIZLIK TIC LTD STI (SENTETIK)
KADIKOY V.D. VKN: 1234567890
TARIH: 14.12.2026 SAAT: 13:45
FIS NO: 0042
2 AD X 45,00
DETERJAN 1 KG %20 *90,00
SUNGER %20 *30,00
KDV %20 *20,00
TOPKDV *20,00
TOPLAM *120,00
NAKIT *120,00`;

async function setup(label: string, ocr = true) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = t.branches.find((b) => b.code === 'KF-01')!;
  const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
  // Limit 500, belge sınırı 0: elle girilen 120 TL'lik belgeli masraf kendiliğinden onaylanırdı
  await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '500', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false });
  await y.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true });
  if (ocr) await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0, ocrMonthlyLimit: null });
  const email = `ali-${t.slug}@sube.test`;
  expect((await y.post('/api/kullanicilar').send({ email, name: 'Ali (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] })).status).toBe(201);
  const a = request.agent(app.getHttpServer());
  expect((await a.post('/api/auth/giris').send({ email, password: PW })).status).toBe(200);
  const temizlik = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Temizlik' } });
  const kirtasiye = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Kırtasiye' } });
  return { t, y, a, br, cash, temizlik, kirtasiye };
}

const waitDraft = async (a: ReturnType<typeof request.agent>, id: string) => {
  for (let i = 0; i < 50; i++) {
    const r = await a.get(`/api/sube/taslak/${id}`);
    if (r.body.status !== 'READING') return r;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('Taslak okunmadı');
};

describe('Belgeden masraf taslağı', () => {
  it('fotoğraf → okunan alanlar ve öneriler → personel gönderir → limit içinde olsa da merkez onayı → onayda cari ve belge no deftere', async () => {
    const { t, y, a, temizlik, kirtasiye } = await setup('taslak-ocr');
    const cp = await t.db.counterparty.create({ data: { tenantId: t.tenantId, name: 'Örnek Temizlik Ticaret Ltd. Şti.', kind: 'SUPPLIER', taxId: '1234567890' } });
    app.get(OcrService).recognizer = async () => RECEIPT;
    const journals0 = await t.db.journal.count({ where: { tenantId: t.tenantId } });

    const up = await a.post('/api/sube/belgeden-masraf').attach('file', png('d1'), 'IMG_0001.png');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.status).toBe('READING');
    const d = (await waitDraft(a, up.body.id)).body;
    expect(d.status).toBe('READY');
    expect(d.read.total).toMatchObject({ value: '120.00', confidence: 95 });
    expect(d.read.taxId).toMatchObject({ value: '1234567890', confidence: 92 });
    expect(d.read.lines.value).toHaveLength(2);
    expect(d.read.lines.value[0]).toMatchObject({ quantity: '2', unitPrice: '45.00', total: '90.00', vatRate: 20, checked: true });
    expect(d.read.vat.value).toEqual([{ rate: 20, amount: '20.00' }]);
    expect(d.read.paymentMethod.value).toBe('CASH');
    expect(d.suggestion).toMatchObject({ amount: '120.00', date: '2026-12-14', documentNo: '0042', paidFrom: 'CASH' });
    expect(d.suggestion.category).toMatchObject({ categoryId: temizlik.id, name: 'Temizlik' });
    // Personel cari kimliği görmez, yalnız adı ve nedeni
    expect(d.suggestion.counterparty).toEqual({ name: cp.name, confidence: 95, reason: 'VKN aynı' });
    expect(JSON.stringify(d)).not.toContain(cp.id);
    // Henüz defter kaydı yok
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(journals0);
    expect((await a.get('/api/sube/taslaklar')).body.map((x: { id: string }) => x.id)).toContain(d.id);

    // Personel okunan değerleri kabul eder (tarih son 7 gün kuralına uysun diye bugünün tarihi)
    const k = key();
    const body = { idempotencyKey: k, amount: '120.00', categoryId: temizlik.id, description: 'Temizlik malzemesi', paidFrom: 'CASH', documentNo: '0042', useCounterparty: true };
    const s = await a.post(`/api/sube/taslak/${d.id}/gonder`).send(body);
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect(s.body).toMatchObject({ status: 'PENDING', autoApproved: false });
    expect(s.body.reasons[0]).toBe('Belgeden okunan taslak: merkez onayı gerekir');
    // Tekrar gönderim: aynı masraf, ikinci kayıt yok
    expect((await a.post(`/api/sube/taslak/${d.id}/gonder`).send(body)).body.repeated).toBe(true);
    expect((await a.post(`/api/sube/taslak/${d.id}/gonder`).send({ ...body, idempotencyKey: key() })).body.code).toBe('DRAFT_SUBMITTED');
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(journals0);
    const e = await t.db.branchExpense.findUniqueOrThrow({ where: { id: s.body.id } });
    expect(e).toMatchObject({ source: 'DOCUMENT', counterpartyId: cp.id, documentNo: '0042', status: 'PENDING' });
    expect(await t.db.document.count({ where: { branchExpenseId: e.id } })).toBe(1);
    expect((await a.get('/api/sube/taslaklar')).body).toEqual([]);

    // Merkez: okunan alanları görür, başlığı düzeltir ve onaylar
    const list = await y.get('/api/sube-onaylari');
    const item = list.body.items.find((x: { id: string }) => x.id === e.id);
    expect(item).toMatchObject({ source: 'DOCUMENT', documentNo: '0042', counterparty: cp.name });
    expect(item.read.total.value).toBe('120.00');
    expect(list.body.counterparties.map((c: { id: string }) => c.id)).toContain(cp.id);
    const ap = await y.post(`/api/sube-onaylari/${e.id}/onayla`).send({ categoryId: kirtasiye.id, documentNo: 'A-0042' });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    const j = await t.db.journal.findUniqueOrThrow({ where: { id: ap.body.journalId }, include: { lines: true } });
    expect(j).toMatchObject({ documentNo: 'A-0042', counterpartyId: cp.id });
    const opex = j.lines.filter((l) => l.kind === 'OPEX');
    expect(opex.map((l) => l.amount.toFixed(2))).toEqual(['120.00']);
    expect((await t.db.branchExpense.findUniqueOrThrow({ where: { id: e.id } })).categoryId).toBe(kirtasiye.id);
    const audit = await t.db.auditLog.findFirstOrThrow({ where: { tenantId: t.tenantId, action: 'expense_draft.submit' } });
    // Tarih okunan değerden farklı gönderildi (bugün): düzeltme izi alan adıyla kalır
    expect(audit.data).toMatchObject({ fromRead: true, corrected: ['date'] });
    app.get(OcrService).recognizer = null;
  });

  it('okuma kapalıyken taslak elle doldurulur; normal limit kuralları geçerli; vazgeçince belge listeden çıkar', async () => {
    const { t, a, temizlik } = await setup('taslak-elle', false);
    const up = await a.post('/api/sube/belgeden-masraf').attach('file', png('m1'), 'IMG_0002.png');
    expect(up.body).toMatchObject({ status: 'MANUAL', read: null, suggestion: null });
    expect(up.body.note).toContain('okuma kapalı');
    const s = await a.post(`/api/sube/taslak/${up.body.id}/gonder`).send({ idempotencyKey: key(), amount: '120', categoryId: temizlik.id, description: 'Temizlik', paidFrom: 'CASH' });
    // Okuma yok: elle girilmiş belgeli masraf, limit içinde kendiliğinden onaylanır
    expect(s.body).toMatchObject({ status: 'APPROVED', autoApproved: true });
    const e = await t.db.branchExpense.findUniqueOrThrow({ where: { id: s.body.id } });
    expect(e.source).toBe('MANUAL');

    const up2 = await a.post('/api/sube/belgeden-masraf').attach('file', png('m2'), 'IMG_0003.png');
    expect((await a.post(`/api/sube/taslak/${up2.body.id}/vazgec`)).status).toBe(200);
    const doc = await t.db.document.findUniqueOrThrow({ where: { id: up2.body.document.id } });
    expect(doc.removedAt).not.toBeNull();
    expect((await a.post(`/api/sube/taslak/${up2.body.id}/gonder`).send({ idempotencyKey: key(), amount: '1', categoryId: temizlik.id, description: 'Xx', paidFrom: 'CASH' })).body.code).toBe('DRAFT_DISCARDED');
  });

  it('okuma kesin başarısız olursa taslak elle doldurulmaya düşer; başka personel, merkez ve başka müşteri taslağa erişemez', async () => {
    const { t, y, a, br } = await setup('taslak-hata');
    const ocr = app.get(OcrService);
    ocr.recognizer = async () => {
      throw new Error('sentetik okuma hatası');
    };
    const up = await a.post('/api/sube/belgeden-masraf').attach('file', png('h1'), 'IMG_0004.png');
    // Üç deneme: bekleme süresi geçmiş gibi işlenir
    for (let i = 0; i < 4; i++) {
      await new Promise((x) => setTimeout(x, 150));
      await t.db.ocrJob.updateMany({ where: { tenantId: t.tenantId, status: 'QUEUED' }, data: { nextAttemptAt: new Date(0) } });
      await ocr.processTenant(t.tenantId);
    }
    const d = (await a.get(`/api/sube/taslak/${up.body.id}`)).body;
    expect(d.status).toBe('MANUAL');
    expect(d.note).toContain('sentetik okuma hatası');
    ocr.recognizer = null;

    const email = `veli-${t.slug}@sube.test`;
    await y.post('/api/kullanicilar').send({ email, name: 'Veli (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] });
    const b = request.agent(app.getHttpServer());
    await b.post('/api/auth/giris').send({ email, password: PW });
    expect((await b.get(`/api/sube/taslak/${up.body.id}`)).status).toBe(404);
    expect((await b.get('/api/sube/taslaklar')).body).toEqual([]);
    expect((await y.get(`/api/sube/taslak/${up.body.id}`)).status).toBe(403);
    const s2 = await secondTenant();
    const y2 = await login(app, `yonetici@${s2.slug}.test`);
    expect((await y2.get(`/api/sube/taslak/${up.body.id}`)).status).toBe(403);
    // Patron ve finans çalışanı şube taslak uçlarına giremez
    for (const u of [`patron@${t.slug}.test`, `finans1@${t.slug}.test`]) expect((await (await login(app, u)).post('/api/sube/belgeden-masraf')).status).toBe(403);
  });
});
