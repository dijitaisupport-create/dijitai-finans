import { Browser, expect, Page, test } from '@playwright/test';

/**
 * Paket 09.23 uçtan uca (sentetik pilot verisi): merkezden kart üretme ve yazdırma önizlemesi, şube cihazı eşleştirme,
 * yetkili cihazda kart + etkinleştirme kodu + yeni PIN ile ilk giriş, PIN ile ikinci giriş, hatalı PIN, yetkisiz cihazda
 * kartın çalışmaması, giriş istatistikleri ve geçiş anahtarı (tarayıcının sanal doğrulayıcısıyla). Yeniden çalıştırılabilir.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'OP-02';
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
type Meta = { branches: { id: string; code: string; businessId: string | null }[] };

async function newDevice(browser: Browser, page: Page) {
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: page.viewportSize() ?? undefined, locale: 'tr-TR', timezoneId: 'Europe/Istanbul', isMobile: test.info().project.use.isMobile, hasTouch: test.info().project.use.hasTouch });
  return ctx.newPage();
}

test('09.23 kart üret, yazdır, cihazı eşleştir, kartla ilk giriş ve PIN ile tekrar giriş', async ({ page, browser }) => {
  await page.addInitScript(() => { window.print = () => undefined; });
  await login(page, `yonetici@${SLUG}.test`);
  const meta: Meta = await (await page.request.get('/api/meta')).json();
  const br = meta.branches.find((b) => b.code === CODE)!;
  const tag = `${test.info().project.name === 'mobil' ? 'Mobil' : 'Masaüstü'} ${Date.now() % 100000}`;
  const name = `Kartlı Deneme ${tag}`;
  const emp = (await post(page, '/api/personel', { businessId: br.businessId, branchId: br.id, fullName: name, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' })).id as string;

  // Merkez: Giriş kartları › personeli seç, hesap aç, kart üret
  await page.goto(`/personel/giris-kartlari?p=${emp}`);
  await expect(page.getByRole('heading', { name: 'Giriş kartları' })).toBeVisible();
  await page.getByLabel('Personel ara').fill(tag);
  await expect(page.getByRole('checkbox', { name: `${name} seç` })).toBeChecked();
  await page.getByText('Hesabı olmayanlara yalnız kartla giriş').click();
  await noHorizontalOverflow(page);
  await shots('kart-listesi', page);
  const issued = page.waitForResponse((r) => r.url().endsWith('/api/giris-kartlari/uret'));
  await page.getByRole('button', { name: 'Seçilenler için kart üret' }).click();
  const res = await (await issued).json();
  const card = res.issued[0] as { path: string; activationCode: string; cardNo: string };
  const token = card.path.split('#k=')[1];
  await expect(page.getByRole('dialog', { name: 'Kartlar üretildi' })).toBeVisible();
  await expect(page.getByText('yalnız şimdi')).toBeVisible();
  // Yazdırma önizlemesi: Dijitai kartı (ad, kart no, QR) ve ayrı etkinleştirme kâğıdı
  await page.getByRole('button', { name: 'Kartları yazdır' }).click();
  const idcard = page.getByRole('article', { name: `${name} giriş kartı` });
  await expect(idcard).toBeVisible();
  await expect(idcard.getByText(card.cardNo)).toBeVisible();
  await expect(idcard.getByRole('img', { name: `${name} giriş QR kodu` })).toBeVisible();
  const box = await idcard.boundingBox();
  expect(Math.round(box!.width / box!.height * 100) / 100).toBeCloseTo(85.6 / 54, 1);
  await shots('kart-yazdir', page);
  await page.getByRole('button', { name: 'Önizlemeyi kapat' }).click();
  await page.getByRole('button', { name: 'Etkinleştirme kâğıtlarını yazdır' }).click();
  await expect(page.getByRole('article', { name: `${name} etkinleştirme kodu` })).toBeVisible();
  await shots('kart-etkinlestirme-kagidi', page);
  await page.getByRole('button', { name: 'Önizlemeyi kapat' }).click();
  await page.getByRole('dialog', { name: 'Kartlar üretildi' }).getByRole('button', { name: 'Kapat' }).last().click();

  // Yetkisiz cihaz: kart çalışmaz, belirteç adres çubuğundan silinir
  const stranger = await newDevice(browser, page);
  await stranger.goto(`/sube/kart#k=${token}`);
  await expect(stranger.getByRole('heading', { name: 'Bu cihaz şube cihazı değil' })).toBeVisible();
  expect(stranger.url()).not.toContain(token);
  await expect(stranger.getByText(name)).toHaveCount(0);
  await stranger.context().close();

  // Şube cihazı eşleştirme
  await page.goto('/personel/giris-kartlari?g=cihazlar');
  const brCard = page.locator('section', { has: page.getByRole('heading', { name: (await (await page.request.get('/api/giris-kartlari')).json()).branches.find((b: { id: string }) => b.id === br.id).name, exact: true }) }).first();
  await brCard.getByRole('button', { name: 'Cihaz ekle' }).click();
  await page.getByLabel(/Cihazın adı/).fill(`Kasa tableti ${tag}`);
  const created = page.waitForResponse((r) => r.url().endsWith('/api/sube-cihazlari') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Eşleştirme bağlantısı üret' }).click();
  const pair = await (await created).json();
  await expect(page.getByRole('img', { name: 'Cihaz eşleştirme QR kodu' })).toBeVisible();
  await shots('cihaz-eslestir', page);
  const dev = await newDevice(browser, page);
  await dev.goto(pair.path);
  await dev.getByRole('button', { name: 'Cihazı yetkilendir' }).click();
  await expect(dev.getByRole('heading', { name: 'Cihaz yetkilendirildi' })).toBeVisible();
  await noHorizontalOverflow(dev);

  // Yetkili cihazda giriş ekranı kart modunda açılır
  await dev.goto('/sube/giris');
  await expect(dev.getByRole('button', { name: 'Kartımı okut' })).toBeVisible();
  await shots('kart-giris-cihaz', dev);

  // Kart okutuldu (QR adresi açıldı): ilk giriş etkinleştirme kodu + yeni PIN
  await dev.goto(`/sube/kart#k=${token}`);
  await expect(dev.getByRole('heading', { name: /^Merhaba, Kartlı \S\.$/ })).toBeVisible();
  expect(dev.url()).not.toContain(token);
  await dev.getByLabel('Etkinleştirme kodu (6 hane)', { exact: true }).fill(card.activationCode);
  await dev.getByLabel('Yeni PIN (4–6 hane)', { exact: true }).fill('1234');
  await dev.getByLabel('Yeni PIN tekrar', { exact: true }).fill('1234');
  await dev.getByRole('button', { name: 'PIN’i kaydet ve giriş yap' }).click();
  await expect(dev.getByText('Ardışık rakamlar PIN olamaz')).toBeVisible();
  await shots('kart-etkinlestir-hata', dev);
  await dev.getByLabel('Yeni PIN (4–6 hane)', { exact: true }).fill('4826');
  // Tuş takımıyla da girilebilir (telefon)
  if (test.info().project.name === 'mobil') {
    const keys = dev.getByRole('group', { name: 'Yeni PIN tekrar tuşları' });
    for (const k of '4826') await keys.getByRole('button', { name: k, exact: true }).click();
  } else await dev.getByLabel('Yeni PIN tekrar', { exact: true }).fill('4826');
  await dev.getByRole('button', { name: 'PIN’i kaydet ve giriş yap' }).click();
  await dev.waitForURL('**/sube');
  await expect(dev.getByText('ortak cihaz')).toBeVisible();
  await noHorizontalOverflow(dev);
  await shots('kart-giris-sube', dev);
  await dev.getByRole('button', { name: 'Çıkış yap' }).first().click();
  await dev.waitForURL('**/sube/giris');

  // İkinci giriş: hatalı PIN uyarısı, sonra doğru PIN
  await dev.goto(`/sube/kart#k=${token}`);
  await dev.getByLabel('PIN', { exact: true }).fill('9073');
  await dev.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(dev.getByText('Kalan deneme: 4')).toBeVisible();
  await shots('kart-pin-hatali', dev);
  await dev.getByLabel('PIN', { exact: true }).fill('4826');
  await dev.getByRole('button', { name: 'Giriş yap' }).click();
  await dev.waitForURL('**/sube');
  await dev.context().close();

  // İstatistikler ve personel kartındaki bölüm
  await page.goto('/personel/giris-kartlari?g=istatistik');
  await expect(page.getByText('Parolasız giriş payı')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Kart + PIN' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: name }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('giris-istatistik', page);
  // Kart kayıp bildirilir; bildirimden sonra kart kullanılamaz
  await page.goto(`/personel/giris-kartlari`);
  await page.getByLabel('Personel ara').fill(tag);
  await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: 'Kayıp bildir' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Kayıp bildir' }).click();
  await expect(page.getByText('Kart kayıp bildirildi')).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(name) }).getByText('Kayıp')).toBeVisible();
});

