/**
 * Paket 09.7: belgedeki ürün satırları kalıcı kayıt olur; çok kategorili fiş kasadan BİR KEZ düşer, gider başlıklara ayrı
 * yansır; düzenli masraf masraf kartıyla eşleşir ve aynı kart + ay ikinci kez girilemez; OCR masrafı merkez onayına düşer;
 * OCR kapalıyken elle masraf çalışır. Okuyucu taklidi, gerçek PostgreSQL, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp } from './helpers';
import { OcrService } from '../src/documents/ocr.service';

let app: NestExpressApplication;
let appOff: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp({ OCR_ENABLED: 'on' });
  appOff = await makeApp({ OCR_ENABLED: 'off' });
});
afterAll(async () => {
  await app?.close();
  await appOff?.close();
});

const PW = 'Masraf-Satir-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const trDate = today.split('-').reverse().join('.');
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}-${Math.random()}`)]);
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const MARKET = `ORNEK MARKET TIC. LTD. STI.
TARIH ${trDate} SAAT 10:41
FIS NO 0077
DETERJAN 5 LT 2 X 250,00 500,00
SUT 1 LT 10 X 30,00 300,00
KARTON BARDAK 3 X 150,00 450,00
TOPLAM 1.250,00
NAKIT 1.250,00`;
const ELEKTRIK = `ORNEK ELEKTRIK DAGITIM A.S.
VKN 1234567890
ABONE NO: 4001234567
FATURA NO: ELK2026000000123
TARIH ${trDate}
ODENECEK TUTAR 2.345,60
GENEL TOPLAM 2.345,60`;

async function setup(a0: NestExpressApplication, label: string) {
  const t = await freshTenant(label);
  const y = await login(a0, `yonetici@${t.slug}.test`);
  const br = t.branches.find((b) => b.code === 'KF-01')!;
  const cash = t.accounts.find((a) => a.branchId === br.id && a.kind === 'CASH' && !a.informal)!;
  ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
  if (a0 === app) ok(await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0, ocrMonthlyLimit: null }), 200);
  const email = `ms-${t.slug}@sube.test`;
  ok(await y.post('/api/kullanicilar').send({ email, name: 'Personel (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
  const s = request.agent(a0.getHttpServer());
  ok(await s.post('/api/auth/giris').send({ email, password: PW }), 200);
  const cat = async (name: string) => (await t.db.expenseCategory.findFirst({ where: { tenantId: t.tenantId, name } }))?.id ?? ok(await y.post('/api/gider-kalemleri').send({ name, kind: 'OPEX' })).id;
  return { t, y, s, br, cash, cat };
}
const waitDraft = async (s: request.Agent, id: string) => {
  for (let i = 0; i < 80; i++) {
    const r = await s.get(`/api/sube/taslak/${id}`);
    if (r.body.status !== 'READING') return r.body;
    await new Promise((x) => setTimeout(x, 100));
  }
  throw new Error('Taslak okunmadı');
};
const bal = async (t: Awaited<ReturnType<typeof freshTenant>>, id: string) =>
  (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND "moneyAccountId" = ${id}::uuid`)[0].s;

describe('Paket 09.7 ürün satırları ve masraf kartı', () => {
  it('çok kategorili market fişi: satırlar kalıcı, merkez onayına düşer, kasa bir kez 1.250 düşer, gider üç başlıkta', async () => {
    const { t, y, s, cash, cat } = await setup(app, 'ms-cok');
    const tem = await cat('Temizlik'); // örnek veride var
    const mut = await cat('Mutfak malzemesi');
    const amb = await cat('Ambalaj ve sarf');
    app.get(OcrService).recognizer = async () => MARKET;
    const up = ok(await s.post('/api/sube/belgeden-masraf').attach('file', png('m'), 'fis.jpg'));
    const d = await waitDraft(s, up.id);
    expect(d.status).toBe('READY');
    const lines = d.suggestion.lines as { name: string; total: string; categoryId: string; unit: string; categoryReason?: string }[];
    expect(lines.map((l) => [l.total, l.categoryId])).toEqual([['500.00', tem], ['300.00', mut], ['450.00', amb]]);
    expect(lines[0].unit).toBe('lt');
    const body = lines.map(({ categoryReason: _r, ...l }: { categoryReason?: string }) => l);
    // Satır toplamı tutmazsa reddedilir (uydurma düzeltme yok)
    const bad = await s.post(`/api/sube/taslak/${up.id}/gonder`).send({ idempotencyKey: key(), amount: '1300', categoryId: tem, description: 'Market alışverişi', paidFrom: 'CASH', lines: body });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('LINES_TOTAL');
    const sent = ok(await s.post(`/api/sube/taslak/${up.id}/gonder`).send({ idempotencyKey: key(), amount: '1250', categoryId: tem, description: 'Market alışverişi', paidFrom: 'CASH', lines: body }));
    expect(sent.status).toBe('PENDING'); // OCR masrafı merkez onayına düşer
    expect(await t.db.branchExpenseLine.count({ where: { expenseId: sent.id } })).toBe(3);
    const before = await bal(t, cash.id);
    ok(await y.post(`/api/sube-onaylari/${sent.id}/onayla`).send({}), 200);
    expect(Number(await bal(t, cash.id)) - Number(before)).toBe(-1250);
    const e = await t.db.branchExpense.findUniqueOrThrow({ where: { id: sent.id } });
    const jl = await t.db.journalLine.findMany({ where: { journalId: e.journalId! } });
    expect(jl.filter((l) => l.moneyAccountId === cash.id)).toHaveLength(1);
    expect(jl.filter((l) => l.kind === 'OPEX').map((l) => [l.category, l.amount.toFixed(2)]).sort()).toEqual([['Ambalaj ve sarf', '450.00'], ['Mutfak malzemesi', '300.00'], ['Temizlik', '500.00']]);
    // Tekrar onay ikinci kayıt oluşturmaz
    expect((await y.post(`/api/sube-onaylari/${sent.id}/onayla`).send({})).status).toBe(409);
    // Merkez listesinde satırlar başlık adlarıyla görünür
    const list = ok(await y.get('/api/sube-onaylari?durum=ALL'), 200);
    const row = list.items.find((x: { id: string }) => x.id === sent.id);
    expect(row.lines.map((l: { category: string }) => l.category)).toEqual(['Temizlik', 'Mutfak malzemesi', 'Ambalaj ve sarf']);
  });

  it('elektrik faturası abone no ile şubenin masraf kartına eşleşir; onayda kart dönemi kaydedilir, aynı kart + ay ikinci kez girilemez', async () => {
    const { t, y, s, br, cat } = await setup(app, 'ms-kart');
    const ele = await cat('Elektrik');
    const cp = ok(await y.post('/api/cariler').send({ name: 'Örnek Elektrik Dağıtım A.Ş. (sentetik)', kind: 'SUPPLIER', taxId: '1234567890' })).id;
    const month = today.slice(0, 7);
    const card = ok(await y.post('/api/masraf-kartlari').send({ name: 'Elektrik — Kafe (sentetik)', businessId: t.businesses.A, branchId: br.id, categoryId: ele, counterpartyId: cp, dueDay: 28, amountMode: 'ESTIMATED', startMonth: month, cardKind: 'SUBSCRIPTION', contractNo: '4001234567' })).id;
    app.get(OcrService).recognizer = async () => ELEKTRIK;
    const up = ok(await s.post('/api/sube/belgeden-masraf').attach('file', png('e'), 'fatura.jpg'));
    const d = await waitDraft(s, up.id);
    expect(d.suggestion.card).toMatchObject({ cardId: card, categoryId: ele, recorded: false, pending: true });
    const sent = ok(await s.post(`/api/sube/taslak/${up.id}/gonder`).send({ idempotencyKey: key(), amount: '2345,60', categoryId: ele, description: 'Elektrik faturası', paidFrom: 'CASH', useCard: true }));
    expect(sent.status).toBe('PENDING');
    // Aynı kart + ay için ikinci masraf: öneri "kaydedilmiş" olarak gelir; zorlansa da reddedilir
    const up2 = ok(await s.post('/api/sube/belgeden-masraf').attach('file', png('e2'), 'fatura2.jpg'));
    const d2 = await waitDraft(s, up2.id);
    expect(d2.suggestion.card).toMatchObject({ cardId: card, recorded: true });
    const again = ok(await s.post(`/api/sube/taslak/${up2.id}/gonder`).send({ idempotencyKey: key(), amount: '2345,60', categoryId: ele, description: 'Elektrik faturası', paidFrom: 'CASH', useCard: true }));
    expect((await t.db.branchExpense.findUniqueOrThrow({ where: { id: again.id } })).recurringExpenseId).toBeNull();
    ok(await y.post(`/api/sube-onaylari/${sent.id}/onayla`).send({}), 200);
    const j = await t.db.journal.findMany({ where: { tenantId: t.tenantId, recurringExpenseId: card } });
    expect(j).toHaveLength(1);
    expect(j[0].recurringPeriod).toBe(month);
    // Merkez kartı aynı ay için ayrıca girmeye çalışırsa reddedilir (mükerrer masraf kartı kaydı yok)
    const dup = await y.post(`/api/masraf-kartlari/${card}/kaydet`).send({ period: month, date: today, amount: '2345,60', mode: 'ACCRUED', idempotencyKey: key() });
    expect(dup.status).toBe(409);
  });

  it('OCR kapalıyken elle masraf eksiksiz çalışır (satırsız, tek başlık)', async () => {
    const { t, s, cat } = await setup(appOff, 'ms-kapali');
    const tem = await cat('Temizlik malzemesi');
    const r = ok(await s.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '120').field('categoryId', tem).field('description', 'Sünger').field('paidFrom', 'CASH').attach('file', png('k'), 'fis.jpg'));
    expect(['PENDING', 'APPROVED']).toContain(r.status);
    expect(await t.db.branchExpenseLine.count({ where: { expenseId: r.id } })).toBe(0);
    expect(await t.db.ocrJob.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });
});
