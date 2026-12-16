/**
 * Paket 03/8 — banka ekstresinden POS geçişinin otomatik eşleştirilmesi, komisyon kontrolü, eksik tahsilat
 * ve mükerrer aktarım engeli. Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
const branchId = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const act = (t: T, code: string) => t.activities.find((a) => a.code === code)!.id;
type Row = { id: string; reference: string; postAs: string | null; postAccountId: string | null; postGross: string | null; postReason: string | null; status: string; journalId: string | null };

describe('Banka ve POS', () => {
  it('ekstredeki POS girişi bekleyen günlerle eşleşir; komisyon bir kez; farklı komisyon işaretlenir; aynı dosya ikinci kez hareket üretmez', async () => {
    const t = await freshTenant('poseslesme');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.A;
    const pos = accountId(t, 'KF-01 Bekleyen POS');
    const bank = accountId(t, 'Merkez Kafe Banka (TL)');
    const sale = (date: string, amount: string) => admin.post('/api/hareketler').send({ type: 'CARD_SALE', idempotencyKey: key(), businessId: biz, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date, amount, accountId: pos });
    for (const [d, a] of [['2026-11-02', '10000'], ['2026-11-06', '1000'], ['2026-11-07', '2000'], ['2026-11-08', '1500'], ['2026-11-10', '3000']] as const) expect((await sale(d, a)).status).toBe(201);
    // Sözleşme oranı %2,5
    expect((await admin.put(`/api/hesaplar/${pos}/pos-komisyon`).send({ rate: '2,5' })).status).toBe(200);

    const csv = [
      'Tarih;Açıklama;Tutar;Dekont No',
      '03.11.2026;POS UYE ISYERI ODEMESI;9.750,00;P-1', // 02.11 brüt 10.000, %2,5 → tam
      '09.11.2026;POS TOPLU ODEME;4.380,00;P-2', // 06–08.11 brüt 4.500, beklenen 4.387,50 → 7,50 eksik
      '12.11.2026;GELEN HAVALE;900,00;P-3', // POS değil (3.000 brütün %70'i)
    ].join('\n');
    const up = await admin.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'pos.csv');
    expect(up.status).toBe(201);
    const id = up.body.id;
    let d = (await admin.get(`/api/aktarim/${id}`)).body;
    const by = (ref: string) => d.rows.find((r: Row) => r.reference === ref) as Row;
    expect(by('P-1')).toMatchObject({ postAs: 'POS_SETTLEMENT', postAccountId: pos, postGross: '10000.00' });
    expect(by('P-1').postReason).toContain('uyumlu');
    expect(by('P-2')).toMatchObject({ postAs: 'POS_SETTLEMENT', postGross: '4500.00' });
    expect(by('P-2').postReason).toContain('Beklenen net');
    expect(by('P-3').postAs).not.toBe('POS_SETTLEMENT');
    expect(by('P-3').postAccountId).toBeNull();

    // Elle seçim kuralları
    expect((await admin.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('P-3').id], postAs: 'POS_SETTLEMENT', accountId: pos })).body.code).toBe('POS_REQUIRED');
    expect((await admin.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('P-3').id], postAs: 'POS_SETTLEMENT', accountId: pos, gross: '800' })).body.code).toBe('POS_GROSS');
    expect((await admin.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('P-3').id], postAs: 'SKIP' })).status).toBe(200);

    const c = await admin.post(`/api/aktarim/${id}/onayla`).send({});
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ posted: 2, skipped: 1 });
    d = (await admin.get(`/api/aktarim/${id}`)).body;
    const lines = (await admin.get(`/api/hareketler/${by('P-1').journalId}`)).body.lines as { kind: string; category: string | null; amount: string }[];
    // Gelir ikinci kez oluşmaz; komisyon bir kez gider
    expect(lines.some((l) => l.kind === 'REVENUE')).toBe(false);
    expect(lines.find((l) => l.kind === 'OPEX')).toMatchObject({ category: 'POS komisyonu', amount: '250.00' });

    // Mutabakat: brüt, komisyon, beklenen, fark; açık kalan 10.11 eksik tahsilat
    const r = (await admin.get(`/api/pos/mutabakat?from=2026-11-01&to=2026-11-30&today=2026-11-20`)).body;
    const a = r.accounts.find((x: { id: string }) => x.id === pos);
    expect(a).toMatchObject({ rate: '2.5', cardSales: '17500.00', settledGross: '14500.00', settledNet: '14130.00', commission: '370.00', expectedCommission: '362.50', commissionDifference: '-7.50', unexpected: 1, pending: '3000.00', missing: '3000.00', missingDays: ['2026-11-10'] });
    expect(a.settlements.find((s: { gross: string }) => s.gross === '4500.00')).toMatchObject({ status: 'COMMISSION_DIFF', expectedNet: '4387.50', difference: '-7.50', fromImport: true });

    // Aynı dosya ikinci kez: tüm satırlar mükerrer, yeni hareket yok
    const before = await t.db.journal.count({ where: { tenantId: t.tenantId } });
    const up2 = await admin.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'pos.csv');
    expect(up2.status).toBe(201);
    const d2 = (await admin.get(`/api/aktarim/${up2.body.id}`)).body;
    expect(d2.counts.duplicates).toBe(2);
    // Aktarılmayan (atlanan) satır yeniden sorulur; yine atlanır
    const p3 = d2.rows.find((r: Row) => r.reference === 'P-3');
    expect(p3.status).toBe('VALID');
    expect((await admin.put(`/api/aktarim/${up2.body.id}/satirlar`).send({ rowIds: [p3.id], postAs: 'SKIP' })).status).toBe(200);
    const c2 = await admin.post(`/api/aktarim/${up2.body.id}/onayla`).send({});
    expect(c2.body.posted).toBe(0);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(before);
  });

  it('gün sonunda elle girilmiş geçiş ekstrede "aktarma" önerilir; oran yoksa fark üretilmez; yetki', async () => {
    const t = await freshTenant('posmanuel');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const biz = t.businesses.A;
    const pos = accountId(t, 'KF-01 Bekleyen POS');
    const bank = accountId(t, 'Merkez Kafe Banka (TL)');
    expect((await admin.post('/api/hareketler').send({ type: 'CARD_SALE', idempotencyKey: key(), businessId: biz, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date: '2026-11-02', amount: '5000', accountId: pos })).status).toBe(201);
    expect((await admin.post('/api/hareketler').send({ type: 'CARD_SALE', idempotencyKey: key(), businessId: biz, branchId: branchId(t, 'KF-01'), activityId: act(t, 'CAFE'), date: '2026-11-04', amount: '2000', accountId: pos })).status).toBe(201);
    expect((await admin.post('/api/pos/gecis').send({ posAccountId: pos, bankAccountId: bank, gross: '5000', net: '4910', date: '2026-11-03', idempotencyKey: key() })).status).toBe(201);
    const csv = ['Tarih;Açıklama;Tutar;Dekont No', '03.11.2026;POS ODEME;4.910,00;M-1', '05.11.2026;POS ODEME;1.964,00;M-2'].join('\n');
    const up = await admin.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'pos-m.csv');
    const d = (await admin.get(`/api/aktarim/${up.body.id}`)).body;
    const by = (ref: string) => d.rows.find((r: Row) => r.reference === ref) as Row;
    expect(by('M-1')).toMatchObject({ postAs: 'SKIP' });
    expect(by('M-1').postReason).toContain('elle kaydedilmiş');
    // 5.000 zaten kapandı; M-2 yalnız 04.11 ile eşleşir, oran yok → fark yok
    expect(by('M-2')).toMatchObject({ postAs: 'POS_SETTLEMENT', postGross: '2000.00' });
    expect(by('M-2').postReason).toContain('oranı tanımlı değil');
    const r = (await admin.get(`/api/pos/mutabakat?from=2026-11-01&to=2026-11-30&today=2026-11-05`)).body;
    expect(r.accounts.find((x: { id: string }) => x.id === pos)).toMatchObject({ rate: null, expectedCommission: null, commissionDifference: null, unexpected: 0 });

    // Oranı yalnız onay izni olan girer; finans çalışanı (onay izni yok) giremez
    const f = await login(app, `finans2@${t.slug}.test`);
    expect((await f.put(`/api/hesaplar/${pos}/pos-komisyon`).send({ rate: '1.8' })).status).toBe(403);
    expect((await admin.put(`/api/hesaplar/${pos}/pos-komisyon`).send({ rate: '25' })).status).toBe(400);
    expect((await admin.put(`/api/hesaplar/${bank}/pos-komisyon`).send({ rate: '1.8' })).body.code).toBe('ACCOUNT_KIND');
    // Patron genel uçlara erişemez
    const o = await login(app, `patron@${t.slug}.test`);
    expect((await o.get('/api/pos/mutabakat')).status).toBe(403);
  });
});
