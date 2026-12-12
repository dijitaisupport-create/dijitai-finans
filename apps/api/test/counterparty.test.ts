/**
 * Cariler, borç/alacak yaşlandırması, XLSX aktarımı ve kayıtlı şablonlar — gerçek PostgreSQL + HTTP API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
const BANK_A = 'Merkez Kafe Banka (TL)';

describe('Cariler ve borç/alacak', () => {
  it('vadeli satış + kısmi tahsilat cari bazında yaşlandırılır; toplam = cariler + cari atanmamış', async () => {
    const t = await freshTenant('cari');
    const a = await login(app, `finans1@${t.slug}.test`);
    const biz = t.businesses.A;
    const cust = (await a.post('/api/cariler').send({ name: 'Örnek Toptan Gıda Ltd. Şti.', kind: 'CUSTOMER' })).body.id;
    const supp = (await a.post('/api/cariler').send({ name: 'Örnek Ambalaj', kind: 'SUPPLIER' })).body.id;

    // Vadeli satış müşteri ister; tedarikçi müşteri yerine kullanılamaz
    expect((await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: biz, date: '2026-11-01', amount: '10000' })).status).toBe(400);
    const wrong = await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: biz, date: '2026-11-01', amount: '10000', counterpartyId: supp });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('COUNTERPARTY_KIND');
    // Vade kayıt tarihinden önce olamaz
    expect((await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: biz, date: '2026-11-10', dueDate: '2026-11-01', amount: '1', counterpartyId: cust })).status).toBe(400);

    expect((await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: biz, date: '2026-09-01', dueDate: '2026-09-15', amount: '10000', counterpartyId: cust })).status).toBe(201);
    expect((await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: biz, date: '2026-11-01', dueDate: '2026-11-30', amount: '30000', counterpartyId: cust })).status).toBe(201);
    expect((await a.post('/api/hareketler').send({ type: 'COLLECTION', idempotencyKey: key(), businessId: biz, date: '2026-11-10', amount: '18000', accountId: accountId(t, BANK_A), counterpartyId: cust })).status).toBe(201);
    // Cari atanmamış vadeli gider ve cariye bağlı vadeli gider
    expect((await a.post('/api/hareketler').send({ type: 'EXPENSE_ACCRUED', idempotencyKey: key(), businessId: biz, date: '2026-11-05', amount: '700', category: 'Temizlik' })).status).toBe(201);
    expect((await a.post('/api/hareketler').send({ type: 'COST_ACCRUED', idempotencyKey: key(), businessId: biz, date: '2026-12-01', dueDate: '2027-01-15', amount: '4000', category: 'Satılan ürün maliyeti', counterpartyId: supp })).status).toBe(201);

    const card = (await a.get(`/api/cariler/${cust}?asOf=2026-12-12`)).body;
    expect(card.receivable.balance).toBe('22000.00');
    expect(card.receivable.buckets.d1_30).toBe('22000.00'); // eylül kalemi kapandı, kasım kaleminden 8.000 düştü
    expect(card.receivable.oldestOverdueDays).toBe(12);
    expect(card.statement[0].balance).toBe('22000.00'); // en yeni üstte, yürüyen bakiye

    const s = (await a.get('/api/borc-alacak?asOf=2026-12-12')).body;
    expect(s.payables.ledgerTotal).toBe(s.payables.total.balance);
    expect(s.payables.total.balance).toBe('4700.00');
    expect(s.payables.unassigned.balance).toBe('700.00');
    expect(s.payables.rows.find((r: { counterpartyId: string }) => r.counterpartyId === supp).buckets.notDue).toBe('4000.00');
    expect(s.receivables.rows.find((r: { counterpartyId: string }) => r.counterpartyId === cust).balance).toBe('22000.00');
    expect(s.receivables.ledgerTotal).toBe(s.receivables.total.balance);

    // Gelir ikinci kez oluşmaz: kasım geliri yalnız 30.000 vadeli satış
    const p = (await a.get(`/api/panel?compare=custom&from=2026-11-01&to=2026-11-30&businessId=${biz}`)).body;
    expect(p.kpis.netRevenue.current).toBe('30000.00');

    // Liste bakiyeleri
    const list = (await a.get('/api/cariler')).body.items;
    expect(list.find((c: { id: string }) => c.id === cust)).toMatchObject({ receivable: '22000.00', payable: '0.00' });
  });

  it('kira: 30.000 tahakkuk, 18.000 tahsilat → carinin alacağı 12.000; ters kayıt bakiyeyi geri alır', async () => {
    const t = await freshTenant('cari-kira');
    const a = await login(app, `finans1@${t.slug}.test`);
    const lease = t.leases[0];
    const cust = (await a.post('/api/cariler').send({ name: 'Kiracı Örnek', kind: 'CUSTOMER' })).body.id;
    const acc = t.accounts.find((x) => x.businessId === lease.businessId && x.kind === 'BANK')!;
    await a.post('/api/hareketler').send({ type: 'RENT_ACCRUAL', idempotencyKey: key(), businessId: lease.businessId, date: '2026-11-05', amount: '30000', leaseId: lease.id, counterpartyId: cust });
    const col = await a.post('/api/hareketler').send({ type: 'COLLECTION', idempotencyKey: key(), businessId: lease.businessId, date: '2026-11-20', amount: '18000', accountId: acc.id, leaseId: lease.id, counterpartyId: cust });
    expect(col.status).toBe(201);
    expect((await a.get(`/api/cariler/${cust}?asOf=2026-11-30`)).body.receivable.balance).toBe('12000.00');
    const y = await login(app, `yonetici@${t.slug}.test`);
    expect((await y.post(`/api/hareketler/${col.body.id}/ters-kayit`).send({ reason: 'Yanlış cariye girildi' })).status).toBe(201);
    expect((await a.get(`/api/cariler/${cust}`)).body.receivable.balance).toBe('30000.00');
  });

  it('ad tekrarı, tür değişikliği ve pasif cari kuralları', async () => {
    const t = await freshTenant('cari-kural');
    const a = await login(app, `finans1@${t.slug}.test`);
    const c = (await a.post('/api/cariler').send({ name: 'Örnek Gıda Ltd. Şti.', kind: 'CUSTOMER', taxId: '1234567890' })).body.id;
    const dup = await a.post('/api/cariler').send({ name: '  örnek gıda LTD ŞTİ ', kind: 'SUPPLIER' });
    expect(dup.status).toBe(409);
    expect((await a.post('/api/cariler').send({ name: 'Vergi No Hatalı', kind: 'CUSTOMER', taxId: '123' })).status).toBe(400);
    await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: t.businesses.A, date: '2026-11-01', amount: '500', counterpartyId: c });
    expect((await a.put(`/api/cariler/${c}`).send({ kind: 'SUPPLIER' })).status).toBe(409);
    expect((await a.put(`/api/cariler/${c}`).send({ kind: 'BOTH' })).status).toBe(200);
    expect((await a.put(`/api/cariler/${c}`).send({ active: false })).status).toBe(200);
    const r = await a.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: t.businesses.A, date: '2026-11-02', amount: '10', counterpartyId: c });
    expect(r.body.code).toBe('COUNTERPARTY_INACTIVE');
    // Vergi numarası denetim kaydına yazılmaz
    const audit = await t.db.auditLog.findMany({ where: { tenantId: t.tenantId, entity: 'counterparty' } });
    expect(JSON.stringify(audit)).not.toContain('1234567890');
  });

  it('patron cari uçlarına erişemez; kapsamlı çalışan yalnız kendi işletmelerinin bakiyesini görür; başka müşteri 404', async () => {
    const t = await freshTenant('cari-yetki');
    const f1 = await login(app, `finans1@${t.slug}.test`);
    const c = (await f1.post('/api/cariler').send({ name: 'Yetki Testi Müşteri', kind: 'CUSTOMER' })).body.id;
    await f1.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: t.businesses.A, date: '2026-11-01', amount: '1111.11', counterpartyId: c });
    await f1.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: t.businesses.B, date: '2026-11-01', amount: '222.22', counterpartyId: c });

    const p = await login(app, `patron@${t.slug}.test`);
    for (const url of ['/api/cariler', `/api/cariler/${c}`, '/api/borc-alacak', '/api/aktarim/sablonlar']) {
      const r = await p.get(url);
      expect(r.status, url).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain('Yetki Testi');
    }
    expect((await p.post('/api/cariler').send({ name: 'Patron Carisi', kind: 'CUSTOMER' })).status).toBe(403);

    const f2 = await login(app, `finans2@${t.slug}.test`); // yalnız B ve D
    const card = (await f2.get(`/api/cariler/${c}`)).body;
    expect(card.receivable.balance).toBe('222.22');
    expect(JSON.stringify(card)).not.toContain('1111.11');
    const sum = (await f2.get('/api/borc-alacak')).body;
    expect(JSON.stringify(sum)).not.toContain('1111.11');

    const t2 = await secondTenant();
    const other = await login(app, `yonetici@${t2.slug}.test`);
    expect((await other.get(`/api/cariler/${c}`)).status).toBe(404);
    expect((await other.put(`/api/cariler/${c}`).send({ name: 'Ele geçirme' })).status).toBe(404);
    // Başka müşterinin carisi kayıtta kullanılamaz
    const w = await other.post('/api/hareketler').send({ type: 'CREDIT_SALE', idempotencyKey: key(), businessId: t2.businessId, date: '2026-11-01', amount: '10', counterpartyId: c });
    expect(w.status).toBe(422);
  });
});

async function xlsx(rows: unknown[][], sheets: { name: string; rows: unknown[][] }[] = []): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) wb.addWorksheet(s.name).addRows(s.rows);
  wb.addWorksheet('Hesap Hareketleri').addRows(rows);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('XLSX aktarımı, başlık satırı, cari sütunu ve kayıtlı şablon', () => {
  it('başlıktan önceki satırları atlar, şablonu kaydeder ve aynı başlıklı sonraki dosyada kendiliğinden uygular', async () => {
    const t = await freshTenant('xlsx');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = accountId(t, BANK_A);
    const cust = (await a.post('/api/cariler').send({ name: 'Örnek Toptan Gıda', kind: 'CUSTOMER' })).body.id;
    const head = ['Örnek Banka A.Ş. hesap hareketleri'];
    const cols = ['İşlem Tarihi', 'Valör', 'Açıklama', 'Gönderen', 'Tutar', 'Bakiye', 'Dekont No'];
    const file1 = await xlsx(
      [head, ['Hesap: ****1234'], [], cols, [new Date(Date.UTC(2026, 10, 3)), '03.11.2026', 'Havale', 'örnek toptan gıda', 2500, 2500, 'X-1'], ['04.11.2026', '04.11.2026', 'EFT', 'Bilinmeyen Firma', '1.250,50', 3750.5, 'X-2'], ['05.11.2026', '', 'Ödeme', '', -400, 3350.5, 'X-3']],
      [{ name: 'Kapak', rows: [] }],
    );
    const up = await a.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', file1, 'ekstre-kasim.xlsx');
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ headerRow: 4, sheetName: 'Hesap Hareketleri', template: null });
    expect(up.body.sheets).toEqual(['Kapak', 'Hesap Hareketleri']);
    let d = (await a.get(`/api/aktarim/${up.body.id}`)).body;
    expect(d.mapping).toMatchObject({ date: 'İşlem Tarihi', amount: 'Tutar', reference: 'Dekont No', description: 'Açıklama' });
    expect(d.rows.map((r: { rowNumber: number }) => r.rowNumber)).toEqual([5, 6, 7]);
    // Cari sütununu elle eşle (Gönderen) ve şablon olarak kaydet
    expect((await a.put(`/api/aktarim/${up.body.id}/eslestirme`).send({ ...d.mapping, counterparty: 'Gönderen' })).status).toBe(200);
    d = (await a.get(`/api/aktarim/${up.body.id}`)).body;
    expect(d.counterparty).toEqual({ named: 2, matched: 1, unmatched: 1 });
    const tpl = await a.post(`/api/aktarim/${up.body.id}/sablon`).send({ name: 'Örnek Banka ekstresi' });
    expect(tpl.status).toBe(201);
    const c1 = await a.post(`/api/aktarim/${up.body.id}/onayla`).send({});
    expect(c1.body.posted).toBe(3);
    // Eşleşen satırın tahsilatı cariye bağlandı (önceden açık alacak olmadığı için avans görünür)
    const card = (await a.get(`/api/cariler/${cust}`)).body;
    expect(card.receivable.advance).toBe('2500.00');
    expect(card.statement).toHaveLength(1);

    // Aynı başlıklı yeni dosya: şablon otomatik; aynı satırlar tekrar gelirse mükerrer
    const file2 = await xlsx([cols, ['03.11.2026', '', 'Havale', 'örnek toptan gıda', 2500, 2500, 'X-1'], ['06.11.2026', '', 'Kira', 'Örnek Toptan Gıda', 900, 0, 'X-4']]);
    const up2 = await a.post('/api/aktarim/onizleme').field('accountId', bank).attach('file', file2, 'ekstre-2.xlsx');
    expect(up2.body.template).toMatchObject({ name: 'Örnek Banka ekstresi', automatic: true });
    const d2 = (await a.get(`/api/aktarim/${up2.body.id}`)).body;
    expect(d2.mapping.counterparty).toBe('Gönderen');
    expect(d2.counts).toMatchObject({ valid: 1, duplicates: 1 });
    expect((await a.post(`/api/aktarim/${up2.body.id}/onayla`).send({})).body.posted).toBe(1);

    const list = (await a.get('/api/aktarim/sablonlar')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ headerRow: 4, sourceLabel: 'Banka ekstresi' });
    expect((await a.delete(`/api/aktarim/sablonlar/${list[0].id}`)).status).toBe(200);
    // Geçmiş aktarım şablon silinince bozulmaz
    expect((await a.get(`/api/aktarim/${up.body.id}`)).status).toBe(200);
  });

  it('elle sayfa ve başlık satırı seçimi; bilinmeyen sayfa ve .xls anlamlı hata verir', async () => {
    const t = await freshTenant('xlsx2');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = accountId(t, BANK_A);
    const file = await xlsx([['Tarih', 'Tutar', 'Açıklama'], ['2026-11-01', 10, 'a']], [{ name: 'Özet', rows: [['x', 'y'], ['Tarih', 'Tutar', 'Açıklama'], ['2026-11-02', 20, 'b']] }]);
    const r1 = await a.post('/api/aktarim/onizleme').field('accountId', bank).field('sheet', 'Özet').field('headerRow', '2').attach('file', file, 'iki-sayfa.xlsx');
    expect(r1.status).toBe(201);
    expect(r1.body).toMatchObject({ sheetName: 'Özet', headerRow: 2 });
    const r2 = await a.post('/api/aktarim/onizleme').field('accountId', bank).field('sheet', 'Yok').attach('file', file, 'iki-sayfa.xlsx');
    expect(r2.body.code).toBe('UNKNOWN_SHEET');
    const r3 = await a.post('/api/aktarim/onizleme').field('accountId', bank).attach('file', Buffer.from('x'), 'eski.xls');
    expect(r3.body.code).toBe('FILE_TYPE');
    const r4 = await a.post('/api/aktarim/onizleme').field('accountId', bank).attach('file', Buffer.from('bozuk'), 'bozuk.xlsx');
    expect(r4.body.code).toBe('FILE_UNREADABLE');
  });
});
