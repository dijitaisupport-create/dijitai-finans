/**
 * e-Fatura (UBL-TR) dosya aktarımı — gerçek PostgreSQL + HTTP API. Örnek dosyalar sentetiktir.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const DIR = join(__dirname, '../../../docs/ornek-dosyalar/e-fatura');
const ELEC = readFileSync(join(DIR, 'gelen-elektrik-sentetik.xml'));
const TEV = readFileSync(join(DIR, 'gelen-temizlik-tevkifatli-sentetik.xml'));
type Agent = Awaited<ReturnType<typeof login>>;

const upload = (a: Agent, businessId: string, files: [Buffer, string][], direction = 'IN') => {
  let r = a.post('/api/e-fatura/yukle').field('businessId', businessId).field('direction', direction);
  for (const [buf, name] of files) r = r.attach('files', buf, name);
  return r;
};
const cat = async (a: Agent, name: string) => (await a.get('/api/gider-kalemleri')).body.items.find((c: { name: string }) => c.name === name).id as string;

describe('e-Fatura aktarımı', () => {
  it('XML yüklenir, aynı ETTN ikinci kez havuza girmez; onayla gider KDV hariç, borç KDV dahil kaydedilir; yeni cari VKN ile açılır', async () => {
    const t = await freshTenant('efatura');
    const a = await login(app, `finans1@${t.slug}.test`);
    const r1 = await upload(a, t.businesses.A, [[ELEC, 'elektrik.xml']]);
    expect(r1.status).toBe(201);
    expect(r1.body.created).toHaveLength(1);
    expect(r1.body.created[0].counterpartyMatched).toBe(false);
    // Aynı dosya tekrar (ZIP içinde de olsa) mükerrer sayılır
    const zip = new JSZip();
    zip.file('klasor/elektrik.xml', ELEC);
    zip.file('notlar.pdf', 'pdf');
    const r2 = await upload(a, t.businesses.A, [[await zip.generateAsync({ type: 'nodebuffer' }), 'nette.zip']]);
    expect(r2.body.created).toHaveLength(0);
    expect(r2.body.duplicates).toHaveLength(1);

    const id = r1.body.created[0].id;
    const d = (await a.get(`/api/e-fatura/${id}`)).body;
    expect(d).toMatchObject({ taxExclusive: '6500.00', taxAmount: '1300.00', payable: '7800.00', vatEffect: '1300.00', partyTaxId: '9990001112', dueDate: '2026-11-30' });

    // Cari ve kalem zorunlu
    expect((await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: key(), categoryId: await cat(a, 'Elektrik') })).body.code).toBe('COUNTERPARTY_REQUIRED');
    expect((await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: key(), createCounterparty: true })).body.code).toBe('CATEGORY_REQUIRED');
    const k = key();
    const ok = await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: k, createCounterparty: true, categoryId: await cat(a, 'Elektrik') });
    expect(ok.status).toBe(201);
    // Aynı istek tekrar: yeni kayıt yok
    const again = await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: k, createCounterparty: true, categoryId: await cat(a, 'Elektrik') });
    expect(again.body).toMatchObject({ id: ok.body.id, created: false });
    expect((await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: key(), createCounterparty: true, categoryId: await cat(a, 'Elektrik') })).status).toBe(409);

    const j = (await a.get(`/api/hareketler/${ok.body.id}`)).body;
    const byKind = (k: string) => j.lines.filter((l: { kind: string }) => l.kind === k).map((l: { amount: string }) => Number(l.amount));
    expect(byKind('OPEX')).toEqual([6500]);
    expect(byKind('VAT')).toEqual([1300]);
    expect(byKind('PAYABLE')).toEqual([-7800]);
    const payableOf = async (cpId: string) => Math.abs(Number(((await a.get('/api/cariler')).body.items as { id: string; payable: string }[]).find((c) => c.id === cpId)!.payable));
    const cps = (await a.get('/api/cariler')).body.items as { id: string; name: string; hasTaxId: boolean; kind: string }[];
    const cp = cps.find((c) => c.name === d.partyName)!;
    expect(cp).toMatchObject({ kind: 'SUPPLIER', hasTaxId: true });
    expect((await a.get(`/api/cariler/${cp.id}`)).body.taxId).toBe('9990001112');
    expect(await payableOf(cp.id)).toBe(7800);

    // Geri al: ters kayıt oluşur, fatura bekleyene döner; yeniden kaydedilebilir
    const undo = await a.post(`/api/e-fatura/${id}/geri-al`).send({ reason: 'Yanlış kalem seçildi' });
    expect(undo.status).toBe(201);
    expect(undo.body.reversalId).toBeTruthy();
    expect((await a.get(`/api/e-fatura/${id}`)).body.status).toBe('PENDING');
    const ok2 = await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: key(), counterpartyId: cp.id, categoryId: await cat(a, 'Diğer gider') });
    expect(ok2.status).toBe(201);
    expect(ok2.body.id).not.toBe(ok.body.id);
    expect(await payableOf(cp.id)).toBe(7800);
  });

  it('tevkifatlı faturada borç ödenecek tutardır (10.600), gider 10.000; öneri aynı carinin son kalemidir; yok sayılan kaydedilmez', async () => {
    const t = await freshTenant('tevkifat');
    const a = await login(app, `finans1@${t.slug}.test`);
    const cp = (await a.post('/api/cariler').send({ name: 'Başka Ad Temizlik', kind: 'SUPPLIER', taxId: '9990003334' })).body.id;
    const up = await upload(a, t.businesses.A, [[TEV, 'temizlik.xml'], [Buffer.from('<x/>'), 'bozuk.xml'], [Buffer.from('a;b'), 'liste.csv']]);
    expect(up.body.created).toHaveLength(1);
    expect(up.body.errors).toHaveLength(2);
    const id = up.body.created[0].id;
    const d = (await a.get(`/api/e-fatura/${id}`)).body;
    // VKN ile eşleşir (ad farklı olsa da)
    expect(d.counterparty?.id).toBe(cp);
    expect(d).toMatchObject({ withholding: '1400.00', payable: '10600.00', vatEffect: '600.00', typeCode: 'TEVKIFAT' });
    const ok = await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: key(), counterpartyId: cp, categoryId: await cat(a, 'Temizlik'), branchId: t.branches.find((b) => b.code === 'KF-01')!.id });
    expect(ok.status).toBe(201);
    const j = (await a.get(`/api/hareketler/${ok.body.id}`)).body;
    const sum = (k: string) => j.lines.filter((l: { kind: string }) => l.kind === k).reduce((s: number, l: { amount: string }) => s + Number(l.amount), 0);
    expect(sum('OPEX')).toBe(10000);
    expect(sum('VAT')).toBe(600);
    expect(sum('PAYABLE')).toBe(-10600);

    // Yok say → kaydedilemez; geri al → bekleyene döner
    const t2 = await freshTenant('yoksay');
    const b = await login(app, `finans1@${t2.slug}.test`);
    const id2 = (await upload(b, t2.businesses.A, [[ELEC, 'e.xml']])).body.created[0].id;
    expect((await b.post(`/api/e-fatura/${id2}/yoksay`).send({ reason: 'kısa' })).status).toBe(400);
    expect((await b.post(`/api/e-fatura/${id2}/yoksay`).send({ reason: 'Luca üzerinden zaten işlendi' })).status).toBe(201);
    expect((await b.post(`/api/e-fatura/${id2}/onayla`).send({ idempotencyKey: key(), createCounterparty: true, categoryId: await cat(b, 'Elektrik') })).body.code).toBe('IGNORED');
    expect((await b.get('/api/e-fatura?status=IGNORED')).body.items).toHaveLength(1);
    expect((await b.post(`/api/e-fatura/${id2}/geri-al`).send({ reason: 'Yanlışlıkla yok sayıldı' })).body.reversalId).toBeNull();
  });

  it('masraf kartına bağlanan fatura dönemi kapatır; aynı dönem ikinci kez gider olmaz', async () => {
    const t = await freshTenant('efkart');
    const a = await login(app, `finans1@${t.slug}.test`);
    const cp = (await a.post('/api/cariler').send({ name: 'Örnek Elektrik Dağıtım A.Ş.', kind: 'SUPPLIER', taxId: '9990001112' })).body.id;
    const card = (await a.post('/api/masraf-kartlari').send({ name: 'Kafe elektrik', businessId: t.businesses.A, branchId: t.branches.find((b) => b.code === 'KF-01')!.id, categoryId: await cat(a, 'Elektrik'), counterpartyId: cp, dueDay: 20, amountMode: 'ESTIMATED', amount: '6000', startMonth: '2026-10' })).body.id;
    const id = (await upload(a, t.businesses.A, [[ELEC, 'e.xml']])).body.created[0].id;
    const d = (await a.get(`/api/e-fatura/${id}`)).body;
    expect(d.counterparty.id).toBe(cp);
    expect(d.recurringCards.map((c: { id: string }) => c.id)).toEqual([card]);
    expect(d.suggestion.categoryId).toBe(await cat(a, 'Elektrik'));
    const ok = await a.post(`/api/e-fatura/${id}/onayla`).send({ idempotencyKey: key(), recurringExpenseId: card });
    expect(ok.status).toBe(201);
    const j = (await a.get(`/api/hareketler/${ok.body.id}`)).body;
    expect(j.lines.find((l: { kind: string }) => l.kind === 'OPEX')).toMatchObject({ category: 'Elektrik' });
    const period = d.issueDate.slice(0, 7);
    const cal = (await a.get(`/api/masraf-kartlari/takvim?month=${period}`)).body;
    expect(cal.items.find((i: { card: { id: string } }) => i.card.id === card).status).toBe('RECORDED');
    // Aynı dönem elle ikinci kez kaydedilemez
    const rec = await a.post(`/api/masraf-kartlari/${card}/kaydet`).send({ period, date: d.issueDate, amount: '6500', mode: 'ACCRUED', idempotencyKey: key() });
    expect(rec.status).toBe(409);
  });

  it('Patron ve kapsam dışı kullanıcı erişemez; diğer müşteri faturayı göremez; para birimi TRY değilse aktarılmaz', async () => {
    const t = await freshTenant('efyetki');
    const a = await login(app, `finans1@${t.slug}.test`);
    const id = (await upload(a, t.businesses.A, [[ELEC, 'e.xml']])).body.created[0].id;
    const p = await login(app, `patron@${t.slug}.test`);
    for (const r of [await p.get('/api/e-fatura'), await p.get(`/api/e-fatura/${id}`), await upload(p, t.businesses.A, [[TEV, 't.xml']])]) {
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain('9990001112');
    }
    const f2 = await login(app, `finans2@${t.slug}.test`); // yalnız B ve D
    expect((await f2.get(`/api/e-fatura/${id}`)).status).toBe(404);
    expect((await upload(f2, t.businesses.A, [[TEV, 't.xml']])).status).toBe(403);
    expect((await f2.get('/api/e-fatura')).body.items).toHaveLength(0);
    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    expect((await other.get(`/api/e-fatura/${id}`)).status).toBe(404);
    // Diğer müşteri aynı ETTN'li faturayı kendi havuzuna yükleyebilir (müşteri bazında tekil)
    expect((await upload(other, t2.businessId, [[ELEC, 'e.xml']])).body.created).toHaveLength(1);

    const usd = ELEC.toString('utf8').replace(/currencyID="TRY"/g, 'currencyID="USD"').replace(/<cbc:DocumentCurrencyCode>TRY/, '<cbc:DocumentCurrencyCode>USD').replace(/7D1A2B3C/i, '7D1A2B3D');
    const u = await upload(a, t.businesses.A, [[Buffer.from(usd), 'usd.xml']]);
    expect(u.body.created).toHaveLength(0);
    expect(u.body.errors[0].message).toContain('kur');
  });
});
