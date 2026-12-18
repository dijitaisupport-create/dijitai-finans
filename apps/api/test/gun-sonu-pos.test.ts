/**
 * Paket 08 — şube gün sonu: nakit satış + cihaz bazında POS, kör sayım, merkeze teslim (sayımdan önce/sonra, hiç yok),
 * eksik belge gerekçesi, tek gönderi (tekrar denemede ikinci satış yok), düzeltme geçmişi, merkez kararı (yaz, başka
 * kaynakla karşılaştır), eşzamanlı onay, gece yarısından sonra onay, başka şubeye erişim, POS banka geçişi.
 * Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const PW = 'Gun-Sonu-POS-2026!';
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const dayBefore = (d: string, n = 1) => new Date(Date.parse(`${d}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!;
const cashOf = (t: T, code: string) => t.accounts.find((a) => a.branchId === branchOf(t, code).id && a.kind === 'CASH' && !a.informal)!;
const posOf = (t: T, code: string) => t.accounts.find((a) => a.branchId === branchOf(t, code).id && a.kind === 'POS_PENDING')!;
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}-${Math.random()}`)]);
const bal = async (t: T, id: string, upTo?: string) =>
  (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND "moneyAccountId" = ${id}::uuid AND (${upTo ?? null}::date IS NULL OR date <= ${upTo ?? null}::date)`)[0].s;
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

async function setup(label: string, terminals = 3) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = branchOf(t, 'KF-01');
  const cash = cashOf(t, 'KF-01');
  ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false }), 200);
  const staff = async (n: string) => {
    const email = `${n}-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: `${n} (sentetik)`, role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
    const a = request.agent(app.getHttpServer());
    ok(await a.post('/api/auth/giris').send({ email, password: PW }), 200);
    return a;
  };
  const z = await staff('kasiyer');
  // Üç cihaz: her biri kendi bekleyen POS hesabında (farklı bankalar)
  const posIds = [posOf(t, 'KF-01').id];
  for (const n of ['Banka B POS (sentetik)', 'Banka C POS (sentetik)']) posIds.push(ok(await y.post('/api/hesaplar').send({ businessId: t.businesses.A, branchId: br.id, name: n, kind: 'POS_PENDING' })).id);
  const term: string[] = [];
  const names = ['Kasa POS', 'Bar POS', 'Paket servis POS'];
  for (let i = 0; i < terminals; i++) term.push(ok(await y.post(`/api/sube-ayarlari/${br.id}/pos-cihazlari`).send({ name: names[i], bankName: ['A Bankası', 'B Bankası', 'C Bankası'][i], terminalNo: `TRM00${i + 1}234${i}`, posAccountId: posIds[i], commissionRate: '2,5', settlementDays: 1, activeFrom: dayBefore(today, 30) })).id);
  const cat = await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, kind: 'OPEX', active: true } });
  return { t, y, z, staff, br, cash, posIds, term, cat };
}

const report = (term: string[], amounts: (string | null)[], extra: object = {}) => ({
  idempotencyKey: key(),
  cashSales: '25000',
  pos: term.map((id, i) => (amounts[i] === null ? { terminalId: id, noActivity: true } : { terminalId: id, amount: amounts[i] })),
  other: [],
  missingDocs: [],
  ...extra,
});

/** Z ve cihaz kapanış raporlarını yükler (eksik belge gerekçesi gerekmesin) */
async function uploadDocs(z: request.Agent, term: string[]) {
  ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.png'));
  for (const id of term) ok(await z.post('/api/sube/belge').field('posTerminalId', id).attach('file', png(id), 'pos.png'));
}

