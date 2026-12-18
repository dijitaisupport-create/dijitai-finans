import { expect, Page, test } from '@playwright/test';

/**
 * Paket 09.16–09.21 uçtan uca (sentetik pilot verisi): cari işlemlerinde ödeme ve vade durumu, ortak para çıkışı raporu ve
 * panel kartı (yalnız izinli kullanıcı), şube personel ihtiyacı ve vardiyada eksik gösterimi, personel kartından hesap ve
 * tek kullanımlık davetle ilk giriş, Kim Nerede'de telefonda şube özetleri ve isimle arama. Yeniden çalıştırılabilir.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'OP-02';
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const key = () => `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });

async function login(page: Page, email: string, password = PW) {
  const r = await page.request.post('/api/auth/giris', { data: { email, password } });
  expect(r.status(), await r.text()).toBe(200);
}
async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}
async function post(page: Page, url: string, data: unknown, status = [200, 201]) {
  const r = await page.request.post(url, { data });
  expect(status, `${url}: ${await r.text()}`).toContain(r.status());
  return r.json();
}
type Meta = { businesses: { id: string; name: string }[]; accounts: { id: string; businessId: string; kind: string; informal?: boolean }[]; branches: { id: string; code: string; businessId: string | null }[] };

test('09.16 cari kartı: peşin alış, kısmi ve gecikmiş kısmi ödeme ayrı durumlarla görünür', async ({ page }) => {
  await login(page, `yonetici@${SLUG}.test`);
  const meta: Meta = await (await page.request.get('/api/meta')).json();
  const A = meta.businesses[0].id;
  const bank = meta.accounts.find((a) => a.businessId === A && a.kind === 'BANK' && !a.informal)!.id;
  const cats = (await (await page.request.get('/api/gider-kalemleri')).json()).items as { name: string; kind: string; active: boolean }[];
  const cat = cats.find((c) => c.active && c.kind === 'OPEX')!.name;
  const sup = (await post(page, '/api/cariler', { name: `E2E Tedarik ${test.info().project.name} ${Date.now() % 100000}`, kind: 'SUPPLIER' })).id;
  const t = today();
  await post(page, '/api/hareketler', { businessId: A, type: 'EXPENSE_PAID', date: addDays(t, -3), amount: '1250', category: cat, accountId: bank, counterpartyId: sup, documentNo: 'E2E-P1', idempotencyKey: key() });
  await post(page, '/api/hareketler', { businessId: A, type: 'EXPENSE_ACCRUED', date: addDays(t, -20), dueDate: addDays(t, -5), amount: '10000', category: cat, counterpartyId: sup, documentNo: 'E2E-F2', idempotencyKey: key() });
  await post(page, '/api/hareketler', { businessId: A, type: 'PAYABLE_PAYMENT', date: addDays(t, -1), amount: '4000', accountId: bank, counterpartyId: sup, idempotencyKey: key() });

  await page.goto(`/cariler/${sup}`);
  await page.getByRole('button', { name: 'İşlemler ve ödeme durumu' }).click();
  const tx = page.locator('section', { has: page.getByRole('heading', { name: 'Alışlar ve ödeme durumu' }) });
  await expect(tx).toBeVisible();
  await expect(tx.getByText('Kısmi ödendi').first()).toBeVisible();
  await expect(tx.getByText('Vadesi geçti').first()).toBeVisible();
  await expect(tx.getByRole('cell', { name: 'Ödendi', exact: true }).first()).toBeVisible();
  await expect(tx.getByText('6.000,00').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('cari-islemler', page);
  await page.getByRole('button', { name: 'Aylık ve yıllık' }).click();
  await expect(page.getByRole('heading', { name: 'Yıllık özet' })).toBeVisible();

  // Gelir ve gider listesinde karşı taraf sütunu
  await page.goto('/hareketler');
  await expect(page.getByRole('columnheader', { name: 'Karşı taraf' })).toBeVisible();
});

test('09.17 ortaklar: para çıkışı raporu ve panel kartı yalnız izinli kullanıcıya', async ({ page, browser }) => {
  await login(page, `yonetici@${SLUG}.test`);
  const meta: Meta = await (await page.request.get('/api/meta')).json();
  const A = meta.businesses[0].id;
  const bank = meta.accounts.find((a) => a.businessId === A && a.kind === 'BANK' && !a.informal)!.id;
  const name = `E2E Ortak Rapor ${test.info().project.name} ${Date.now() % 100000}`;
  const p = (await post(page, '/api/ortaklar', { businessId: A, name })).id;
  await post(page, `/api/ortaklar/${p}/hareket`, { type: 'PARTNER_WITHDRAWAL', date: today(), amount: '7500', accountId: bank, idempotencyKey: key() });
  await post(page, `/api/ortaklar/${p}/hareket`, { type: 'PAID_FOR_PARTNER', date: today(), amount: '2000', accountId: bank, idempotencyKey: key() });

  await page.goto('/ortaklar');
  await page.getByRole('button', { name: 'Para çıkışı raporu' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toBeVisible();
  await expect(row.getByText('7.500,00').first()).toBeVisible();
  await expect(row.getByText('2.000,00').first()).toBeVisible();
  await expect(row.getByText('9.500,00').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('ortak-rapor', page);

  // Kart: işlem türüne göre toplamlar ve nakit etkisi
  await page.getByRole('button', { name: 'Ortak kartları' }).click();
  await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Hareketler' }).click();
  const dlg = page.getByRole('dialog', { name });
  await expect(dlg.getByRole('table', { name: 'İşlem türüne göre toplamlar' })).toBeVisible();
  await dlg.getByLabel('Hareket türü').selectOption({ label: 'Ortağın şirket adına ödemesi' });
  await expect(dlg.getByLabel('Kasa veya banka hesabı')).toHaveCount(0);
  await expect(dlg.getByLabel('Ortak neyi ödedi?')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/panel');
  await expect(page.getByRole('heading', { name: 'Ortak para hareketleri' })).toBeVisible();

  // Ortak izni olmayan finans çalışanı panelde kartı görmez, uç 403 döner
  const ctx = await browser.newContext();
  const p2 = await ctx.newPage();
  await login(p2, `finans2@${SLUG}.test`);
  expect((await p2.request.get(`/api/ortaklar/ozet?from=${today()}&to=${today()}`)).status()).toBe(403);
  expect((await p2.request.get(`/api/ortaklar/rapor?from=${today()}&to=${today()}`)).status()).toBe(403);
  await p2.goto('/panel');
  await expect(p2.getByRole('heading', { name: 'Grup Finans Paneli' })).toBeVisible();
  await expect(p2.getByRole('heading', { name: 'Ortak para hareketleri' })).toHaveCount(0);
  await ctx.close();
});

test('09.18–09.20 personel ihtiyacı, karttan hesap ve davet, Kim Nerede şube özetleri', async ({ page, browser }) => {
  const proj = test.info().project.name;
  await login(page, `yonetici@${SLUG}.test`);
  const meta: Meta = await (await page.request.get('/api/meta')).json();
  const br = meta.branches.find((b) => b.code === CODE)!;
  const mgrEmail = `e2e-ihtiyac-mudur@${SLUG}.test`;
  const r0 = await page.request.post('/api/kullanicilar', { data: { email: mgrEmail, name: 'İhtiyaç Müdür', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_manager'], scopes: [{ branchId: br.id }] } });
  expect([201, 409]).toContain(r0.status());

  // 09.19: personel kartından hesap + davet (aynı işlemde), mükerrer engeli
  const emp = (await post(page, '/api/personel', { businessId: br.businessId, branchId: br.id, fullName: `E2E Davet ${proj} ${Date.now() % 100000}`, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' })).id;
  const email = `e2e-davet-${proj}-${Date.now() % 1000000}@${SLUG}.test`;
  const acc = await post(page, `/api/personel/${emp}/kullanici`, { email, role: 'BRANCH_STAFF', mode: 'INVITE' }, [201]);
  expect(acc.invite.path).toMatch(/^\/davet\//);
  const dup = await page.request.post(`/api/personel/${emp}/kullanici`, { data: { email: `x-${email}`, role: 'BRANCH_STAFF', mode: 'INVITE' } });
  expect(dup.status()).toBe(409);
  // Karttaki bölüm: hesabı olmayan kartta "Sisteme giriş yetkisi ver" seçeneği
  await page.goto('/personel');
  await expect(page.getByRole('heading', { name: 'Personel', exact: true })).toBeVisible();

  // Davet sayfası (oturumsuz): parolayı belirle, sonra giriş yap
  const anon = await browser.newContext();
  const ap = await anon.newPage();
  await ap.goto(acc.invite.path);
  await expect(ap.getByRole('heading', { name: 'Hesabınızı etkinleştirin' })).toBeVisible();
  const newPw = 'Davet-Parola-2026!';
  await ap.getByLabel('Yeni parola', { exact: true }).fill(newPw);
  await ap.getByLabel('Yeni parola (tekrar)').fill(newPw);
  await noHorizontalOverflow(ap);
  await shots('davet', ap);
  await ap.getByRole('button', { name: 'Parolayı kaydet' }).click();
  await expect(ap.getByText('Parolanız kaydedildi')).toBeVisible();
  await ap.goto(acc.invite.path);
  await expect(ap.getByText('Bu davet bağlantısı geçersiz')).toBeVisible();
  await login(ap, email, newPw);
  await anon.close();

  // 09.18: şube yöneticisi görev × saat ihtiyacı tanımlar; vardiyada eksik görünür
  await page.request.post('/api/auth/cikis');
  await login(page, mgrEmail);
  const roles = (await (await page.request.get('/api/sube/program/ihtiyac')).json()) as { items: { id: string }[]; jobRoles: { id: string; name: string }[] };
  for (const n of roles.items) await page.request.delete(`/api/sube/program/ihtiyac/${n.id}`);
  await page.goto('/sube');
  await page.getByRole('button', { name: 'Vardiya değiştir' }).click();
  await expect(page.getByRole('heading', { name: /Haftalık vardiya ·/ })).toBeVisible();
  await expect(page.getByText(/asgari personel tanımlanmadı; eksik personel uyarısı üretilmez/).locator('visible=true').first()).toBeVisible();
  await page.getByRole('button', { name: 'Personel ihtiyacı' }).click();
  const nd = page.getByRole('dialog', { name: 'Personel ihtiyacı' });
  await nd.getByLabel('Ne zaman').selectOption('WEEKDAY');
  await nd.getByLabel('Görev').selectOption({ index: 1 });
  await nd.getByLabel(/^Başlangıç/).fill('09:00');
  await nd.getByLabel(/^Bitiş/).fill('17:00');
  await nd.getByLabel(/^Kişi sayısı/).fill('99');
  await nd.getByRole('button', { name: 'İhtiyacı kaydet' }).click();
  await expect(nd.getByRole('cell', { name: '09:00–17:00' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Hafta içi bir gün seç (Pazartesi), 99 kişilik ihtiyaç karşılanamaz → eksik gösterilir
  // Dar ekranda gün seçici bugünü açar; hafta sonu çalışınca hafta içi ihtiyaç görünmez, bu yüzden Pazartesi seçilir
  const monday = page.getByText(/^Pzt \d+$/).locator('visible=true');
  if (await monday.count()) await monday.first().click();
  await expect(page.getByText(/kişi eksik/).locator('visible=true').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('vardiya-ihtiyac', page);
  for (const n of ((await (await page.request.get('/api/sube/program/ihtiyac')).json()) as { items: { id: string }[] }).items) await page.request.delete(`/api/sube/program/ihtiyac/${n.id}`);
  await page.request.post('/api/auth/cikis');

  // 09.20: Kim Nerede — telefonda şube özetleri, dokununca personel; isimle arama her iki görünümde
  await login(page, `yonetici@${SLUG}.test`);
  await page.goto('/personel/kim-nerede');
  await expect(page.getByRole('heading', { name: 'Kim Nerede' })).toBeVisible();
  if (proj === 'mobil') {
    const cards = page.getByRole('region', { name: 'Şube özetleri' });
    await expect(cards).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Şubelere göre' })).toBeHidden();
    const first = cards.getByRole('button').first();
    await expect(first).toContainText('aktif');
    await first.click();
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await shots('kim-nerede-sube-ozet', page);
  } else {
    await expect(page.getByRole('heading', { name: 'Şubelere göre' })).toBeVisible();
  }
  await page.getByLabel('Personel ara').fill('E2E Davet');
  await expect(page.getByRole('heading', { name: /^Arama: \d+ personel/ })).toBeVisible();
  await noHorizontalOverflow(page);
});
