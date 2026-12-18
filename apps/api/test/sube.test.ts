/**
 * Paket 04: şube paneli, QR giriş, vardiya ve kasa devri, şube masrafı ve merkez onayı, personel masraf iadesi,
 * belge sınıflandırma/okuma, eksik ve mükerrer belge, şube performansı. Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import * as core from '@dijitai-finans/core';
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

type T = Awaited<ReturnType<typeof freshTenant>>;
const PW = 'Sube-Parola-2026!';
const png = (seed: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${seed}`)]);
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!;
const cashOf = (t: T, code: string) => t.accounts.find((a) => a.branchId === branchOf(t, code).id && a.kind === 'CASH' && !a.informal)!;

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const br = branchOf(t, 'KF-01');
  const mk = async (name: string) => {
    const email = `${name}-${t.slug}@sube.test`;
    const r = await y.post('/api/kullanicilar').send({ email, name: `${name} (sentetik)`, role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] });
    expect(r.status).toBe(201);
    return { id: r.body.id as string, email };
  };
  const ali = await mk('ali');
  const ayse = await mk('ayse');
  const cat = (await t.db.expenseCategory.findFirst({ where: { tenantId: t.tenantId, kind: 'OPEX', active: true, name: 'Temizlik' } })) ?? (await t.db.expenseCategory.findFirstOrThrow({ where: { tenantId: t.tenantId, kind: 'OPEX', active: true } }));
  return { t, y, br, ali, ayse, cat };
}

const staffLogin = async (email: string, branchLink?: string) => {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post('/api/auth/giris').send({ email, password: PW, ...(branchLink ? { branchLink } : {}) });
  return { agent, r };
};
const journals = (t: T) => t.db.journal.count({ where: { tenantId: t.tenantId } });

describe('Şube personeli rolü ve QR giriş', () => {
  it('şube personeli yalnız şube paneline erişir; QR zorunluluğu, iptal ve müşteri ayrımı', async () => {
    const { t, y, br, ali } = await setup('sube-rol');
    // Kural: şube personeline işlem izni ve işletme kapsamı verilemez
    const bp = await y.post('/api/kullanicilar').send({ email: `x-${t.slug}@sube.test`, name: 'Xx Personel', role: 'BRANCH_STAFF', password: PW, permissions: ['approve'], scopes: [{ branchId: br.id }] });
    expect(bp.status, JSON.stringify(bp.body)).toBe(422);
    const bs = await y.post('/api/kullanicilar').send({ email: `x-${t.slug}@sube.test`, name: 'Xx Personel', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ businessId: t.businesses.A }] });
    expect(bs.status, JSON.stringify(bs.body)).toBe(422);

    const { agent: a, r } = await staffLogin(ali.email);
    expect(r.status).toBe(200);
    expect(r.body.home).toBe('/sube');
    expect(r.body.user.branchId).toBe(br.id);
    for (const p of ['/api/panel', '/api/hareketler', '/api/kasa-defteri', '/api/cariler', '/api/sube-onaylari', '/api/belgeler/eksik', '/api/sube-ayarlari', '/api/kullanicilar', '/api/ozet']) {
      const res = await a.get(p);
      expect(res.status, p).toBe(403);
    }
    expect((await a.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: t.businesses.A, branchId: br.id, date: '2026-12-01', amount: '10', accountId: cashOf(t, 'KF-01').id })).status).toBe(403);
    const st = await a.get('/api/sube/durum');
    expect(st.status).toBe(200);
    expect(st.body.branch.name).toBe(br.name);
    expect(JSON.stringify(st.body)).not.toMatch(/balance|bakiye|expected/i);
    // Merkez ekibi şube paneline giremez
    expect((await y.get('/api/sube/durum')).status).toBe(403);

    // QR bağlantısı: belirteç bir kez döner; herkese açık uç yalnız şube adını verir
    const link = await y.post(`/api/sube-ayarlari/${br.id}/baglanti`).send({ label: 'Kasa tableti' });
    expect(link.status).toBe(201);
    const token = new URL(`http://x${link.body.path}`).searchParams.get('b')!;
    const pub = await request(app.getHttpServer()).get(`/api/auth/sube-baglantisi/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body).toEqual({ branchName: br.name });
    expect((await request(app.getHttpServer()).get('/api/auth/sube-baglantisi/yanlis-belirtec-yanlis-belirtec-yanlis')).status).toBe(404);
    const row = await t.db.branchAccessLink.findFirstOrThrow({ where: { id: link.body.id } });
    expect(row.tokenHash).not.toContain(token);

    // QR zorunlu: bağlantısız giriş reddedilir, bağlantıyla kabul edilir
    expect((await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cashOf(t, 'KF-01').id, autoApproveLimit: '500', dailyAutoLimit: '1000', documentRequiredAbove: '0', requireQr: true })).status).toBe(200);
    expect((await staffLogin(ali.email)).r.body.code).toBe('QR_REQUIRED');
    expect((await staffLogin(ali.email, token)).r.status).toBe(200);
    // Başka şubenin bağlantısı: kullanıcının o şubede yetkisi yok
    const other = await y.post(`/api/sube-ayarlari/${branchOf(t, 'KF-02').id}/baglanti`).send({ label: 'Diğer şube' });
    const otherToken = new URL(`http://x${other.body.path}`).searchParams.get('b')!;
    expect((await staffLogin(ali.email, otherToken)).r.body.code).toBe('BRANCH_NOT_ALLOWED');
    // İptal edilen bağlantı çalışmaz
    expect((await y.post(`/api/sube-baglantilari/${link.body.id}/iptal`)).status).toBe(200);
    expect((await staffLogin(ali.email, token)).r.body.code).toBe('LINK_INVALID');
    // Patron ve finans çalışanı ayar değiştiremez
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.get('/api/sube-ayarlari')).status).toBe(403);
    const f = await login(app, `finans1@${t.slug}.test`);
    expect((await f.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: null, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false })).status).toBe(403);
    // İkinci müşterinin yöneticisi bu şubeyi göremez
    const s2 = await secondTenant();
    const y2 = await login(app, `yonetici@${s2.slug}.test`);
    expect((await y2.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: null, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false })).status).toBe(404);
    expect((await y2.get('/api/sube-ayarlari')).body.branches.find((b: { id: string }) => b.id === br.id)).toBeUndefined();
  });

  it('çalışma saatleri doğrulanır ve kaydedilir', async () => {
    const { y, br } = await setup('sube-saat');
    const days = [1, 2, 3, 4, 5, 6, 7].map((d) => ({ weekday: d, closed: d === 7, opensAt: d === 7 ? null : '08:00', closesAt: d === 7 ? null : d >= 5 ? '02:00' : '22:00' }));
    expect((await y.put(`/api/sube-ayarlari/${br.id}/saatler`).send({ days: days.slice(0, 6) })).status).toBe(400);
    expect((await y.put(`/api/sube-ayarlari/${br.id}/saatler`).send({ days: days.map((d) => (d.weekday === 1 ? { ...d, closesAt: null } : d)) })).status).toBe(400);
    expect((await y.put(`/api/sube-ayarlari/${br.id}/saatler`).send({ days })).status).toBe(200);
    const s = (await y.get('/api/sube-ayarlari')).body.branches.find((b: { id: string }) => b.id === br.id);
    expect(s.hours.find((h: { weekday: number }) => h.weekday === 5)).toEqual({ weekday: 5, closed: false, opensAt: '08:00', closesAt: '02:00' });
    expect(s.hours.find((h: { weekday: number }) => h.weekday === 7).closed).toBe(true);
  });
});

describe('Vardiya, kasa devri ve teslim doğrulaması', () => {
  it('kör sayım, tek açık vardiya, devirde fark incelemeye düşer ve para hareketi oluşmaz, gün sonu sayımı kaydedilir', async () => {
    const { t, y, br, ali, ayse } = await setup('sube-vardiya');
    const cash = cashOf(t, 'KF-01');
    await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false });
    const a = (await staffLogin(ali.email)).agent;
    const b = (await staffLogin(ayse.email)).agent;
    const j0 = await journals(t);

    const o = await a.post('/api/sube/vardiya-ac').send({ counted: '100' });
    expect(o.status).toBe(201);
    expect(o.body).not.toHaveProperty('expected');
    expect((await b.post('/api/sube/vardiya-ac').send({ counted: '100' })).body.code).toBe('SHIFT_OPEN');
    // Açılışta beklenen 0, sayılan 100: fark incelemeye düşer, defter kaydı oluşmaz
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'SHIFT_OPEN_DIFF' } })).toBe(1);
    expect(await journals(t)).toBe(j0);

    // Devir: Ali 100 sayar; Ayşe 90 sayar → fark −10, devir "farklı" kaydı, inceleme
    expect((await a.post('/api/sube/kasa-devret').send({ toUserId: ali.id, counted: '100' })).body.code).toBe('HANDOVER_SELF');
    const h = await a.post('/api/sube/kasa-devret').send({ toUserId: ayse.id, counted: '100' });
    expect(h.status).toBe(201);
    expect((await a.post('/api/sube/vardiya-ac').send({ counted: '100' })).body.code).toBe('HANDOVER_PENDING');
    const sb = await b.get('/api/sube/durum');
    expect(sb.body.handoverToMe.id).toBe(h.body.id);
    expect(JSON.stringify(sb.body.handoverToMe)).not.toContain('100'); // teslim alan, teslim edenin saydığını görmez
    const rcv = await b.post(`/api/sube/devir/${h.body.id}/teslim-al`).send({ counted: '90' });
    expect(rcv.status).toBe(200);
    expect(rcv.body.matched).toBe(false);
    const ho = await t.db.cashHandover.findUniqueOrThrow({ where: { id: h.body.id } });
    expect(ho.status).toBe('DISPUTED');
    expect(ho.difference!.toFixed(2)).toBe('-10.00');
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'CASH_HANDOVER_DIFF' } })).toBe(1);
    expect(await journals(t)).toBe(j0); // devir para hareketi üretmez
    expect((await b.post(`/api/sube/devir/${h.body.id}/teslim-al`).send({ counted: '90' })).status).toBe(409);

    // Geri alma yalnız teslim alınmadan
    expect((await a.post(`/api/sube/devir/${h.body.id}/iptal`)).status).toBe(409);

    // Gün sonu: Ayşe 90 sayar; Z 340, kart 250 → nakit satış 90. Satış merkez onayına gider; sayım bekletilir.
    // (Paket 04'te sayım satışsız yapılıyor ve günün 90 TL nakit satışı sahte +90 "sayım farkı" olarak deftere geçiyordu.)
    const c = await b.post('/api/sube/vardiya-kapat').send({ counted: '90', cardTotal: '250', zReportTotal: '340' });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ closed: true, hasDifference: false, salesPending: true, countDeferred: true });
    expect(c.body).not.toHaveProperty('expected');
    expect(await t.db.cashCount.count({ where: { tenantId: t.tenantId, moneyAccountId: cash.id } })).toBe(0);
    expect(await journals(t)).toBe(j0);
    const list = await y.get('/api/sube-gun-sonlari');
    const day = list.body.items.find((x: { id: string }) => x.id === c.body.id);
    expect(day).toMatchObject({ zReportTotal: '340.00', cardTotal: '250.00', cashSales: '90.00', counted: '90.00', preview: { expectedAfter: '90.00', difference: '0.00' } });
    const dec = await y.post(`/api/sube-gun-sonlari/${c.body.id}/karar`).send({ action: 'post' });
    expect(dec.status).toBe(200);
    expect(dec.body).toMatchObject({ status: 'POSTED', cashSale: '90.00', cardSale: '250.00', count: { difference: '0.00' } });
    const cc = await t.db.cashCount.findFirstOrThrow({ where: { tenantId: t.tenantId, moneyAccountId: cash.id } });
    expect(cc.counted.toFixed(2)).toBe('90.00');
    expect(cc.difference.toFixed(2)).toBe('0.00');
    expect(await journals(t)).toBe(j0 + 2); // nakit satış + kartlı satış; sayım farkı yok
    expect((await y.post(`/api/sube-gun-sonlari/${c.body.id}/karar`).send({ action: 'post' })).status).toBe(409);
    expect((await b.post('/api/sube/vardiya-kapat').send({ counted: '90' })).body.code).toBe('NO_OPEN_SHIFT');

    // Her kör sayım değiştirilemez fiziksel sayım kaydıdır: açılış 100, devreden 100, devralan 90, gün sonu 90
    const pcs = await t.db.physicalCount.findMany({ where: { tenantId: t.tenantId, moneyAccountId: cash.id }, orderBy: { countedAt: 'asc' } });
    expect(pcs.map((p) => `${p.kind}:${p.counted.toFixed(2)}`)).toEqual(['OPEN:100.00', 'HANDOVER:100.00', 'RECEIVE:90.00', 'CLOSE:90.00']);
    expect(cc.physicalCountId).toBe(pcs[3].id);
    await expect(t.db.physicalCount.update({ where: { id: pcs[3].id }, data: { counted: '100' } })).rejects.toThrow(/değiştirilemez/);
    await expect(t.db.physicalCount.delete({ where: { id: pcs[3].id } })).rejects.toThrow(/değiştirilemez/);
    await expect(t.db.cashCount.update({ where: { id: cc.id }, data: { counted: '100' } })).rejects.toThrow(/değiştirilemez/);
    await expect(t.db.cashCount.delete({ where: { id: cc.id } })).rejects.toThrow(/silinemez/);
  });
});

describe('Şube masrafı, merkez onayı ve personel masraf iadesi', () => {
  it('limit içi kendiliğinden, limit üstü merkez onayıyla; aynı masraf ikinci gider oluşturmaz; iade kısmi ve kalanla sınırlı', async () => {
    const { t, y, br, ali, cat } = await setup('sube-masraf');
    const cash = cashOf(t, 'KF-01');
    await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '500', dailyAutoLimit: '500', documentRequiredAbove: '100', requireQr: false });
    // Limitli kendiliğinden onay müşteri ayarıyla açılır (pilot varsayılanı kapalı)
    expect((await y.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true })).status).toBe(200);
    const a = (await staffLogin(ali.email)).agent;
    const opex = async () => (await t.db.$queryRaw<{ s: string | null }[]>`SELECT sum(amount)::text s FROM journal_line WHERE "tenantId" = ${t.tenantId}::uuid AND kind = 'OPEX'`)[0].s ?? '0';
    const send = (fields: Record<string, string>, file?: Buffer) => {
      let r = a.post('/api/sube/masraf');
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      if (file) r = r.attach('file', file, 'fis.png');
      return r;
    };
    const base = { categoryId: cat.id, description: 'Temizlik malzemesi', paidFrom: 'CASH' };

    // 1) 80 TL belgesiz (sınır 100): kendiliğinden onay, kasa gideri
    const k1 = key();
    const e1 = await send({ ...base, idempotencyKey: k1, amount: '80' });
    expect(e1.status).toBe(201);
    expect(e1.body).toMatchObject({ status: 'APPROVED', autoApproved: true });
    // Aynı istek tekrar: ikinci gider yok
    const again = await send({ ...base, idempotencyKey: k1, amount: '80' });
    expect(again.body.repeated).toBe(true);
    expect(await opex()).toBe('80.00');

    // 2) 300 TL belgesiz: belge gerekli → merkez onayı
    const e2 = await send({ ...base, idempotencyKey: key(), amount: '300' });
    expect(e2.body.status).toBe('PENDING');
    expect(e2.body.reasons.join(' ')).toContain('belge gerekli');
    // 3) 450 TL belgeli: günlük toplam (80 + 450 > 500) aşılıyor → merkez onayı
    const e3 = await send({ ...base, idempotencyKey: key(), amount: '450', docType: 'FIS' }, png('e3'));
    expect(e3.body.status).toBe('PENDING');
    expect(e3.body.document.docType).toBe('FIS');
    expect(e3.body.reasons.join(' ')).toContain('Günlük');
    // Aynı belge ikinci kez yüklenemez
    const dupe = await send({ ...base, idempotencyKey: key(), amount: '20' }, png('e3'));
    expect(dupe.status).toBe(409);
    expect(dupe.body.code).toBe('DUPLICATE_DOCUMENT');
    expect(await opex()).toBe('80.00');

    // Merkez: onay izni olmayan finans çalışanı karar veremez
    const f = await login(app, `finans2@${t.slug}.test`);
    expect((await f.post(`/api/sube-onaylari/${e3.body.id}/onayla`).send({})).status).toBe(403);
    const list = await y.get('/api/sube-onaylari');
    expect(list.body.pending).toBe(2);
    expect(list.body.items.find((x: { id: string }) => x.id === e3.body.id).documents[0].docType).toBe('FIS');
    const ap = await y.post(`/api/sube-onaylari/${e3.body.id}/onayla`).send({ note: 'Uygun' });
    expect(ap.status).toBe(200);
    expect((await y.post(`/api/sube-onaylari/${e3.body.id}/onayla`).send({})).status).toBe(409);
    expect(await opex()).toBe('530.00');
    // Onaylanan masrafın belgesi deftere bağlanır
    const doc = await t.db.document.findFirstOrThrow({ where: { branchExpenseId: e3.body.id } });
    expect(doc.journalId).toBe(ap.body.journalId);
    // Red: gerekçe zorunlu, deftere yazılmaz
    expect((await y.post(`/api/sube-onaylari/${e2.body.id}/reddet`).send({ note: 'x' })).status).toBe(400);
    expect((await y.post(`/api/sube-onaylari/${e2.body.id}/reddet`).send({ note: 'Fiş eksik, yeniden girin' })).status).toBe(200);
    expect(await opex()).toBe('530.00');

    // 4) Personel cebinden 250 TL: her zaman merkez onayı; onayda gider + personele borç
    const emp = await t.db.employee.findFirstOrThrow({ where: { tenantId: t.tenantId, branchId: br.id } });
    const e4 = await send({ ...base, paidFrom: 'EMPLOYEE', employeeId: emp.id, idempotencyKey: key(), amount: '250', docType: 'FIS' }, png('e4'));
    expect(e4.body.status).toBe('PENDING');
    expect((await y.post(`/api/sube-onaylari/${e4.body.id}/onayla`).send({})).status).toBe(200);
    expect(await opex()).toBe('780.00');
    const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!;
    const pay = (amount: string, k = key()) => y.post(`/api/sube-onaylari/${e4.body.id}/iade-ode`).send({ accountId: bank.id, amount, date: core.todayInTz(), idempotencyKey: k });
    const k5 = key();
    expect((await pay('100', k5)).body.remaining).toBe('150.00');
    expect((await pay('100', k5)).body.repeated).toBe(true); // tekrar: ikinci ödeme yok
    expect((await pay('200')).body.code).toBe('OVERPAY');
    expect((await pay('150')).body.remaining).toBe('0.00');
    expect(await opex()).toBe('780.00'); // iade ödemesi gider oluşturmaz
    const iadeler = (await y.get('/api/sube-onaylari')).body.reimbursements;
    expect(iadeler.find((x: { id: string }) => x.id === e4.body.id)).toBeUndefined();
    // Şube personeli kendi listesinde durumları görür; başka şubenin/merkezin kaydını göremez
    const mine = (await a.get('/api/sube/durum')).body.expenses;
    expect(mine.map((x: { status: string }) => x.status).sort()).toEqual(['APPROVED', 'APPROVED', 'APPROVED', 'REJECTED']);
  });

  it('pilot varsayılanı: kendiliğinden onay kapalı, limit içindeki masraf da merkez onayına gider; yalnız yönetici açabilir', async () => {
    const { t, y, br, ali, cat } = await setup('sube-otoonay');
    await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cashOf(t, 'KF-01').id, autoApproveLimit: '500', dailyAutoLimit: null, documentRequiredAbove: '1000', requireQr: false });
    const st = (await y.get('/api/sube-ayarlari')).body;
    expect(st.autoApproveEnabled).toBe(false);
    // Şube limiti saklanır (altyapı korunur) ama uygulanmaz
    expect(st.branches.find((b: { id: string }) => b.id === br.id).setting.autoApproveLimit).toBe('500.00');
    const a = (await staffLogin(ali.email)).agent;
    expect((await a.get('/api/sube/durum')).body.limits.autoApproveLimit).toBe('0.00');
    const j0 = await journals(t);
    const e = await a.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '50').field('categoryId', cat.id).field('description', 'Su').field('paidFrom', 'CASH');
    expect(e.status).toBe(201);
    expect(e.body).toMatchObject({ status: 'PENDING', autoApproved: false });
    expect(e.body.reasons).toContain('Kendiliğinden onay kapalı: her şube masrafı merkez onayına gider');
    expect(await journals(t)).toBe(j0);
    // Finans çalışanı, patron ve şube personeli ayarı değiştiremez
    const f = await login(app, `finans1@${t.slug}.test`);
    expect((await f.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true })).status).toBe(403);
    expect((await (await login(app, `patron@${t.slug}.test`)).put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true })).status).toBe(403);
    expect((await a.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true })).status).toBe(403);
    // Yönetici açınca limit yeniden uygulanır; kapatınca yine her masraf onaya gider
    expect((await y.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true })).body.autoApproveEnabled).toBe(true);
    expect((await a.get('/api/sube/durum')).body.limits.autoApproveLimit).toBe('500.00');
    expect((await a.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '60').field('categoryId', cat.id).field('description', 'Su').field('paidFrom', 'CASH')).body.status).toBe('APPROVED');
    expect((await y.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: false })).status).toBe(200);
    expect((await a.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '70').field('categoryId', cat.id).field('description', 'Su').field('paidFrom', 'CASH')).body.status).toBe('PENDING');
    expect(await t.db.auditLog.count({ where: { tenantId: t.tenantId, action: 'control_setting.branch_auto_approve' } })).toBe(2);
    // İkinci müşterinin ayarı etkilenmez
    const s2 = await secondTenant();
    expect((await (await login(app, `yonetici@${s2.slug}.test`)).get('/api/sube-ayarlari')).body.autoApproveEnabled).toBe(false);
  });

  it('eşzamanlı aynı masraf isteği tek gider oluşturur', async () => {
    const { t, y, br, ali, cat } = await setup('sube-eszaman');
    await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cashOf(t, 'KF-01').id, autoApproveLimit: '500', dailyAutoLimit: null, documentRequiredAbove: '1000', requireQr: false });
    await y.put('/api/sube-ayarlari/kendiliginden-onay').send({ enabled: true });
    const a = (await staffLogin(ali.email)).agent;
    const k = key();
    const fire = () => a.post('/api/sube/masraf').field('idempotencyKey', k).field('amount', '50').field('categoryId', cat.id).field('description', 'Su').field('paidFrom', 'CASH');
    const rs = await Promise.all([fire(), fire(), fire()]);
    expect(rs.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect(await t.db.branchExpense.count({ where: { tenantId: t.tenantId } })).toBe(1);
    const n = await t.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM journal WHERE "tenantId" = ${t.tenantId}::uuid AND "idempotencyKey" LIKE 'entry:branch-expense:%'`;
    expect(Number(n[0].n)).toBe(1);
  });
});

describe('Belge okuma, sınıflandırma, eksik ve mükerrer belge, performans', () => {
  it('sunucuda okuma türü ve alanları önerir, benzer belgeyi işaretler, kullanım ve maliyet kaydeder', async () => {
    const { t, y, br, ali, cat } = await setup('sube-belge');
    await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cashOf(t, 'KF-01').id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false });
    await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local', ocrUnitCost: 0.05, ocrMonthlyLimit: 10 });
    const ocr = app.get(OcrService);
    ocr.recognizer = async () => 'ÖRNEK KAFE (SENTETİK)\nVKN: 1234567890\nTARİH: 14.12.2026\nFİŞ NO: 0042\nTOPKDV 19,55\nTOPLAM *195,50';
    const a = (await staffLogin(ali.email)).agent;
    const send = (seed: string, amount: string) => a.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', amount).field('categoryId', cat.id).field('description', 'Market').field('paidFrom', 'CASH').attach('file', png(seed), 'IMG_0001.png');
    const e1 = await send('o1', '195.50');
    expect(e1.status).toBe(201);
    expect(e1.body.document).toMatchObject({ docType: 'DIGER', source: 'AUTO', ocrQueued: true });
    const r1 = await ocr.processTenant(t.tenantId);
    expect(r1.done).toBe(1);
    const d1 = await t.db.document.findFirstOrThrow({ where: { branchExpenseId: e1.body.id } });
    // Okuma yalnız öneri üretir: tür kullanıcı onayı olmadan değişmez
    expect(d1.docType).toBe('DIGER');
    expect(d1.extracted).toMatchObject({ date: '2026-12-14', total: '195.50', documentNo: '0042', taxId: '1234567890', suggestedType: 'FIS', source: 'OCR', reviewed: false });
    // Şube personeli ve onay izni olmayan merkez kullanıcısı öneriyi uygulayamaz; belge yetkili kullanıcı uygular
    expect((await a.post(`/api/sube-belgeleri/${d1.id}/oneri`).send({ action: 'accept' })).status).toBe(403);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    expect((await f2.post(`/api/sube-belgeleri/${d1.id}/oneri`).send({ action: 'accept' })).status).toBe(403);
    const acc = await y.post(`/api/sube-belgeleri/${d1.id}/oneri`).send({ action: 'accept' });
    expect(acc.status).toBe(200);
    expect(acc.body.docType).toBe('FIS');
    expect((await y.post(`/api/sube-belgeleri/${d1.id}/oneri`).send({ action: 'reject' })).status).toBe(409);
    expect(await t.db.document.findUniqueOrThrow({ where: { id: d1.id } })).toMatchObject({ docType: 'FIS', docTypeSource: 'USER' });
    // Farklı fotoğraf, aynı fiş: benzer belge olarak işaretlenir ve incelemeye düşer
    const e2 = await send('o2', '195.50');
    await ocr.processTenant(t.tenantId);
    const d2 = await t.db.document.findFirstOrThrow({ where: { branchExpenseId: e2.body.id } });
    expect(d2.duplicateOfId).toBe(d1.id);
    // Öneri reddedilebilir; tür değişmez
    expect((await y.post(`/api/sube-belgeleri/${d2.id}/oneri`).send({ action: 'reject' })).status).toBe(200);
    expect(await t.db.document.findUniqueOrThrow({ where: { id: d2.id } })).toMatchObject({ docType: 'DIGER' });
    expect(await t.db.reviewItem.count({ where: { tenantId: t.tenantId, kind: 'DUPLICATE_DOCUMENT' } })).toBe(1);
    const jobs = await t.db.ocrJob.findMany({ where: { tenantId: t.tenantId } });
    expect(jobs.map((j) => [j.status, j.pages, j.cost.toFixed(4)])).toEqual([['DONE', 1, '0.0500'], ['DONE', 1, '0.0500']]);
    // Kullanım ve maliyet bağlantı ayarlarında görünür
    expect((await y.get('/api/baglanti-ayarlari')).body.ocr).toMatchObject({ monthJobs: 2, monthPages: 2, monthCost: '0.1000' });
    // Kullanıcının seçtiği tür okumadan sonra değişmez
    const e3 = await a.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '10').field('categoryId', cat.id).field('description', 'Fatura').field('paidFrom', 'CASH').field('docType', 'FATURA').attach('file', png('o3'), 'x.png');
    await ocr.processTenant(t.tenantId);
    expect((await t.db.document.findFirstOrThrow({ where: { branchExpenseId: e3.body.id } })).docType).toBe('FATURA');
    // Aylık sınır: sınır dolunca okunmadan bırakılır
    await y.put('/api/baglanti-ayarlari').send({ ocrMonthlyLimit: 3 });
    await send('o4', '5');
    const r4 = await ocr.processTenant(t.tenantId);
    expect(r4.skipped).toBe(1);
    // Okuma hatası: artan aralıkla yeniden denenir
    ocr.recognizer = async () => {
      throw new Error('okuyucu hatası');
    };
    await y.put('/api/baglanti-ayarlari').send({ ocrMonthlyLimit: null });
    await send('o5', '6');
    await ocr.processTenant(t.tenantId);
    const failed = await t.db.ocrJob.findFirstOrThrow({ where: { tenantId: t.tenantId, error: 'okuyucu hatası' } });
    expect(failed).toMatchObject({ status: 'QUEUED', attempts: 1 });
    ocr.recognizer = null;

    // Merkez: şube belgeleri, benzer belge sayısı, eksik belge (kart toplamı girilip POS slipi eklenmemiş gün sonu)
    await t.db.ocrJob.updateMany({ where: { tenantId: t.tenantId, status: 'QUEUED' }, data: { status: 'FAILED' } });
    const o = await a.post('/api/sube/vardiya-ac').send({ counted: '0' });
    expect(o.status).toBe(201);
    const z = await a.post('/api/sube/belge').field('docType', 'Z_RAPORU').attach('file', png('z1'), 'z.png');
    expect(z.status).toBe(201);
    await a.post('/api/sube/vardiya-kapat').send({ counted: '0', cardTotal: '120', zReportTotal: '120' });
    const docs = await y.get('/api/sube-belgeleri');
    expect(docs.status).toBe(200);
    expect(docs.body.duplicates).toBe(1);
    expect(docs.body.missing.map((m: { kind: string }) => m.kind)).toContain('POS_SLIP');
    expect(docs.body.missing.map((m: { kind: string }) => m.kind)).not.toContain('Z_RAPORU');
    // Şube personeli merkez belge listesini göremez
    expect((await a.get('/api/sube-belgeleri')).status).toBe(403);

    const perf = await y.get('/api/sube-performansi');
    const row = perf.body.branches.find((b: { branchId: string }) => b.branchId === br.id);
    expect(row).toMatchObject({ shifts: 1, dayEnds: 1, pending: 5 });
    expect(row.docs).toBeGreaterThanOrEqual(6);
    // Başka şubede vardiya yok: zamanında açılış oranı üretilmez (payda yok)
    expect(perf.body.branches.find((b: { branchId: string }) => b.branchId === branchOf(t, 'KF-02').id).onTimeOpenPct).toBeNull();
  });
});
