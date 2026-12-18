/**
 * Paket 08 — belge okuma (OCR) ve masraf ödeme kaynağı.
 * - 15.000 TL kasa + 1.250 TL temizlik fişi (belgeden): onaydan önce 15.000, sonra 13.750. Aynı fişi yeniden eklemek
 *   veya POS slipi eklemek ikinci çıkış üretmez. Şirket kartı, personel cebi ve veresiye şube kasasını azaltmaz.
 * - Z ve POS raporu okuma önerisi gün sonu formunda görünür; girilen tutar değişmez, terminal kendiliğinden atanmaz.
 * - OCR kapalıyken belge eklenir, "otomatik okuma yapılmadı" denir ve elle gün sonu eksiksiz çalışır.
 * Gerçek PostgreSQL + HTTP API; okuma motoru sahte metin döndürür (gerçek belge yok).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { OcrService } from '../src/documents/ocr.service';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
let appOff: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ OCR_ENABLED: 'on' });
  appOff = await makeApp();
});
afterAll(async () => {
  await app?.close();
  await appOff?.close();
});

const PW = 'Sube-OCR-Odeme-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const dayBefore = (d: string, n = 1) => new Date(Date.parse(`${d}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}-${Math.random()}`)]);
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

const CLEANING = `ORNEK TEMIZLIK TIC LTD STI
TARIH 17.12.2026 SAAT 10:15
FIS NO 0042
TEMIZLIK MALZEMESI 1.250,00
TOPLAM 1.250,00
NAKIT 1.250,00`;
const Z = `SENTETIK KAFE LTD STI
Z RAPORU
TARIH 17.12.2026 SAAT 23:41
Z NO: 0187
BRUT SATIS 88.600,00
IADE 350,00
NET TOPLAM 88.250,00`;
const POS = `ORNEK BANKA
TERMINAL NO: PA781234
GUN SONU RAPORU
BATCH NO 42
TOPLAM SATIS 32.500,00
NET TUTAR 32.500,00`;

async function setup(a: NestExpressApplication, label: string, ocr: boolean) {
  const t = await freshTenant(label);
  const y = await login(a, `yonetici@${t.slug}.test`);
  const br = t.branches.find((b) => b.code === 'KF-01')!;
  const cash = t.accounts.find((x) => x.branchId === br.id && x.kind === 'CASH' && !x.informal)!;
  const pos = t.accounts.find((x) => x.branchId === br.id && x.kind === 'POS_PENDING')!;
  ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
  if (ocr) ok(await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0, ocrMonthlyLimit: null }), 200);
  const email = `kasa-${t.slug}@sube.test`;
  ok(await y.post('/api/kullanicilar').send({ email, name: 'Kasa (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
  const z = request.agent(a.getHttpServer());
  ok(await z.post('/api/auth/giris').send({ email, password: PW }), 200);
  const cat = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'Temizlik' } });
  const term = ok(await y.post(`/api/sube-ayarlari/${br.id}/pos-cihazlari`).send({ name: 'Kasa POS', bankName: 'A Bankası', terminalNo: 'TRM0015678', posAccountId: pos.id, activeFrom: dayBefore(today, 30) })).id as string;
  const bal = async () => (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND "moneyAccountId" = ${cash.id}::uuid`)[0].s;
  return { t, y, z, br, cash, pos, cat, term, bal };
}

/** Okuma kuyruğu belge yüklenince hemen başlar; sonucu bekle (sahte okuyucu, gerçek motor çağrılmaz) */
const waitRead = async (t: { db: { document: { findUniqueOrThrow: (a: { where: { id: string } }) => Promise<{ extracted: unknown }> } } }, id: string) => {
  for (let i = 0; i < 60; i++) {
    const d = await t.db.document.findUniqueOrThrow({ where: { id } });
    if (d.extracted && (d.extracted as { source?: string }).source === 'OCR') return d.extracted as Record<string, unknown>;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('Belge okunmadı');
};

const waitDraft = async (a: ReturnType<typeof request.agent>, id: string) => {
  for (let i = 0; i < 60; i++) {
    const r = await a.get(`/api/sube/taslak/${id}`);
    if (r.body.status !== 'READING') return r.body;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('Taslak okunmadı');
};

describe('Paket 08: belgeden masraf ve ödeme kaynağı', () => {
  it('15.000 kasa + 1.250 temizlik fişi: onaydan önce 15.000, sonra 13.750; tekrar fiş ve POS slipi ikinci çıkış üretmez', async () => {
    const { t, y, z, br, cash, cat, bal } = await setup(app, 'ocr-15000', true);
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: dayBefore(today, 2), amount: '15000', accountId: cash.id }));
    const ocr = app.get(OcrService);
    ocr.recognizer = async () => CLEANING;
    const img = png('temizlik');
    const up = ok(await z.post('/api/sube/belgeden-masraf').attach('file', img, 'IMG_1250.jpg'));
    const d = await waitDraft(z, up.id);
    expect(d.read.total).toMatchObject({ value: '1250.00' });
    expect(d.read.time.value).toBe('10:15');
    expect(d.suggestion.paidFrom).toBe('CASH');
    const sent = ok(await z.post(`/api/sube/taslak/${d.id}/gonder`).send({ idempotencyKey: key(), amount: '1.250,00', categoryId: cat.id, description: 'Temizlik malzemesi', paidFrom: 'CASH' }));
    // Belgeden gelen masraf her zaman merkez onayına gider (pilot: kendiliğinden onay kapalı)
    expect(sent.status).toBe('PENDING');
    expect(await bal()).toBe('15000.00');

    // Aynı fiş yeniden: reddedilir, ikinci taslak/çıkış yok
    const again = await z.post('/api/sube/belgeden-masraf').attach('file', img, 'IMG_1250-tekrar.jpg');
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('DUPLICATE_DOCUMENT');
    // Aynı ödemenin POS slipi: ödeme kanıtı olarak eklenir, masraf/çıkış üretmez
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '15000' }));
    ocr.recognizer = async () => 'ORNEK BANKA\nKREDI KARTI SATIS\nTUTAR 1.250,00\nONAY KODU 123456';
    const slip = ok(await z.post('/api/sube/belge').field('docType', 'POS_SLIP').attach('file', png('slip'), 'slip.jpg'));
    expect(slip.docType).toBe('POS_SLIP');
    expect(((await waitRead(t, slip.id)) as { route?: { route: string } }).route?.route).toBe('PAYMENT_PROOF');
    expect(await t.db.branchExpense.count({ where: { tenantId: t.tenantId } })).toBe(1);

    // Merkez onayı: atomik, bir kez
    const [a1, a2] = await Promise.all([y.post(`/api/sube-onaylari/${sent.id}/onayla`).send({}), y.post(`/api/sube-onaylari/${sent.id}/onayla`).send({})]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);
    expect(await bal()).toBe('13750.00');
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, idempotencyKey: `entry:branch-expense:${sent.id}` } })).toBe(1);

    // Aynı tutarda ama farklı (bağımsız) iki fiş: ikisi de kabul edilir, kendiliğinden reddedilmez
    ocr.recognizer = async () => CLEANING.replace('FIS NO 0042', 'FIS NO 0043');
    const other = ok(await z.post('/api/sube/belgeden-masraf').attach('file', png('ikinci-fis'), 'IMG_1251.jpg'));
    expect((await waitDraft(z, other.id)).status).toBe('READY');
    ocr.recognizer = null;
  });

  it('şirket kartı, personel cebi ve veresiye şube kasasını azaltmaz; veresiye tedarikçi seçilmeden onaylanmaz', async () => {
    const { t, y, z, br, cash, cat, bal } = await setup(app, 'ocr-odeme-kaynagi', false);
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: dayBefore(today, 2), amount: '15000', accountId: cash.id }));
    const emp = await t.db.employee.findFirstOrThrow({ where: { tenantId: t.tenantId, branchId: br.id } });
    const send = (fields: Record<string, string>) => {
      let r = z.post('/api/sube/masraf');
      for (const [k, v] of Object.entries({ idempotencyKey: key(), amount: '1250', categoryId: cat.id, description: 'Temizlik malzemesi', ...fields })) r = r.field(k, v);
      return r.attach('file', png(JSON.stringify(fields)), 'fis.jpg');
    };
    const card = ok(await send({ paidFrom: 'COMPANY_CARD' }));
    const mine = ok(await send({ paidFrom: 'EMPLOYEE', employeeId: emp.id }));
    const credit = ok(await send({ paidFrom: 'CREDIT' }));
    for (const e of [card, mine, credit]) expect(e.status).toBe('PENDING');
    ok(await y.post(`/api/sube-onaylari/${card.id}/onayla`).send({}), 200);
    ok(await y.post(`/api/sube-onaylari/${mine.id}/onayla`).send({}), 200);
    const noCp = await y.post(`/api/sube-onaylari/${credit.id}/onayla`).send({});
    expect(noCp.status).toBe(422);
    expect(noCp.body.code).toBe('COUNTERPARTY_REQUIRED');
    const cp = await t.db.counterparty.create({ data: { tenantId: t.tenantId, name: 'Örnek Temizlik Tedarik (sentetik)', kind: 'SUPPLIER' } });
    ok(await y.post(`/api/sube-onaylari/${credit.id}/onayla`).send({ counterpartyId: cp.id }), 200);
    expect(await bal()).toBe('15000.00');
    // Üçü de gider olarak yazıldı (kasa yerine borç)
    const opex = await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind = 'OPEX'`;
    expect(opex[0].s).toBe('3750.00');
    // Şube kasası tanımlı değilse bile kart/cebinden masraf girilebilir; kasa masrafı girilemez
    const bad = await z.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '10').field('categoryId', cat.id).field('description', 'Deneme').field('paidFrom', 'BANKA');
    expect(bad.status).toBe(400);
  });
});

describe('Paket 08: Z ve POS raporu önerisi gün sonunda', () => {
  it('okunan net yalnız öneri: girilen tutar değişmez, terminal kendiliğinden atanmaz', async () => {
    const { t, y, z, br, cash, term } = await setup(app, 'ocr-zpos', true);
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: dayBefore(today, 2), amount: '5000', accountId: cash.id }));
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '5000' }));
    const ocr = app.get(OcrService);
    ocr.recognizer = async () => Z;
    const zd = ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.jpg'));
    expect(zd.ocrNote).toMatch(/öneri/);
    await waitRead(t, zd.id);
    ocr.recognizer = async () => POS;
    const pd = ok(await z.post('/api/sube/belge').field('posTerminalId', term).attach('file', png('pos'), 'pos.jpg'));
    await waitRead(t, pd.id);
    ocr.recognizer = null;

    const form = ok(await z.get('/api/sube/gun-sonu'), 200);
    const zDoc = form.documents.find((d: { docType: string }) => d.docType === 'Z_RAPORU');
    expect(zDoc.suggestion).toMatchObject({ kind: 'Z', fields: { net: '88250.00', refund: '350.00', reportNo: '187', time: '23:41', date: '2026-12-17' } });
    const pDoc = form.documents.find((d: { posTerminalId: string | null }) => d.posTerminalId === term);
    // Rapordaki terminal …1234, seçilen cihaz …5678: cihaz değişmez, yalnız uyarı için son 4 hane döner
    expect(pDoc.suggestion.fields.terminal).toBe('1234');
    expect(JSON.stringify(form)).not.toContain('PA781234');
    expect(form.terminals[0].last4).toBe('5678');

    // Personel kendi tutarlarını girer (öneriden farklı); gönderilen tutarlar aynen kalır
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ idempotencyKey: key(), counted: '7000', cashSales: '2000', pos: [{ terminalId: term, amount: '30000' }], other: [], missingDocs: [] }));
    expect(sent.totals).toMatchObject({ cash: '2000.00', pos: '30000.00', total: '32000.00' });
    const det = ok(await y.get(`/api/sube-gun-sonlari/rapor/${sent.id}`), 200);
    expect(det.terminals[0]).toMatchObject({ terminalId: term, amount: '30000.00' });
    expect(det.documents.find((d: { docType: string }) => d.docType === 'Z_RAPORU').suggestion.fields.net).toBe('88250.00');
    expect(await t.db.document.count({ where: { tenantId: t.tenantId, posTerminalId: term } })).toBe(1);
  });
});

describe('Paket 08: OCR kapalıyken manuel akış', () => {
  it('belge eklenir, okuma yapılmadığı söylenir; gün sonu ve masraf elle tamamlanır', async () => {
    const { t, y, z, br, cash, cat, term, bal } = await setup(appOff, 'ocr-kapali', false);
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: dayBefore(today, 2), amount: '5000', accountId: cash.id }));
    const st = ok(await z.get('/api/sube/durum'), 200);
    expect(st.ocrOn).toBe(false);
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '5000' }));
    const doc = ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z-off'), 'z.jpg'));
    expect(doc.ocrQueued).toBe(false);
    expect(doc.ocrNote).toMatch(/Otomatik okuma yapılmadı/);
    expect(await t.db.ocrJob.count({ where: { tenantId: t.tenantId } })).toBe(0);
    const draft = ok(await z.post('/api/sube/belgeden-masraf').attach('file', png('fis-off'), 'fis.jpg'));
    expect(draft.status).toBe('MANUAL');
    const e = ok(await z.post(`/api/sube/taslak/${draft.id}/gonder`).send({ idempotencyKey: key(), amount: '100', categoryId: cat.id, description: 'Temizlik', paidFrom: 'CASH' }));
    ok(await y.post(`/api/sube-onaylari/${e.id}/onayla`).send({}), 200);
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ idempotencyKey: key(), counted: '6900', cashSales: '2000', pos: [{ terminalId: term, noActivity: true }], other: [], missingDocs: [] }));
    expect(sent.status).toBe('SUBMITTED');
    const dec = ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), 200);
    // 5.000 + 2.000 − 100 = 6.900 → fark yok
    expect(dec.count).toMatchObject({ difference: '0.00' });
    expect(await bal()).toBe('6900.00');
  });
});