test('09.23 geçiş anahtarı: ekle ve parolasız giriş yap (sanal doğrulayıcı)', async ({ browser, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'Sanal doğrulayıcı yalnız Chromium');
  // WebAuthn alan adı ister: 127.0.0.1 yerine localhost
  const ctx = await browser.newContext({ baseURL: 'http://localhost:3000', viewport: info.project.use.viewport ?? undefined, locale: 'tr-TR', timezoneId: 'Europe/Istanbul', isMobile: info.project.use.isMobile, hasTouch: info.project.use.hasTouch });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await login(page, `finans2@${SLUG}.test`);
  await page.goto('/hesabim');
  await expect(page.getByRole('heading', { name: 'Geçiş anahtarları' })).toBeVisible();
  await page.getByLabel(/Anahtarın adı/).fill(`E2E ${info.project.name}`);
  await page.getByRole('button', { name: 'Bu cihaza geçiş anahtarı ekle' }).click();
  await expect(page.getByText('Geçiş anahtarı eklendi')).toBeVisible();
  await shots('gecis-anahtari', page);
  await page.request.post('/api/auth/cikis');
  await page.goto('/giris');
  await page.getByRole('button', { name: 'Geçiş anahtarını kullan' }).click();
  await page.waitForURL('**/panel');
  const me = await (await page.request.get('/api/auth/ben')).json();
  expect(me.user.via).toBe('PASSKEY');
  // Temizlik: bu testin anahtarını kaldır (yeniden çalıştırmada birikmesin)
  for (const k of await (await page.request.get('/api/auth/gecis-anahtarlari')).json()) if (k.label === `E2E ${info.project.name}`) await page.request.post(`/api/auth/gecis-anahtarlari/${k.id}/kaldir`);
  await ctx.close();
});