describe('Gün sonu: zorunlu örnek (açılış 5.000, nakit 25.000, üç POS 63.250)', () => {
  it('teslim sayımdan önce: beklenen 7.500, sayım 7.450 → fark −50; POS kasayı değiştirmez; tekrar gönderim ikinci satış üretmez', async () => {
    const { t, y, z, br, cash, posIds, term, cat } = await setup('gs-ornek');
    const yest = dayBefore(today);
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: dayBefore(today, 2), amount: '5000', accountId: cash.id }));
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '5000' }));
    // Form: cihaz adı, banka ve terminalin son 4 hanesi; beklenen bakiye yok
    const form = ok(await z.get('/api/sube/gun-sonu'), 200);
    expect(form.terminals.map((x: { name: string; last4: string }) => [x.name, x.last4])).toEqual([['Bar POS', '2341'], ['Kasa POS', '2340'], ['Paket servis POS', '2342']]);
    expect(JSON.stringify(form)).not.toMatch(/expected|bakiye|balance/i);
    // Nakit masraf 2.500 (merkez onayı) ve sayımdan önce merkeze 20.000
    const ex = ok(await z.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '2500').field('categoryId', cat.id).field('description', 'Temizlik malzemesi').field('paidFrom', 'CASH'));
    expect(ex.status).toBe('PENDING');
    const rm = ok(await z.post('/api/sube/merkeze-nakit').send({ idempotencyKey: key(), amount: '20000', carrier: 'Kurye' }));
    await uploadDocs(z, term);

    // Boş nakit satış ve yanıtsız cihaz reddedilir (boş ≠ 0)
    expect(ok(await z.post('/api/sube/gun-sonu').send({ ...report(term, ['32500', '18750', '12000']), cashSales: null, counted: '7450' }), 422).code).toBe('DAY_END_INVALID');
    expect(ok(await z.post('/api/sube/gun-sonu').send({ ...report(term.slice(0, 2), ['32500', '18750']), counted: '7450' }), 422).details.problems[0].field).toMatch(/^terminal\./);

    const body = { ...report(term, ['32500', '18750', '12000']), counted: '7450' };
    const sent = ok(await z.post('/api/sube/gun-sonu').send(body));
    expect(sent).toMatchObject({ status: 'SUBMITTED', totals: { cash: '25000.00', pos: '63250.00', total: '88250.00' }, missingDocs: [] });
    expect(JSON.stringify(sent)).not.toMatch(/expected|difference|fark/i);
    // Bağlantı kesildi, aynı istek tekrar: aynı sonuç, ikinci bildirim yok
    const again = ok(await z.post('/api/sube/gun-sonu').send(body));
    expect(again).toMatchObject({ id: sent.id, repeated: true });
    expect(await t.db.dayEndReport.count({ where: { tenantId: t.tenantId } })).toBe(1);
    expect(await t.db.physicalCount.count({ where: { tenantId: t.tenantId, kind: 'CLOSE' } })).toBe(1);
    // Aynı gün için ikinci (farklı anahtarlı) gönderi: açık vardiya yok
    expect((await z.post('/api/sube/gun-sonu').send({ ...body, idempotencyKey: key() })).status).toBe(409);

    // Merkez: tek satır, ayrıntıda ön izleme (masraf ve teslim beklerken sayım kaydedilmez)
    const list = ok(await y.get('/api/sube-gun-sonlari/raporlar'), 200);
    const row = list.items.find((x: { id: string }) => x.id === sent.id);
    expect(row).toMatchObject({ branch: br.name, cash: '25000.00', pos: '63250.00', total: '88250.00', sales: { status: 'PENDING' }, count: { status: 'WAITING' }, remittance: { pending: 1 } });
    ok(await y.post(`/api/sube-onaylari/${ex.id}/onayla`).send({ note: 'Uygun' }), 200);
    ok(await y.post(`/api/sube-nakit-teslimleri/${rm.id}/teslim-al`).send({ toAccountId: t.accounts.find((a) => a.name === 'Merkez Kafe Banka (TL)')!.id, counted: '20000' }), 200);
    const det = ok(await y.get(`/api/sube-gun-sonlari/rapor/${sent.id}`), 200);
    expect(det.count.preview).toEqual({ expectedAtCount: '7500.00', difference: '-50.00' });
    expect(det.remittances[0]).toMatchObject({ afterCount: false, status: 'RECEIVED' });
    expect(det.terminals.map((x: { amount: string; document: boolean }) => [x.amount, x.document])).toEqual([['18750.00', true], ['32500.00', true], ['12000.00', true]]); // ada göre: Bar, Kasa, Paket servis

    // Karar: nakit şube kasasına, her cihaz kendi POS hesabına; iki yetkili aynı anda → tek kayıt
    const y2 = await login(app, `yonetici@${t.slug}.test`);
    const [d1, d2] = await Promise.all([y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), y2.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' })]);
    expect([d1.status, d2.status].sort()).toEqual([200, 409]);
    const dec = (d1.status === 200 ? d1 : d2).body;
    expect(dec.count).toMatchObject({ difference: '-50.00' });
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, idempotencyKey: { startsWith: `entry:day-end:${sent.id}` } } })).toBe(4);
    expect(Number(await bal(t, cash.id, yest))).toBe(5000);
    expect(Number(await bal(t, cash.id))).toBe(7500);
    expect([await bal(t, posIds[0]), await bal(t, posIds[1]), await bal(t, posIds[2])].map(Number)).toEqual([32500, 18750, 12000]);
    const cc = await t.db.cashCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: cash.id } });
    expect({ e: cc.expected.toFixed(2), c: cc.counted.toFixed(2), d: cc.difference.toFixed(2), s: cc.diffStatus }).toEqual({ e: '7500.00', c: '7450.00', d: '-50.00', s: 'PENDING' });
    // Fark onaysız deftere yazılmaz
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, type: 'CASH_COUNT_DIFF' } })).toBe(0);
    const row2 = ok(await y.get('/api/sube-gun-sonlari/raporlar?durum=tum'), 200).items.find((x: { id: string }) => x.id === sent.id);
    expect(row2).toMatchObject({ sales: { status: 'POSTED' }, count: { status: 'PENDING', difference: '-50.00' }, remittance: { label: 'Teslim alındı' }, report: { status: 'DONE' } });
    // Personel: gönderilerim durum gösterir, sayım farkını göstermez
    const mine = ok(await z.get('/api/sube/gun-sonlarim'), 200);
    expect(mine[0]).toMatchObject({ id: sent.id, statusLabel: 'Deftere yazıldı' });
    expect(JSON.stringify(mine)).not.toMatch(/-50|7450|7500|difference/);
  });

  it('teslim sayımdan SONRA: sayım anında beklenen 27.500; sonradan gelen teslim fark oluşturmaz. Teslimsiz gün de sınanır', async () => {
    const { t, y, z, br, cash, term } = await setup('gs-sonra');
    ok(await y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: dayBefore(today, 2), amount: '5000', accountId: cash.id }));
    const sh = ok(await z.post('/api/sube/vardiya-ac').send({ counted: '5000' }));
    await uploadDocs(z, term);
    // Masraf yok bu örnekte; nakit 25.000 → sayım anında kasada 30.000 − masraf yok. Teslim sayımdan sonra.
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ ...report(term, ['32500', '18750', '12000']), counted: '30000' }));
    // Sayımdan sonra bildirilen teslim (ör. ertesi sabah kurye; kayıt aynı iş gününe)
    const later = await t.db.cashRemittance.create({ data: { tenantId: t.tenantId, businessId: t.businesses.A, branchId: br.id, fromAccountId: cash.id, shiftId: sh.id, idempotencyKey: key(), declaredAmount: '20000', declaredDate: (await t.db.shift.findUniqueOrThrow({ where: { id: sh.id } })).businessDate, createdById: (await t.db.dayEndReport.findUniqueOrThrow({ where: { id: sent.id } })).submittedById, createdAt: new Date(Date.now() + 60_000) } });
    const bank = t.accounts.find((a) => a.name === 'Merkez Kafe Banka (TL)')!.id;
    ok(await y.post(`/api/sube-nakit-teslimleri/${later.id}/teslim-al`).send({ toAccountId: bank, counted: '20000' }), 200);
    const det = ok(await y.get(`/api/sube-gun-sonlari/rapor/${sent.id}`), 200);
    expect(det.remittances[0]).toMatchObject({ afterCount: true });
    // Sonraki teslim sayımı bekletmez; satış yazılınca sayım anında beklenen 30.000, fark 0
    const dec = ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), 200);
    expect(dec.count).toMatchObject({ difference: '0.00' });
    const cc = await t.db.cashCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: cash.id } });
    expect(cc.expected.toFixed(2)).toBe('30000.00');
    expect(Number(await bal(t, cash.id))).toBe(10000);

    // Zorunlu örneğin "sonra" biçimi: masraf 2.500 sayımdan önce, teslim 20.000 sayımdan sonra → beklenen 27.500
    const s2 = await setup('gs-sonra2');
    ok(await s2.y.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: s2.t.businesses.A, branchId: s2.br.id, date: dayBefore(today, 2), amount: '5000', accountId: s2.cash.id }));
    const sh2 = ok(await s2.z.post('/api/sube/vardiya-ac').send({ counted: '5000' }));
    const ex = ok(await s2.z.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '2500').field('categoryId', s2.cat.id).field('description', 'Temizlik').field('paidFrom', 'CASH'));
    await uploadDocs(s2.z, s2.term);
    const r2 = ok(await s2.z.post('/api/sube/gun-sonu').send({ ...report(s2.term, ['32500', '18750', '12000']), counted: '27500' }));
    const late = await s2.t.db.cashRemittance.create({ data: { tenantId: s2.t.tenantId, businessId: s2.t.businesses.A, branchId: s2.br.id, fromAccountId: s2.cash.id, shiftId: sh2.id, idempotencyKey: key(), declaredAmount: '20000', declaredDate: (await s2.t.db.shift.findUniqueOrThrow({ where: { id: sh2.id } })).businessDate, createdById: (await s2.t.db.dayEndReport.findUniqueOrThrow({ where: { id: r2.id } })).submittedById, createdAt: new Date(Date.now() + 60_000) } });
    // Sayımdan önce ödenmiş masraf onaylanmadan sayım kaydedilmez
    const d0 = ok(await s2.y.post(`/api/sube-gun-sonlari/rapor/${r2.id}/karar`).send({ action: 'post' }), 200);
    expect(d0).toMatchObject({ count: null, countWaiting: true });
    ok(await s2.y.post(`/api/sube-nakit-teslimleri/${late.id}/teslim-al`).send({ toAccountId: s2.t.accounts.find((a) => a.name === 'Merkez Kafe Banka (TL)')!.id, counted: '20000' }), 200);
    ok(await s2.y.post(`/api/sube-onaylari/${ex.id}/onayla`).send({}), 200);
    const cc2 = await s2.t.db.cashCount.findFirstOrThrow({ where: { tenantId: s2.t.tenantId, moneyAccountId: s2.cash.id } });
    expect({ e: cc2.expected.toFixed(2), d: cc2.difference.toFixed(2), s: cc2.diffStatus }).toEqual({ e: '27500.00', d: '0.00', s: 'NONE' });
    expect(Number(await bal(s2.t, s2.cash.id))).toBe(7500);
  });
});

