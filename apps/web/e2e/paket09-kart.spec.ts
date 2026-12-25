import { Browser, BrowserContext, expect, Page, test } from '@playwright/test';

/**
 * Paket 09.23 uçtan uca pilot (sentetik veri): 1 şube, 1 ortak cihaz, 2 personel, 1 şube yöneticisi.
 * Merkez: hızlı girişi şubede açar, kart üretir, A4 kart önizlemesi, cihaz eşleştirir, Giriş hareketlerini okur.
 * Ortak cihaz: tarayıcı kendi anahtarını üretir; kart okut → etkinleştirme / PIN, hatalı PIN, ekran kilidi ve PIN ile
 * devam, "Çıkış / Personel değiştir", geri tuşuyla önceki kişiye dönülememesi, yöneticinin ek doğrulaması.
 * Kamera sanaldır: tuval akışı + BarcodeDetector yerine okunan değeri döndüren bir sahte (yalnız bu testte).
 * Gerçek kamera, gerçek yazıcı ve gerçek telefon bu testin kapsamı dışındadır (rapor ayrı listeler).
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const STAFF_PW = 'Sube-Pilot-Parola-2026!';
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
async function call(page: Page, method: 'post' | 'put', url: string, data: unknown) {
  const r = await page.request[method](url, { data });
  expect([200, 201], `${url}: ${await r.text()}`).toContain(r.status());
  return r.json();
}
type Meta = { branches: { id: string; code: string; businessId: string | null }[] };

/** Ortak şube cihazı: ayrı tarayıcı bağlamı, sanal kamera ve sanal QR okuyucu */
async function sharedDevice(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const info = test.info();
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: info.project.use.viewport ?? undefined, locale: 'tr-TR', timezoneId: 'Europe/Istanbul', isMobile: info.project.use.isMobile, hasTouch: info.project.use.hasTouch });
  await ctx.addInitScript(() => {
    const w = window as unknown as { __djQr?: string; __djTracks: MediaStreamTrack[]; BarcodeDetector: unknown };
    w.__djTracks = [];
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const g = c.getContext('2d')!;
    setInterval(() => { g.fillStyle = `hsl(${Date.now() % 360} 40% 50%)`; g.fillRect(0, 0, 320, 240); }, 100);
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { const s = c.captureStream(10); w.__djTracks.push(...s.getTracks()); return s; };
    w.BarcodeDetector = class { async detect() { return w.__djQr ? [{ rawValue: w.__djQr }] : []; } };
  });
  return { ctx, page: await ctx.newPage() };
}
async function scanCard(page: Page, payload: string) {
  await page.evaluate((p) => { (window as unknown as { __djQr?: string }).__djQr = p; }, payload);
  await page.getByTestId('kart-okut').click();
}
const typePin = (page: Page, label: string | RegExp, pin: string) => page.getByLabel(label, { exact: typeof label === 'string' }).fill(pin);

