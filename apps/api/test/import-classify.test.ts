/**
 * Banka ekstresi aktarımında satır bazında tür seçimi ve açıklamaya göre öneri — gerçek PostgreSQL + HTTP API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const accountId = (t: T, name: string) => t.accounts.find((a) => a.name === name)!.id;
type Row = { id: string; reference: string; postAs: string | null; postCategory: string | null; postReason: string | null; postSource: string | null; status: string; journalId: string | null };

describe('Aktarımda satır bazında tür', () => {
  it('öneri, elle seçim, aktarma seçeneği ve yön denetimi; kesinleşince kilitlenir', async () => {
    const t = await freshTenant('satirtur');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = accountId(t, 'Merkez Kafe Banka (TL)');
    const csv = [
      'Tarih;Açıklama;Tutar;Dekont No',
      '02.11.2026;EFT UCRETI VE BSMV;-12,50;R-1',
      '03.11.2026;TEDARIKCI ODEMESI;-4.000,00;R-2',
      '04.11.2026;GELEN HAVALE;2.500,00;R-3',
      '05.11.2026;KDV ODEMESI VERGI DAIRESI;-1.500,00;R-4',
      '06.11.2026;MARKET ALISVERISI;-300,00;R-5',
    ].join('\n');
    const up = await a.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'satir-tur.csv');
    expect(up.status).toBe(201);
    const id = up.body.id;
    let d = (await a.get(`/api/aktarim/${id}`)).body;
    const by = (ref: string) => d.rows.find((r: Row) => r.reference === ref) as Row;
    expect(d.categories).toContain('Banka masrafı ve komisyon');
    expect(by('R-1')).toMatchObject({ postAs: 'EXPENSE', postCategory: 'Banka masrafı ve komisyon', postSource: 'SUGGESTED' });
    expect(by('R-2')).toMatchObject({ postAs: null, postSource: null });
    // Vergi ödemesinde gider önerilmez, yalnız uyarı
    expect(by('R-4')).toMatchObject({ postAs: null, postSource: 'SUGGESTED' });
    expect(by('R-4').postReason).toContain('kdv');

    // Yön denetimi: giriş satırı gider olamaz
    const wrong = await a.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('R-3').id], postAs: 'EXPENSE', category: 'Elektrik' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('DIRECTION');
    // Gider kalemsiz veya listede olmayan kalemle seçilemez
    expect((await a.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('R-5').id], postAs: 'EXPENSE' })).body.code).toBe('CATEGORY_REQUIRED');
    expect((await a.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('R-5').id], postAs: 'EXPENSE', category: 'Uydurma kalem' })).body.code).toBe('UNKNOWN_CATEGORY');
    // Market alışverişi gider, KDV ödemesi başka ekrandan girildiği için aktarılmaz
    expect((await a.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('R-5').id], postAs: 'EXPENSE', category: 'Diğer gider' })).body.updated).toBe(1);
    expect((await a.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('R-4').id], postAs: 'SKIP' })).body.updated).toBe(1);

    // Yeniden doğrulama kullanıcı seçimini korur
    expect((await a.put(`/api/aktarim/${id}/eslestirme`).send(d.mapping)).status).toBe(200);
    d = (await a.get(`/api/aktarim/${id}`)).body;
    expect(by('R-5')).toMatchObject({ postAs: 'EXPENSE', postCategory: 'Diğer gider', postSource: 'USER' });
    expect(by('R-1')).toMatchObject({ postAs: 'EXPENSE', postSource: 'SUGGESTED' });
    expect(d.counts.skipped).toBe(1);

    const c = await a.post(`/api/aktarim/${id}/onayla`).send({});
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ posted: 4, skipped: 1 });
    d = (await a.get(`/api/aktarim/${id}`)).body;
    expect(by('R-4')).toMatchObject({ status: 'SKIPPED', journalId: null });
    expect(d.counts).toMatchObject({ posted: 4, skipped: 1 });
    const lines = async (ref: string) => (await a.get(`/api/hareketler/${by(ref).journalId}`)).body.lines as { kind: string; category: string | null; amount: string }[];
    expect((await lines('R-1')).find((l) => l.kind === 'OPEX')).toMatchObject({ category: 'Banka masrafı ve komisyon', amount: '12.50' });
    expect((await lines('R-5')).find((l) => l.kind === 'OPEX')).toMatchObject({ category: 'Diğer gider', amount: '300.00' });
    // Seçim yapılmayan çıkış genel ayarla borç ödemesi: gider satırı yok
    expect((await lines('R-2')).some((l) => l.kind === 'OPEX')).toBe(false);
    // Kesinleşen aktarımda satır türü değişmez
    const locked = await a.put(`/api/aktarim/${id}/satirlar`).send({ rowIds: [by('R-2').id], postAs: 'EXPENSE', category: 'Diğer gider' });
    expect(locked.body.code).toBe('LOCKED');
  });

  it('masraf kartı olan kalemde gider önerilmez; başka aktarımın satırı ve izinsiz kullanıcı reddedilir', async () => {
    const t = await freshTenant('satirtur2');
    const a = await login(app, `finans1@${t.slug}.test`);
    const cats = (await a.get('/api/gider-kalemleri')).body.items as { id: string; name: string }[];
    expect((await a.post('/api/masraf-kartlari').send({
      name: 'Elektrik', businessId: t.businesses.A, categoryId: cats.find((c) => c.name === 'Elektrik')!.id, intervalMonths: 1, dueDay: 20, amountMode: 'ESTIMATED', amount: '6500', startMonth: '2026-10',
    })).status).toBe(201);
    const bank = accountId(t, 'Merkez Kafe Banka (TL)');
    const csv = 'Tarih;Açıklama;Tutar;Dekont No\n20.11.2026;ENERJISA FATURA ODEMESI;-6.480,00;E-1\n';
    const up = await a.post('/api/aktarim/onizleme').field('accountId', bank).attach('file', Buffer.from(csv, 'utf8'), 'elektrik.csv');
    const d = (await a.get(`/api/aktarim/${up.body.id}`)).body;
    expect(d.rows[0]).toMatchObject({ postAs: null });
    expect(d.rows[0].postReason).toContain('masraf kartı');

    const csv2 = 'Tarih;Açıklama;Tutar;Dekont No\n21.11.2026;BASKA;-10,00;X-1\n';
    const up2 = await a.post('/api/aktarim/onizleme').field('accountId', bank).attach('file', Buffer.from(csv2, 'utf8'), 'baska.csv');
    const other = (await a.get(`/api/aktarim/${up2.body.id}`)).body.rows[0].id;
    expect((await a.put(`/api/aktarim/${up.body.id}/satirlar`).send({ rowIds: [other], postAs: 'SKIP' })).body.code).toBe('INVALID_REFERENCE');
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.put(`/api/aktarim/${up.body.id}/satirlar`).send({ rowIds: [d.rows[0].id], postAs: 'SKIP' })).status).toBe(403);
  });

  it('hesaplar arası transfer: karşı hesapla transfer kaydı; karşı hesabın ekstresinde aktarma önerilir; firmalar arası doğrulama bekler', async () => {
    const t = await freshTenant('satirtur3');
    const a = await login(app, `finans1@${t.slug}.test`);
    const bank = accountId(t, 'Merkez Kafe Banka (TL)');
    const kasa = accountId(t, 'KF-01 Kasa');
    const otherBiz = t.accounts.find((x) => x.businessId !== t.businesses.A && x.kind === 'BANK')!.id;
    const csv = 'Tarih;Açıklama;Tutar;Dekont No\n10.11.2026;VIRMAN KASAYA;-800,00;V-1\n11.11.2026;VIRMAN GRUP;-500,00;V-2\n';
    const up = await a.post('/api/aktarim/onizleme').field('accountId', bank).attach('file', Buffer.from(csv, 'utf8'), 'virman.csv');
    let d = (await a.get(`/api/aktarim/${up.body.id}`)).body;
    const [r1, r2] = d.rows as Row[];
    expect(r1.postReason).toContain('Hesaplar arası transfer');
    expect((await a.put(`/api/aktarim/${up.body.id}/satirlar`).send({ rowIds: [r1.id], postAs: 'TRANSFER' })).body.code).toBe('ACCOUNT_REQUIRED');
    expect((await a.put(`/api/aktarim/${up.body.id}/satirlar`).send({ rowIds: [r1.id], postAs: 'TRANSFER', accountId: bank })).body.code).toBe('SAME_ACCOUNT');
    expect((await a.put(`/api/aktarim/${up.body.id}/satirlar`).send({ rowIds: [r1.id], postAs: 'TRANSFER', accountId: kasa })).status).toBe(200);
    expect((await a.put(`/api/aktarim/${up.body.id}/satirlar`).send({ rowIds: [r2.id], postAs: 'TRANSFER', accountId: otherBiz })).status).toBe(200);
    d = (await a.get(`/api/aktarim/${up.body.id}`)).body;
    expect(d.rows[0]).toMatchObject({ postAs: 'TRANSFER', postAccountId: kasa, transferExists: false });
    const cashBefore = (await a.get('/api/panel/kaynak?metric=availableCash&from=2026-11-01&to=2026-11-30')).body.total;
    expect((await a.post(`/api/aktarim/${up.body.id}/onayla`).send({})).body.posted).toBe(2);
    const list = (await a.get('/api/transferler')).body as { fromAccountId: string; toAccountId: string; amount: string; kind: string; verificationStatus: string }[];
    expect(list.find((x) => x.toAccountId === kasa)).toMatchObject({ fromAccountId: bank, amount: '800.00', kind: 'INTERNAL', verificationStatus: 'VERIFIED' });
    expect(list.find((x) => x.toAccountId === otherBiz)).toMatchObject({ kind: 'INTERCO', verificationStatus: 'UNVERIFIED' });
    // Grup toplam nakdi değişmez (iç transfer + firmalar arası)
    expect((await a.get('/api/panel/kaynak?metric=availableCash&from=2026-11-01&to=2026-11-30')).body.total).toBe(cashBefore);

    // Kasanın kaydında aynı gün aynı tutarda giriş: aktarma önerilir
    const csv2 = 'Tarih;Açıklama;Tutar;Dekont No\n10.11.2026;BANKADAN GELEN;800,00;K-1\n12.11.2026;BASKA GIRIS;800,00;K-2\n';
    const up2 = await a.post('/api/aktarim/onizleme').field('accountId', kasa).attach('file', Buffer.from(csv2, 'utf8'), 'kasa.csv');
    const d2 = (await a.get(`/api/aktarim/${up2.body.id}`)).body;
    expect(d2.rows[0]).toMatchObject({ postAs: 'SKIP', postSource: 'SUGGESTED' });
    expect(d2.rows[0].postReason).toContain('Merkez Kafe Banka');
    expect(d2.rows[1].postAs).toBeNull();
  });
});
