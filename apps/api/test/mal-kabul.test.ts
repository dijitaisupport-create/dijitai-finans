/**
 * Paket 03/9 — mal kabulü, irsaliye satırları, kısmi teslim/iade, çoklu irsaliye ↔ fatura eşleştirmesi, temel stok,
 * Depo Operasyon sözleşmesi (tekrar gönderim) ve yetki. Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

const ELEC = readFileSync(join(__dirname, '../../../docs/ornek-dosyalar/e-fatura/gelen-elektrik-sentetik.xml'), 'utf8');
type Row = { name: string; status: string; received: string; invoiced: string | null; quantityDifference: string | null; priceAlert: boolean; priceChangePct: string | null };

describe('Mal kabulü ve irsaliye', () => {
  it('çoklu irsaliye tek faturada, kısmi faturalama, iade, stok; aynı irsaliye iki kez kabul edilmez; mal kabulü para hareketi üretmez', async () => {
    const t = await freshTenant('malkabul');
    const a = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const cp = (await a.post('/api/cariler').send({ name: 'Enerji Tedarik (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const wh = (await a.post('/api/mal-kabul/depolar').send({ businessId: A, name: 'Merkez depo' })).body.id as string;
    expect((await a.post('/api/mal-kabul/depolar').send({ businessId: A, name: 'merkez DEPO' })).status).toBe(409);
    const journalsBefore = await t.db.journal.count({ where: { tenantId: t.tenantId } });

    const r1 = await a.post('/api/mal-kabul').send({ businessId: A, warehouseId: wh, counterpartyId: cp, waybillNo: 'IRS-1', waybillDate: '2026-11-02', receivedDate: '2026-11-02', lines: [{ name: 'Aktif enerji bedeli', unit: 'KWH', quantity: '1500', unitPrice: '2.5' }] });
    expect(r1.status).toBe(201);
    const r2 = await a.post('/api/mal-kabul').send({ businessId: A, warehouseId: wh, counterpartyId: cp, waybillNo: 'IRS-2', waybillDate: '2026-11-05', receivedDate: '2026-11-05', lines: [{ name: 'Aktif enerji bedeli', unit: 'KWH', quantity: '1000', unitPrice: '2.5' }, { name: 'Karton bardak', unit: 'adet', quantity: '10', unitPrice: '3' }] });
    expect(r2.status).toBe(201);
    // Aynı irsaliye tekrar: reddedilir (büyük/küçük harf ve boşluk farkı önemsiz)
    const dup = await a.post('/api/mal-kabul').send({ businessId: A, counterpartyId: cp, waybillNo: 'irs-1', waybillDate: '2026-11-02', receivedDate: '2026-11-02', lines: [{ name: 'X', quantity: '1' }] });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_WAYBILL');
    // Mal kabulü finansal kayıt üretmez
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(journalsBefore);

    // İade: 4 bardak; iade teslim alınandan fazla olamaz
    const d2 = (await a.get(`/api/mal-kabul/${r2.body.id}`)).body;
    const cup = d2.lines.find((l: { name: string }) => l.name === 'Karton bardak');
    expect((await a.post(`/api/mal-kabul/${r2.body.id}/iade`).send({ waybillNo: 'IADE-1', date: '2026-11-06', lines: [{ lineId: cup.id, quantity: '11' }] })).body.code).toBe('RETURN_EXCEEDS');
    expect((await a.post(`/api/mal-kabul/${r2.body.id}/iade`).send({ waybillNo: 'IADE-1', date: '2026-11-06', lines: [{ lineId: cup.id, quantity: '4' }] })).status).toBe(201);
    const stock = (await a.get(`/api/mal-kabul/stok?warehouseId=${wh}`)).body.items as { item: string; quantity: string }[];
    expect(stock.find((s) => s.item === 'Karton bardak')!.quantity).toBe('6.000');
    expect(stock.find((s) => s.item === 'Aktif enerji bedeli')!.quantity).toBe('2500.000');

    // Faturası beklenenler listesinde iki kabul
    let list = (await a.get(`/api/mal-kabul?businessId=${A}&today=2026-11-20`)).body;
    expect(list.items.map((i: { waybillNo: string }) => i.waybillNo).sort()).toEqual(['IRS-1', 'IRS-2']);
    expect(list.totals.overdue).toBe(2);
    // Bildirim: 7 günden uzun süredir faturası gelmeyen kabul için beklenen fatura uyarısı (gerçek gönderim yok, test ortamı)
    expect((await a.post('/api/bildirimler/calistir').send({})).status).toBe(201);
    type N = { kind: string; href: string | null; resolved: boolean };
    const notes = async () => ((await a.get('/api/bildirimler?durum=tumu')).body.items as N[]).filter((n) => n.kind === 'EXPECTED_INVOICE' && n.href?.startsWith('/mal-kabul/'));
    expect((await notes()).map((n) => n.href).sort()).toEqual([`/mal-kabul/${r1.body.id}`, `/mal-kabul/${r2.body.id}`].sort());

    // Fatura (2.400 kWh @ 2,50) iki irsaliyeyi kapatır: 1.500 + 900; IRS-2'de 100 kWh ve 6 bardak açık kalır
    const up = await a.post('/api/e-fatura/yukle').field('businessId', A).field('direction', 'IN').attach('files', Buffer.from(ELEC), 'f.xml');
    const inv = up.body.created[0].id as string;
    let m = (await a.get(`/api/mal-kabul/fatura/${inv}`)).body;
    expect(m.reason).toContain('cariye bağlı değil');
    await t.db.eInvoice.update({ where: { id: inv }, data: { counterpartyId: cp } });
    m = (await a.get(`/api/mal-kabul/fatura/${inv}`)).body;
    expect(m.suggested).toHaveLength(2);
    const by = (n: string) => (m.analysis.rows as Row[]).find((r) => r.name.startsWith(n))!;
    expect(by('Aktif enerji')).toMatchObject({ status: 'PARTIAL', received: '2500.000', invoiced: '2400.000', quantityDifference: '-100.000', priceAlert: false, priceChangePct: '0.0' });
    expect(by('Dağıtım').status).toBe('NO_RECEIPT');
    expect(by('Karton').status).toBe('NOT_INVOICED');

    const s = await a.post(`/api/mal-kabul/fatura/${inv}`).send({ receiptIds: m.suggested });
    expect(s.status).toBe(201);
    expect((await a.post(`/api/mal-kabul/fatura/${inv}`).send({ receiptIds: m.suggested })).body.code).toBe('ALREADY_MATCHED');
    list = (await a.get(`/api/mal-kabul?businessId=${A}&durum=tumu&today=2026-11-20`)).body;
    const st = (w: string) => list.items.find((i: { waybillNo: string }) => i.waybillNo === w).status;
    expect(st('IRS-1')).toBe('INVOICED');
    expect(st('IRS-2')).toBe('PARTIALLY_INVOICED');
    const d2b = (await a.get(`/api/mal-kabul/${r2.body.id}`)).body;
    expect(d2b.lines.find((l: { name: string }) => l.name.startsWith('Aktif')).open).toBe('100.000');
    // Tam faturalanan kabulün bildirimi kapanır; kısmi kalanınki sürer
    await a.post('/api/bildirimler/calistir').send({});
    const after = await notes();
    expect(after.find((n) => n.href === `/mal-kabul/${r1.body.id}`)!.resolved).toBe(true);
    expect(after.find((n) => n.href === `/mal-kabul/${r2.body.id}`)!.resolved).toBe(false);

    // Faturaya bağlı kabul iptal edilemez; eşleştirme kaldırılınca iptal edilebilir ve stok geri alınır
    expect((await a.post(`/api/mal-kabul/${r1.body.id}/iptal`).send({ reason: 'Yanlış tedarikçi' })).body.code).toBe('RECEIPT_INVOICED');
    expect((await a.delete(`/api/mal-kabul/fatura/${inv}`)).body.removed).toBe(2);
    expect((await a.post(`/api/mal-kabul/${r1.body.id}/iptal`).send({ reason: 'Yanlış tedarikçi' })).status).toBe(201);
    const stock2 = (await a.get(`/api/mal-kabul/stok?warehouseId=${wh}`)).body.items as { item: string; quantity: string }[];
    expect(stock2.find((x) => x.item === 'Aktif enerji bedeli')!.quantity).toBe('1000.000');
    // İptal edilen irsaliye numarası yeniden kullanılabilir (yeniden girilen doğru kayıt)
    expect((await a.post('/api/mal-kabul').send({ businessId: A, counterpartyId: cp, waybillNo: 'IRS-1', waybillDate: '2026-11-02', receivedDate: '2026-11-02', lines: [{ name: 'Aktif enerji bedeli', unit: 'KWH', quantity: '1500' }] })).status).toBe(201);
  });

  it('Depo Operasyon sözleşmesi: aynı kaynak referansı yeni kayıt üretmez; izin ve müşteri ayrımı', async () => {
    const t = await freshTenant('depoop');
    const a = await login(app, `finans1@${t.slug}.test`);
    const A = t.businesses.A;
    const cp = (await a.post('/api/cariler').send({ name: 'Depo Tedarik (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const body = { externalRef: 'DO-2026-0001', businessId: A, counterpartyId: cp, waybillNo: 'D-1', waybillDate: '2026-11-03', receivedDate: '2026-11-03', lines: [{ name: 'Süt', unit: 'LTR', quantity: '24' }] };
    const x1 = await a.post('/api/mal-kabul/entegrasyon/depo-operasyon').send(body);
    expect(x1.status).toBe(201);
    expect(x1.body.created).toBe(true);
    const x2 = await a.post('/api/mal-kabul/entegrasyon/depo-operasyon').send(body);
    expect(x2.body).toEqual({ id: x1.body.id, created: false });
    expect((await a.get(`/api/mal-kabul/${x1.body.id}`)).body).toMatchObject({ source: 'DEPO_OPERASYON', externalRef: 'DO-2026-0001' });
    // finans2'nin kapsamında A işletmesi yok: göremez, kayıt giremez
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.get(`/api/mal-kabul/${x1.body.id}`)).status).toBe(404);
    expect((await f2.post('/api/mal-kabul').send({ ...body, waybillNo: 'D-2', externalRef: undefined })).status).toBe(403);
    // Patron genel kayıt uçlarına erişemez
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await o.get('/api/mal-kabul')).status).toBe(403);
    // Başka müşteri bu kaydı göremez
    const other = await secondTenant();
    const oa = await login(app, `yonetici@${other.slug}.test`);
    expect((await oa.get(`/api/mal-kabul/${x1.body.id}`)).status).toBe(404);
  });
});