test('09.23 pilot: kart üret, cihaz eşleştir, kartla giriş, kilit, personel değiştir, yönetici doğrulaması, hareketler', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => { window.print = () => undefined; });
  await login(page, `yonetici@${SLUG}.test`);
  const meta: Meta = await (await page.request.get('/api/meta')).json();
  const br = meta.branches.find((b) => b.code === CODE)!;
  const run = `${test.info().project.name === 'mobil' ? 'M' : 'D'}${Date.now() % 1000000}`;

  // Pilot kişiler: 2 personel + 1 şube yöneticisi (hesaplar ayrıca açılır; kart hesap açmaz)
  const people = [
    { name: `Ayla Pilot ${run}`, manager: false },
    { name: `Baran Pilot ${run}`, manager: false },
    { name: `Müdür Pilot ${run}`, manager: true },
  ];
  const ids: string[] = [];
  for (const p of people) {
    const emp = (await call(page, 'post', '/api/personel', { businessId: br.businessId, branchId: br.id, fullName: p.name, title: 'Personel', monthlySalary: '30000.00', startDate: '2026-01-01' })).id as string;
    await call(page, 'post', `/api/personel/${emp}/kullanici`, { email: `${p.name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, 'x')}-${run.toLowerCase()}@pilot.test`, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: STAFF_PW, branchManager: p.manager, permissions: [] });
    ids.push(emp);
  }

  // Merkez › Hızlı giriş › Şube ayarları: pilot şubede ekrandan aç (varsayılan kapalı)
  await call(page, 'put', `/api/sube-ayarlari/${br.id}/hizli-giris`, { quickLoginEnabled: false, cardShiftOnly: false, terminalLockMinutes: 2, terminalCloseMinutes: 15 });
  const order = ((await (await page.request.get('/api/giris-kartlari')).json()).branches as { id: string }[]).findIndex((b) => b.id === br.id);
  await page.goto('/personel/giris-kartlari?g=ayarlar');
  await expect(page.getByRole('heading', { name: 'Hızlı giriş', exact: true })).toBeVisible();
  await expect(page.getByText('varsayılan olarak kapalıdır')).toBeAttached();
  await page.getByRole('checkbox', { name: 'Bu şubede hızlı giriş açık' }).nth(order).check();
  await page.getByRole('button', { name: 'Ayarları kaydet' }).nth(order).click();
  await expect(page.getByText('Kaydedildi.')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('hizli-giris-ayarlar', page);
  expect((await (await page.request.get('/api/giris-kartlari')).json()).branches[order].quickLoginEnabled).toBe(true);

  // Kartlar: üç kişiyi seç, üret; QR yalnız şimdi; A4 kart önizlemesi (kısa ad, son 4, PIN ve şube yok)
  await page.goto('/personel/giris-kartlari');
  await page.getByLabel('Personel ara').fill(run);
  for (const p of people) await page.getByRole('checkbox', { name: `${p.name} seç` }).check();
  await noHorizontalOverflow(page);
  await shots('hizli-giris-kartlar', page);
  const issued = page.waitForResponse((r) => r.url().endsWith('/api/giris-kartlari/uret'));
  await page.getByRole('button', { name: 'Seçilenler için kart üret' }).click();
  const res = await (await issued).json();
  expect(res.issued).toHaveLength(3);
  const card = (i: number) => res.issued.find((x: { employeeId: string }) => x.employeeId === ids[i]) as { qr: string; activationCode: string; displayName: string; cardNo: string };
  expect(card(0).qr).toMatch(/^DJF1\./);
  await expect(page.getByText('yalnız şimdi')).toBeVisible();
  await page.getByRole('button', { name: 'Kartları yazdır' }).click();
  const idcard = page.getByRole('article', { name: `${card(0).displayName} giriş kartı` });
  await expect(idcard).toBeVisible();
  await expect(idcard.getByRole('img', { name: /giriş QR kodu/ })).toBeVisible();
  await expect(idcard).toContainText(card(0).cardNo.slice(-4));
  await expect(idcard).not.toContainText(people[0].name);
  await expect(idcard).not.toContainText(/PIN:|\d{6}/);
  expect(await page.locator('.dj-cutcell').count()).toBe(3);
  await shots('hizli-giris-kart-baski', page);
  await page.getByRole('button', { name: 'Önizlemeyi kapat' }).click();
  await page.getByRole('button', { name: 'Etkinleştirme kâğıtlarını yazdır' }).click();
  await expect(page.getByRole('article', { name: `${card(0).displayName} etkinleştirme kodu` })).toContainText(card(0).activationCode.slice(3));
  await page.getByRole('button', { name: 'Önizlemeyi kapat' }).click();
  await page.keyboard.press('Escape');

  // Cihaz eşleştirme: cihaz kendi anahtarını üretir
  const pair = await call(page, 'post', '/api/sube-cihazlari', { branchId: br.id, label: `Pilot tablet ${run}` });
  const { ctx, page: dev } = await sharedDevice(browser);
  await dev.goto(pair.path);
  await dev.getByRole('button', { name: 'Cihazı yetkilendir' }).click();
  await expect(dev.getByRole('heading', { name: 'Cihaz yetkilendirildi' })).toBeVisible();
  await dev.getByRole('link', { name: 'Kartla giriş ekranını aç' }).click();

  // Personel 1: ilk kullanım (etkinleştirme kodu + kolay PIN reddi + yeni PIN)
  await scanCard(dev, card(0).qr);
  await expect(dev.getByRole('heading', { name: 'Kartınızı etkinleştirin' })).toBeVisible();
  await expect(dev.locator('body')).not.toContainText(people[0].name);
  expect(await dev.evaluate(() => (window as unknown as { __djTracks: MediaStreamTrack[] }).__djTracks.every((t) => t.readyState === 'ended')), 'okutma sonrası kamera kapanmalı').toBe(true);
  await noHorizontalOverflow(dev);
  await shots('hizli-giris-etkinlestir', dev);
  await typePin(dev, 'Etkinleştirme kodu (6 hane)', card(0).activationCode);
  await typePin(dev, 'Yeni PIN (6 hane)', '123456');
  await typePin(dev, 'Yeni PIN tekrar', '123456');
  await dev.getByRole('button', { name: 'PIN’i kaydet ve giriş yap' }).click();
  await expect(dev.getByText('Daha güçlü bir PIN seçin')).toBeVisible();
  await typePin(dev, 'Yeni PIN (6 hane)', '482915');
  await typePin(dev, 'Yeni PIN tekrar', '482915');
  await dev.getByRole('button', { name: 'PIN’i kaydet ve giriş yap' }).click();
  await dev.waitForURL('**/sube');
  await expect(dev.getByTestId('cikis')).toHaveText('Çıkış / Personel değiştir');
  await expect(dev.getByText(people[0].name)).toBeVisible();

  // Ekran kilidi: sunucu kilitler; PIN ile devam
  await dev.request.post('/api/auth/kilitle');
  await dev.reload();
  await expect(dev.getByRole('heading', { name: 'Ekran kilitlendi' })).toBeVisible();
  await expect(dev.getByTestId('personel-degistir')).toBeVisible();
  await shots('hizli-giris-kilit', dev);
  await typePin(dev, 'PIN (6 hane)', '482915');
  await dev.getByRole('button', { name: 'Devam et' }).click();
  await expect(dev.getByRole('heading', { name: 'Ekran kilitlendi' })).toBeHidden();

  // Çıkış / Personel değiştir → giriş ekranı; geri tuşu önceki kişiyi göstermez
  await dev.getByTestId('cikis').click();
  await expect(dev).toHaveURL(/\/sube\/giris$/, { timeout: 15000 });
  await dev.goBack().catch(() => undefined);
  await dev.waitForLoadState('networkidle');
  await expect(dev.getByText(people[0].name)).toHaveCount(0);
  await dev.goto('/sube/giris');

  // Personel 2: etkinleştir, çıkış; sonra hatalı PIN ve doğru PIN
  await scanCard(dev, card(1).qr);
  await typePin(dev, 'Etkinleştirme kodu (6 hane)', card(1).activationCode);
  await typePin(dev, 'Yeni PIN (6 hane)', '730158');
  await typePin(dev, 'Yeni PIN tekrar', '730158');
  await dev.getByRole('button', { name: 'PIN’i kaydet ve giriş yap' }).click();
  await dev.waitForURL('**/sube');
  await dev.getByTestId('cikis').click();
  await dev.waitForURL('**/sube/giris');
  await scanCard(dev, card(1).qr);
  await expect(dev.getByRole('heading', { name: 'PIN’inizi girin' })).toBeVisible();
  await typePin(dev, 'PIN (6 hane)', '111222');
  await dev.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(dev.getByText(/Kalan deneme: 4/)).toBeVisible();
  await shots('hizli-giris-pin-hatali', dev);
  await typePin(dev, 'PIN (6 hane)', '730158');
  await dev.getByRole('button', { name: 'Giriş yap' }).click();
  await dev.waitForURL('**/sube');
  await expect(dev.getByText(people[1].name)).toBeVisible();
  await expect(dev.getByText(people[0].name)).toHaveCount(0);
  await dev.getByTestId('cikis').click();
  await dev.waitForURL('**/sube/giris');

  // Okut ve vazgeç: yarım kalan
  await scanCard(dev, card(1).qr);
  await dev.getByRole('button', { name: 'Vazgeç' }).click();
  await expect(dev.getByTestId('kart-okut')).toBeVisible();

  // Şube yöneticisi: kartla girişte yönetici yetkisi kapalı; parolayla ek doğrulama
  await scanCard(dev, card(2).qr);
  await typePin(dev, 'Etkinleştirme kodu (6 hane)', card(2).activationCode);
  await typePin(dev, 'Yeni PIN (6 hane)', '594017');
  await typePin(dev, 'Yeni PIN tekrar', '594017');
  await dev.getByRole('button', { name: 'PIN’i kaydet ve giriş yap' }).click();
  await dev.waitForURL('**/sube');
  await expect(dev.getByRole('heading', { name: 'Yönetici işlemleri için doğrulayın' })).toBeVisible();
  expect((await dev.request.get('/api/sube/ekip')).status()).toBe(403);
  await dev.getByLabel('Parolanız').fill(STAFF_PW);
  await dev.getByRole('button', { name: 'Parolayla doğrula' }).click();
  await expect(dev.getByRole('heading', { name: 'Yönetici işlemleri için doğrulayın' })).toBeHidden();
  expect((await dev.request.get('/api/sube/ekip')).status()).toBe(200);
  await noHorizontalOverflow(dev);
  await dev.getByTestId('cikis').click();
  await dev.waitForURL('**/sube/giris');
  await ctx.close();

  // Merkez › Giriş hareketleri: bu çalıştırmanın kişisi için sayaçlar
  await page.goto('/personel/giris-kartlari?g=hareketler');
  await page.getByRole('combobox', { name: 'Personel', exact: true }).selectOption({ label: people[1].name });
  const cells = page.getByLabel('Giriş sayaçları');
  await expect(cells).toBeVisible();
  const val = async (label: string) => Number((await cells.locator('.dj-plan-cell', { hasText: label }).locator('.dj-plan-value').first().textContent())?.replace(/\./g, ''));
  await expect.poll(() => val('Kart okutma')).toBe(3);
  expect(await val('Başarılı kart girişi')).toBe(2);
  expect(await val('Başarısız doğrulama')).toBe(1);
  expect(await val('Yarım kalan')).toBe(1);
  await expect(page.getByText('Uygulamada okutma').first()).toBeAttached();
  // Kişi ve kart bazında: hatalı PIN, son giriş, şube/cihaz, kart geçmişi; şüpheli hareketler bölümü
  const personRow = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Hatalı PIN' }) }).first().getByRole('row', { name: new RegExp(people[1].name) });
  await expect(personRow).toContainText(`Pilot tablet ${run}`);
  const cardTable = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Kart geçmişi' }) });
  const cardRow = cardTable.getByRole('row', { name: new RegExp(people[1].name) }).first();
  await expect(cardRow).toContainText(`Pilot tablet ${run}`);
  await cardRow.getByText(/^Oluşturma/).click();
  await expect(cardRow.getByText(/Kart üretildi/)).toBeVisible();
  await expect(page.getByRole('heading', { name: /Şüpheli giriş hareketleri/ })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('hizli-giris-hareketler', page);
});

test('09.23 kişisel telefon: geçiş anahtarı ekle ve parolasız giriş (sanal doğrulayıcı)', async ({ browser, browserName }, info) => {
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
  for (const k of await (await page.request.get('/api/auth/gecis-anahtarlari')).json()) if (k.label === `E2E ${info.project.name}`) await page.request.post(`/api/auth/gecis-anahtarlari/${k.id}/kaldir`);
  await ctx.close();
});
