/**
 * Paket 10.2 — kritik belge kotası ve ayrı lisans sayaçları. Gerçek PostgreSQL, sentetik veri.
 * - Normal belge toplam alanı aşamaz; kritik belge (gider belgesi, Z raporu, POS gün sonu, ödeme dekontu) %10 ek alanı kullanır.
 * - Sınıflandırma sunucuda kayda göre yapılır; istemcinin gönderdiği tür kritik yapmaz.
 * - Ek alan da doluysa finansal kayıt korunur, eksik belge kaydı açılır, sonra aynı kayda yüklenince kapanır.
 * - Belge zorunluluğu atlanmaz; var olan belgeler silinmez, açılabilir kalır.
 * - %80 ve %100 bildirimleri merkez yöneticisine birer kez gider.
 * - Eşzamanlı yüklemeler toplam alanı ve ek alanı aşamaz.
 * - Sayaçlar yalnız bilgi verir; kişi bir kez sayılır, firmasız kasa ve kapalı şube sayılmaz.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { freshTenant, key, login, makeApp } from './helpers';
import { setTenantPlan } from '../src/admin/plan';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
}, 120000);
afterAll(async () => app?.close());

const MB = 1024 * 1024;
const PDF = (tag: string, kb: number) => Buffer.concat([Buffer.from(`%PDF-1.4\n% sentetik ${tag} ${key()}\n`), Buffer.alloc(kb * 1024, 0x20), Buffer.from('\n%%EOF\n')]);
const PNG = (kb: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`sentetik-${key()}`), Buffer.alloc(kb * 1024, 1)]);
const ok = (r: request.Response, status = 201) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });

async function setup(label: string) {
  const t = await freshTenant(label);
  const y = await login(app, `yonetici@${t.slug}.test`);
  const a = await login(app, `finans1@${t.slug}.test`);
  const bank = t.accounts.find((x) => x.businessId === t.businesses.A && x.kind === 'BANK')!.id;
  const expense = async () => ok(await a.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_PAID', businessId: t.businesses.A, date: '2026-11-07', amount: '1250', accountId: bank, category: 'Temizlik' })).id as string;
  const used = async () => Number((await t.db.$queryRaw<{ b: bigint }[]>`SELECT coalesce(sum(size),0)::bigint b FROM document WHERE "tenantId" = ${t.tenantId}::uuid`)[0].b);
  return { t, y, a, bank, expense, used };
}

describe('Paket 10.2 — kritik belge kotası', () => {
  it('normal belge sınırda durur, kritik belge %10 ek alanı kullanır; ek alan da dolunca kayıt korunur ve eksik belge açılır', async () => {
    const { t, a, expense, used } = await setup('k102a');
    const j1 = await expense();
    const j2 = await expense();
    const lease = t.leases[0];
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '1' });
    // 1) ~900 KB kritik (gider hareketi) → normal alan içinde
    const r1 = ok(await a.post('/api/belgeler').field('journalId', j1).field('kind', 'INVOICE').attach('file', PDF('g1', 900), 'gider.pdf'));
    expect(r1.critical).toBe('GIDER_BELGESI');
    expect(r1.extraSpace).toBe(false);
    // 2) normal belge (kira sözleşmesi) 200 KB → toplam 1 MB'ı aşar, reddedilir (normal sınır)
    const n = await a.post('/api/belgeler').field('leaseId', lease.id).field('kind', 'CONTRACT').attach('file', PDF('n1', 200), 'sozlesme.pdf');
    expect(n.status).toBe(422);
    expect(n.body.code).toBe('QUOTA_EXCEEDED');
    expect(n.body.details.critical).toBe(false);
    // İstemci "dekont" dese de kira kaydı kritik değildir (sunucu sınıflandırması)
    const n2 = await a.post('/api/belgeler').field('leaseId', lease.id).field('kind', 'RECEIPT').attach('file', PDF('n2', 200), 'dekont.pdf');
    expect(n2.status).toBe(422);
    // 3) kritik 200 KB → ek alana sığar (≤ 1,1 MB)
    const r3 = ok(await a.post('/api/belgeler').field('journalId', j2).field('kind', 'RECEIPT').attach('file', PDF('g2', 150), 'dekont2.pdf'));
    expect(r3.extraSpace).toBe(true);
    expect(await used()).toBeGreaterThan(MB);
    expect(await used()).toBeLessThanOrEqual(MB + Math.floor(MB * 0.1));
    // 4) kritik 200 KB daha → ek alan da dolu: 422, eksik belge kaydı açıldı, hareket duruyor
    const before = await t.db.document.count({ where: { tenantId: t.tenantId } });
    const r4 = await a.post('/api/belgeler').field('journalId', j2).field('kind', 'RECEIPT').attach('file', PDF('g3', 200), 'dekont3.pdf');
    expect(r4.status).toBe(422);
    expect(r4.body.code).toBe('QUOTA_EXCEEDED');
    expect(r4.body.details.gap.label).toBe('Gider belgesi');
    expect(await t.db.document.count({ where: { tenantId: t.tenantId } })).toBe(before);
    expect(await t.db.journal.count({ where: { id: j2 } })).toBe(1);
    // Tekrar deneme ikinci eksik belge açmaz
    await a.post('/api/belgeler').field('journalId', j2).field('kind', 'RECEIPT').attach('file', PDF('g4', 200), 'dekont4.pdf');
    const gaps = await t.db.documentGap.findMany({ where: { tenantId: t.tenantId } });
    expect(gaps.length).toBe(1);
    expect(gaps[0]).toMatchObject({ journalId: j2, docType: 'GIDER_BELGESI', reason: 'QUOTA', resolvedAt: null });
    // Eksik belge listesinde görünür; dosya adı saklanmaz
    const list = ok(await a.get('/api/belgeler/eksik?month=2026-11'), 200);
    expect(list.quotaGaps.map((g: { id: string }) => g.id)).toEqual([gaps[0].id]);
    expect(JSON.stringify(gaps)).not.toContain('dekont3');
    // Mevcut belgeler silinmez, açılabilir
    expect(await t.db.document.count({ where: { tenantId: t.tenantId, removedAt: null } })).toBe(2);
    const docs = ok(await a.get(`/api/belgeler?journalId=${j1}`), 200);
    const dl = await a.get(`/api/belgeler/${docs[0].id}/indir`);
    expect(dl.status).toBe(200);
    // 5) alan açılınca aynı kayda yüklenir, eksik belge kapanır
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '3' });
    const r5 = ok(await a.post('/api/belgeler').field('journalId', j2).field('kind', 'RECEIPT').attach('file', PDF('g5', 200), 'dekont5.pdf'));
    const g = await t.db.documentGap.findUniqueOrThrow({ where: { id: gaps[0].id } });
    expect(g.resolvedAt).not.toBeNull();
    expect(g.resolvedDocumentId).toBe(r5.id);
    expect(ok(await a.get('/api/belgeler/eksik?month=2026-11'), 200).quotaGaps).toEqual([]);
  });

  it('%80 ve %100 bildirimleri merkez yöneticisine birer kez gider; finans çalışanına ve patrona gitmez', async () => {
    const { t, a, expense } = await setup('k102b');
    const j = await expense();
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '1' });
    ok(await a.post('/api/belgeler').field('journalId', j).field('kind', 'INVOICE').attach('file', PDF('b1', 850), 'a.pdf'));
    ok(await a.post('/api/belgeler').field('journalId', j).field('kind', 'INVOICE').attach('file', PDF('b2', 20), 'b.pdf'));
    const admins = await t.db.user.findMany({ where: { tenantId: t.tenantId, role: 'CENTER_ADMIN', status: 'ACTIVE' }, select: { id: true } });
    const n80 = await t.db.notification.findMany({ where: { tenantId: t.tenantId, dedupKey: 'doc-space:80:1' } });
    expect(n80.length).toBe(admins.length);
    expect(await t.db.notification.count({ where: { tenantId: t.tenantId, dedupKey: 'doc-space:100:1' } })).toBe(0);
    ok(await a.post('/api/belgeler').field('journalId', j).field('kind', 'INVOICE').attach('file', PDF('b3', 200), 'c.pdf'));
    const n100 = await t.db.notification.findMany({ where: { tenantId: t.tenantId, dedupKey: 'doc-space:100:1' } });
    expect(n100.length).toBe(admins.length);
    const others = await t.db.user.findMany({ where: { tenantId: t.tenantId, role: { not: 'CENTER_ADMIN' } }, select: { id: true } });
    expect(await t.db.notification.count({ where: { userId: { in: others.map((o) => o.id) }, dedupKey: { startsWith: 'doc-space:' } } })).toBe(0);
  });

  it('şube masrafı: ek alan da doluysa masraf kaydedilir, belge eksik işaretlenir, belge zorunluluğu atlanmaz; sonra aynı masrafa eklenir', async () => {
    const t = await freshTenant('k102c');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = t.branches.find((b) => b.code === 'KF-01')!;
    const cash = t.accounts.find((x) => x.branchId === br.id && x.kind === 'CASH' && !x.informal)!;
    // Kendiliğinden onay açık ve limit yüksek: belge olsaydı onaylanırdı; belge zorunluluk sınırı 100 TL
    ok(await y.put(`/api/sube-ayarlari/${br.id}`).send({ cashAccountId: cash.id, autoApproveLimit: '5000', dailyAutoLimit: null, documentRequiredAbove: '100', requireQr: false }), 200);
    await t.db.controlSetting.upsert({ where: { tenantId: t.tenantId }, create: { tenantId: t.tenantId, branchAutoApprove: true }, update: { branchAutoApprove: true } });
    const PW = 'Kritik-Belge-2026!';
    const email = `kb-${t.slug}@sube.test`;
    ok(await y.post('/api/kullanicilar').send({ email, name: 'Personel (sentetik)', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: br.id }] }));
    const s = request.agent(app.getHttpServer());
    ok(await s.post('/api/auth/giris').send({ email, password: PW }), 200);
    const cat = (await t.db.expenseCategory.findFirst({ where: { tenantId: t.tenantId, kind: 'OPEX', active: true } }))!.id;
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '0' });
    const r = ok(await s.post('/api/sube/masraf').field('idempotencyKey', key()).field('amount', '450').field('categoryId', cat).field('description', 'Temizlik malzemesi (sentetik)').field('paidFrom', 'CASH').field('date', today).attach('file', PNG(30), 'fis.png'));
    expect(r.document).toBeNull();
    expect(r.documentMissing.label).toBe('Gider belgesi');
    // Belge zorunluluğu (100 TL üstü) atlanmadı: kendiliğinden onay yok
    expect(r.status).toBe('PENDING');
    expect(r.autoApproved).toBe(false);
    const e = await t.db.branchExpense.findUniqueOrThrow({ where: { id: r.id } });
    expect(e.status).toBe('PENDING');
    expect(await t.db.document.count({ where: { branchExpenseId: r.id } })).toBe(0);
    const gap = await t.db.documentGap.findFirstOrThrow({ where: { branchExpenseId: r.id } });
    expect(gap.docType).toBe('GIDER_BELGESI');
    expect(await t.db.notification.count({ where: { tenantId: t.tenantId, dedupKey: 'doc-space:110:0' } })).toBeGreaterThan(0);
    // Sonradan belge ekleme: alan hâlâ doluysa 422 + aynı eksik belge (yeni satır yok)
    const again = await s.post(`/api/sube/masraf/${r.id}/belge`).attach('file', PNG(30), 'fis2.png');
    expect(again.status).toBe(422);
    expect(again.body.details.gap.id).toBe(gap.id);
    expect(await t.db.documentGap.count({ where: { branchExpenseId: r.id } })).toBe(1);
    // Alan açılınca aynı masrafa eklenir, eksik belge kapanır
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '5' });
    const d = ok(await s.post(`/api/sube/masraf/${r.id}/belge`).attach('file', PNG(30), 'fis3.png'));
    expect(d.critical).toBe('GIDER_BELGESI');
    const closed = await t.db.documentGap.findUniqueOrThrow({ where: { id: gap.id } });
    expect(closed.resolvedDocumentId).toBe(d.id);
  });

  it('teslimat fotoğrafı gibi normal belgeler ek alanı kullanamaz; vardiyadaki Z raporu kullanır (sunucu sınıflandırması)', async () => {
    const { branchCriticalType, journalCriticalType } = await import('../src/documents/doc-store');
    expect(branchCriticalType({ shiftId: 'x' }, 'Z_RAPORU')).toBe('Z_RAPORU');
    expect(branchCriticalType({ shiftId: 'x' }, 'POS_SLIP')).toBe('POS_SLIP');
    expect(branchCriticalType({ shiftId: 'x' }, 'DEKONT')).toBe('DEKONT');
    expect(branchCriticalType({ shiftId: 'x' }, 'IRSALIYE')).toBeNull();
    expect(branchCriticalType({}, 'DIGER')).toBeNull();
    expect(branchCriticalType({}, 'Z_RAPORU')).toBeNull();
    expect(branchCriticalType({ branchExpenseId: 'x' }, 'DIGER')).toBe('GIDER_BELGESI');
    expect(journalCriticalType('PAYMENT')).toBe('DEKONT');
    expect(journalCriticalType('EXPENSE')).toBe('GIDER_BELGESI');
    expect(journalCriticalType('CASH_SALE')).toBeNull();
    expect(journalCriticalType('CREDIT_SALE')).toBeNull();
  });

  it('24 eşzamanlı kritik yüklemede toplam alan + ek alan aşılmaz; sığmayanların her biri için tek eksik belge açılır', async () => {
    const { t, a, expense, used } = await setup('k102d');
    const N = 24;
    const js: string[] = [];
    for (let i = 0; i < N; i++) js.push(await expense());
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '1' });
    const res = await Promise.all(js.map((j, i) => a.post('/api/belgeler').field('journalId', j).field('kind', 'INVOICE').attach('file', PDF(`c${i}`, 100), `f${i}.pdf`)));
    const okN = res.filter((r) => r.status === 201).length;
    const rej = res.filter((r) => r.status === 422);
    expect(okN + rej.length).toBe(N);
    expect(rej.every((r) => r.body.code === 'QUOTA_EXCEEDED' && r.body.details.gap)).toBe(true);
    const total = await used();
    expect(total).toBeLessThanOrEqual(MB + Math.floor(MB * 0.1));
    expect(total).toBeGreaterThan(MB); // ek alan gerçekten kullanıldı
    expect(await t.db.documentGap.count({ where: { tenantId: t.tenantId, resolvedAt: null } })).toBe(rej.length);
    expect(await t.db.documentContent.count({ where: { tenantId: t.tenantId } })).toBe(okN);
  });

  it('aynı kayda 20 eşzamanlı kritik yükleme ek alan doluyken tek eksik belge satırı açar', async () => {
    const { t, a, expense } = await setup('k102e');
    const j = await expense();
    await setTenantPlan(t.db, t.slug, { maxDocumentMb: '0' });
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => a.post('/api/belgeler').field('journalId', j).field('kind', 'INVOICE').attach('file', PDF(`s${i}`, 10), `s${i}.pdf`)));
    expect(res.every((r) => r.status === 422)).toBe(true);
    expect(await t.db.documentGap.count({ where: { journalId: j } })).toBe(1);
    expect(await t.db.document.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });
});

describe('Paket 10.2 — ayrı lisans sayaçları (yalnız bilgi)', () => {
  it('kişi bir kez sayılır, firmasız kasa ve kapalı şube sayılmaz; genel kullanıcı kotası aynı kalır', async () => {
    const t = await freshTenant('k102f');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const br = t.branches[0];
    const emp = await t.db.employee.findFirstOrThrow({ where: { tenantId: t.tenantId, active: true } });
    const before = ok(await y.get('/api/kurulum/lisans'), 200);
    const c0 = Object.fromEntries(before.counters.map((c: { key: string; value: number }) => [c.key, c.value]));
    // Personel kaydına bağlı şube hesabı (şube yöneticisi + kasa): ikinci kez sayılmaz
    const u = ok(await y.post('/api/kullanicilar').send({ email: `sy-${t.slug}@sube.test`, name: 'Şube yöneticisi (sentetik)', role: 'BRANCH_STAFF', password: 'Sayac-Deneme-2026!', permissions: ['branch_cash', 'branch_manager'], scopes: [{ branchId: br.id }] }));
    await t.db.employee.update({ where: { id: emp.id }, data: { userId: u.id } });
    // Firmasız kasa birimi ve kapalı şube
    await t.db.business.create({ data: { tenantId: t.tenantId, groupId: (await t.db.business.findFirstOrThrow({ where: { tenantId: t.tenantId } })).groupId, name: `Lunapark kasası ${key().slice(0, 4)} (sentetik)`, shortName: 'LP', standalone: true } });
    await t.db.branch.update({ where: { id: t.branches[1].id }, data: { active: false } });
    const after = ok(await y.get('/api/kurulum/lisans'), 200);
    const c1 = Object.fromEntries(after.counters.map((c: { key: string; value: number }) => [c.key, c.value]));
    expect(c1.activeStaff).toBe(c0.activeStaff);
    expect(c1.companies).toBe(c0.companies);
    expect(c1.activeBranches).toBe(c0.activeBranches - 1);
    expect(c1.centerUsers).toBe(c0.centerUsers);
    expect(c1.owners).toBe(c0.owners);
    // Genel kullanıcı kotası (geriye uyumlu) şube hesabını da sayar
    const au = (x: { items: { kind: string; used: number }[] }) => x.items.find((i) => i.kind === 'activeUser')!.used;
    expect(au(after)).toBe(au(before) + 1);
    // Kapalı şubenin geçmişi korunur
    expect(await t.db.branch.count({ where: { id: t.branches[1].id } })).toBe(1);
    // Patron ve finans çalışanı lisans ekranını göremez
    const p = await login(app, `patron@${t.slug}.test`).catch(() => null);
    if (p) expect((await p.get('/api/kurulum/lisans')).status).toBe(403);
    const f = await login(app, `finans1@${t.slug}.test`);
    expect((await f.get('/api/kurulum/lisans')).status).toBe(403);
  });

  it('sayaçlar hiçbir kısıtlama uygulamaz: sınırsız müşteride yeni kayıtlar açılır', async () => {
    const t = await freshTenant('k102g');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const lic = ok(await y.get('/api/kurulum/lisans'), 200);
    expect(lic.items.every((i: { limit: number | null }) => i.limit == null)).toBe(true);
    expect(lic.documentSpace).toMatchObject({ limitBytes: null, inExtra: false, extraFull: false, openGaps: 0 });
    ok(await y.post('/api/subeler').send({ name: 'Sayaç Şube', code: 'SY-01', businessId: t.businesses.A, validFrom: '2026-12-01' }));
  });
});