describe('Gün sonu: belge, düzeltme, başka kaynak, gece yarısı, yetki', () => {
  it('bir cihaz raporu eksik: gerekçe zorunlu, takip merkezde gerekçesiz kapanmaz; düzeltmede önceki sürüm saklanır', async () => {
    const { t, y, z, br, term } = await setup('gs-belge', 2);
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.png'));
    ok(await z.post('/api/sube/belge').field('posTerminalId', term[0]).attach('file', png('p0'), 'p0.png'));
    // İkinci cihazın raporu yok: gerekçe istenir
    const body = { ...report(term, ['1000', '500']), cashSales: '0', counted: '0' };
    const e = ok(await z.post('/api/sube/gun-sonu').send(body), 422);
    expect(e.code).toBe('DOC_REASON_REQUIRED');
    expect(e.details.missing).toEqual([{ key: `POS:${term[1]}`, label: 'Bar POS kapanış raporu' }]);
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ ...body, missingDocs: [{ key: `POS:${term[1]}`, reason: 'Cihaz kağıdı bitti' }] }));
    expect(sent.missingDocs).toEqual(['Bar POS kapanış raporu']);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DAY_END_MISSING_DOC' } })).toBe(1);
    expect(ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/eksik-belge`).send({ key: `POS:${term[1]}`, note: '' }), 400).code).toBeTruthy();

    // Merkez düzeltme ister; personel yeni tutarla yeniden gönderir; önceki sürüm ve gerekçe saklanır
    ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/duzeltme`).send({ reason: 'Bar POS tutarı slip ile uyuşmuyor' }), 200);
    expect((await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' })).body.code).toBe('IN_CORRECTION');
    const mine = ok(await z.get('/api/sube/gun-sonlarim'), 200);
    expect(mine[0]).toMatchObject({ status: 'CORRECTION', correctionReason: 'Bar POS tutarı slip ile uyuşmuyor' });
    // Eksik belge sonradan eklenir
    ok(await z.post(`/api/sube/gun-sonu/${sent.id}/belge`).field('posTerminalId', term[1]).attach('file', png('p1'), 'p1.png'));
    const k2 = key();
    const re = ok(await z.post(`/api/sube/gun-sonu/${sent.id}/duzelt`).send({ idempotencyKey: k2, cashSales: '0', pos: [{ terminalId: term[0], amount: '1000' }, { terminalId: term[1], amount: '550' }], other: [], missingDocs: [], reason: 'Slip yeniden kontrol edildi' }), 200);
    expect(re).toMatchObject({ version: 2, totals: { pos: '1550.00' } });
    expect(ok(await z.post(`/api/sube/gun-sonu/${sent.id}/duzelt`).send({ idempotencyKey: k2, cashSales: '0', pos: [{ terminalId: term[0], amount: '1000' }, { terminalId: term[1], amount: '550' }], other: [], missingDocs: [] }), 200).repeated).toBe(true);
    const det = ok(await y.get(`/api/sube-gun-sonlari/rapor/${sent.id}`), 200);
    expect(det.revisions).toHaveLength(1);
    expect(det.revisions[0]).toMatchObject({ version: 1, reason: 'Slip yeniden kontrol edildi' });
    expect(det.revisions[0].snapshot.totals.pos).toBe('1500.00');
    expect(det.revisions[0].snapshot.correctionReason).toBe('Bar POS tutarı slip ile uyuşmuyor');
    // Belge düzeltmede eklendiği için takip "belge eklendi" notuyla kapanmış durumda (iz korunur)
    expect(det.missingDocs).toEqual([expect.objectContaining({ key: `POS:${term[1]}`, followUp: 'DONE', closedNote: 'Belge düzeltmede eklendi', reason: 'Cihaz kağıdı bitti' })]);
    expect(ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/eksik-belge`).send({ key: `POS:${term[1]}`, note: 'Slip sonradan eklendi' }), 200).repeated).toBe(true);
    const row = ok(await y.get('/api/sube-gun-sonlari/raporlar'), 200).items.find((x: { id: string }) => x.id === sent.id);
    expect(row.missingDocs).toBe(0);
    void br;
  });

  it('satış Genresman/merkez girişiyle zaten defterdeyse yazılmaz, yalnız karşılaştırılır; fark incelemeye düşer', async () => {
    const { t, y, z, br, cash, term } = await setup('gs-kaynak', 1);
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    await uploadDocs(z, term);
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ ...report(term, ['500']), cashSales: '1000', counted: '1000' }));
    const date = (await t.db.dayEndReport.findUniqueOrThrow({ where: { id: sent.id } })).businessDate.toISOString().slice(0, 10);
    // Merkez aynı günün satışını aktarımdan girmiş (1.400; şubenin bildirdiği 1.500)
    ok(await y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, activityId: t.activities.find((a) => a.code === 'CAFE')!.id, date, amount: '1400', accountId: cash.id }));
    expect(ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), 409).code).toBe('SALES_EXIST');
    const before = await t.db.journal.count({ where: { tenantId: t.tenantId } });
    const det = ok(await y.get(`/api/sube-gun-sonlari/rapor/${sent.id}`), 200);
    expect(det.sources).toMatchObject({ reported: '1500.00', recordedElsewhere: '1400.00', compare: { status: 'DIFFERENT', difference: '-100.00' } });
    const v = ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'verify' }), 200);
    expect(v.verify).toEqual({ status: 'DIFFERENT', difference: '-100.00' });
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId, NOT: { type: 'CASH_COUNT_DIFF' } } })).toBe(before);
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DAY_END_SOURCE_DIFF' } })).toBe(1);
    // Gerekçesiz "yazmadan kapat" reddedilir (ayrı rapor)
    expect(ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'skip' }), 400).code).toBeTruthy();
  });

  it('iki vardiya: devirde toplam girilmez, gün sonu bir kez; gece yarısından sonra onay önceki iş gününe yazılır', async () => {
    const { t, y, z, staff, cash, term } = await setup('gs-vardiya', 1);
    const b = await staff('ikinci');
    const ali = await t.db.user.findFirstOrThrow({ where: { tenantId: t.tenantId, name: 'ikinci (sentetik)' } });
    const s1 = ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    const yest = dayBefore(today);
    await t.db.shift.update({ where: { id: s1.id }, data: { businessDate: new Date(`${yest}T00:00:00Z`) } });
    const h = ok(await z.post('/api/sube/kasa-devret').send({ toUserId: ali.id, counted: '300' }));
    ok(await b.post(`/api/sube/devir/${h.id}/teslim-al`).send({ counted: '300' }), 200);
    const s2 = await t.db.shift.findFirstOrThrow({ where: { tenantId: t.tenantId, status: 'OPEN' } });
    await t.db.shift.update({ where: { id: s2.id }, data: { businessDate: new Date(`${yest}T00:00:00Z`) } });
    // İlk vardiya artık gün sonu gönderemez (vardiya ikincide)
    expect(ok(await z.post('/api/sube/gun-sonu').send({ ...report(term, ['200']), cashSales: '800', counted: '800' }), 409).code).toBe('SHIFT_NOT_MINE');
    ok(await b.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.png'));
    ok(await b.post('/api/sube/belge').field('posTerminalId', term[0]).attach('file', png('p'), 'p.png'));
    const sent = ok(await b.post('/api/sube/gun-sonu').send({ ...report(term, ['200']), cashSales: '800', counted: '800' }));
    expect(await t.db.dayEndReport.count({ where: { tenantId: t.tenantId } })).toBe(1);
    // Karar bugün (gece yarısından sonra) verilir; kayıtlar dünün tarihini taşır
    ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), 200);
    const js = await t.db.journal.findMany({ where: { tenantId: t.tenantId, idempotencyKey: { startsWith: `entry:day-end:${sent.id}` } } });
    expect(js).toHaveLength(2);
    expect(js.every((j) => j.date.toISOString().slice(0, 10) === yest)).toBe(true);
    expect(Number(await bal(t, cash.id, yest))).toBe(800);
  });

  it('başka şube ve başka müşteri erişemez; şube personeli merkez uçlarına ve başka şubenin cihazına erişemez', async () => {
    const { t, y, z, term } = await setup('gs-yetki', 1);
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    ok(await z.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z'), 'z.png'));
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ ...report(term, [null]), cashSales: '100', counted: '100' }));
    // Başka şubenin personeli
    const other = branchOf(t, 'KF-02');
    const email = `diger-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Diğer (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: other.id }] }));
    const o = request.agent(app.getHttpServer());
    ok(await o.post('/api/auth/giris').send({ email, password: PW }), 200);
    expect((await o.get(`/api/sube/gun-sonu/${sent.id}`)).status).toBe(404);
    expect((await o.post(`/api/sube/gun-sonu/${sent.id}/duzelt`).send({ idempotencyKey: key(), cashSales: '1', pos: [], other: [], missingDocs: [] })).status).toBe(404);
    expect((await o.post(`/api/sube/gun-sonu/${sent.id}/belge`).attach('file', png('x'), 'x.png')).status).toBe(404);
    await o.post('/api/sube/vardiya-ac').send({ counted: '0' });
    // Başka şubenin cihazı formda yok ve belgeye bağlanamaz
    expect((await o.get('/api/sube/gun-sonu')).body.terminals).toEqual([]);
    expect((await o.post('/api/sube/belge').field('posTerminalId', term[0]).attach('file', png('y'), 'y.png')).body.code).toBe('INVALID_REFERENCE');
    // Şube personeli merkez gün sonu uçlarına ve cihaz tanımına erişemez
    for (const p of ['/api/sube-gun-sonlari/raporlar', `/api/sube-gun-sonlari/rapor/${sent.id}`]) expect((await z.get(p)).status).toBe(403);
    expect((await z.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' })).status).toBe(403);
    expect((await z.post(`/api/sube-ayarlari/${branchOf(t, 'KF-01').id}/pos-cihazlari`).send({})).status).toBe(403);
    // Başka müşteri
    const s = await secondTenant();
    const y2 = await login(app, `yonetici@${s.slug}.test`);
    expect((await y2.get(`/api/sube-gun-sonlari/rapor/${sent.id}`)).status).toBe(404);
    expect((await y2.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' })).status).toBe(404);
    expect((await y2.get('/api/sube-gun-sonlari/raporlar')).body.items).toEqual([]);
  });

  it('POS cihazı: aktiflik dönemi geçmiş günleri korur; hatalı hesap reddedilir; POS olmayan şubede cihaz şartı yok', async () => {
    const { y, z, br, cash, term } = await setup('gs-cihaz', 1);
    expect(ok(await y.post(`/api/sube-ayarlari/${br.id}/pos-cihazlari`).send({ name: 'Yanlış', posAccountId: cash.id, activeFrom: today }), 422).code).toBe('POS_ACCOUNT_INVALID');
    // Cihaz dün kaldırıldı: bugünün formunda yok, geçmiş cihaz listesinde durur
    ok(await y.post(`/api/pos-cihazlari/${term[0]}/kaldir`).send({ activeTo: dayBefore(today) }), 200);
    const list = ok(await y.get(`/api/sube-ayarlari/${br.id}/pos-cihazlari`), 200);
    expect(list.items[0]).toMatchObject({ active: false, activeTo: dayBefore(today) });
    ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    expect(ok(await z.get('/api/sube/gun-sonu'), 200).terminals).toEqual([]);
    // POS'suz şube: yalnız nakit; satış 0 → belge gerekmez
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ idempotencyKey: key(), cashSales: '0', pos: [], other: [], missingDocs: [], counted: '0' }));
    expect(sent.totals).toEqual({ cash: '0.00', pos: '0.00', other: '0.00', total: '0.00' });
  });
});

describe('POS banka geçişi', () => {
  it('10.000 POS satışı, 250 komisyonla 9.750 banka girişi bekleyeni kapatır; aynı ekstre ikinci kez sonucu değiştirmez', async () => {
    const { t, y, z, posIds, term } = await setup('gs-banka', 1);
    ok(await y.put(`/api/hesaplar/${posIds[0]}/pos-komisyon`).send({ rate: '2,5' }), 200);
    const sh = ok(await z.post('/api/sube/vardiya-ac').send({ counted: '0' }));
    const d = '2026-11-02';
    await t.db.shift.update({ where: { id: sh.id }, data: { businessDate: new Date(`${d}T00:00:00Z`) } });
    await t.db.posTerminal.update({ where: { id: term[0] }, data: { activeFrom: new Date('2026-10-01T00:00:00Z') } });
    await uploadDocs(z, term);
    const sent = ok(await z.post('/api/sube/gun-sonu').send({ ...report(term, ['10000']), cashSales: '0', counted: '0' }));
    ok(await y.post(`/api/sube-gun-sonlari/rapor/${sent.id}/karar`).send({ action: 'post' }), 200);
    expect(Number(await bal(t, posIds[0]))).toBe(10000);
    const bank = t.accounts.find((a) => a.name === 'Merkez Kafe Banka (TL)')!.id;
    const csv = ['Tarih;Açıklama;Tutar;Dekont No', '03.11.2026;POS UYE ISYERI ODEMESI;9.750,00;P-1'].join('\n');
    const imp = async () => {
      const up = ok(await y.post('/api/aktarim/onizleme').field('accountId', bank).field('sourceLabel', 'Banka ekstresi').attach('file', Buffer.from(csv, 'utf8'), 'pos.csv'));
      return up.id as string;
    };
    const id1 = await imp();
    const row = (await y.get(`/api/aktarim/${id1}`)).body.rows[0];
    expect(row).toMatchObject({ postAs: 'POS_SETTLEMENT', postAccountId: posIds[0], postGross: '10000.00' });
    ok(await y.post(`/api/aktarim/${id1}/onayla`).send({}));
    expect(Number(await bal(t, posIds[0]))).toBe(0);
    const rev = (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(-amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind = 'REVENUE'`)[0].s;
    expect(Number(rev)).toBe(10000);
    const opex = (await t.db.$queryRaw<{ s: string }[]>`SELECT COALESCE(SUM(amount),0)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind = 'OPEX'`)[0].s;
    expect(Number(opex)).toBe(250);
    const before = await t.db.journal.count({ where: { tenantId: t.tenantId } });
    const id2 = await imp();
    expect((await y.get(`/api/aktarim/${id2}`)).body.counts.duplicates).toBe(1);
    expect(await t.db.journal.count({ where: { tenantId: t.tenantId } })).toBe(before);
    expect(Number(await bal(t, posIds[0]))).toBe(0);
  });
});
