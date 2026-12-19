import { Browser, BrowserContext, expect, Page, request as pwRequest, test } from '@playwright/test';

/**
 * Paket 09.30 uçtan uca (sentetik veri, masaüstü + mobil):
 *  - Merkez: işletme kart tasarımı (logo, renk, okunabilirlik), NFC kart envanteri, şube cihazını NFC okuyucu yapma,
 *    kartı okuyucuda tanımlama (SİMÜLASYON), NFC kartı kişiye atama (baskıda numara, ad ve QR yok).
 *  - Sevkiyat: numara + teslimat QR'ı, isteğe bağlı aşama, geçmiş.
 *  - Şube terminali: NFC kart + PIN → ad, görev, şube, yetki görünür → teslimat QR'ı → "Eksiksiz teslim al" tek dokunuş.
 *  - Kasa yetkisi olmayan personel kasa vardiyası düğmesini görmez; personel panelinde biyometri önerisi yok.
 * Gerçek NFC kart, okuyucu, kamera ve yazıcı kullanılmaz (rapor ayrı listeler). Yalnız geliştirme veritabanı.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const STAFF_PW = 'Sube-Pilot-Parola-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'OP-02';
const PIN = '482915';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAHUlEQVR4nGNkYPhfz0AEYBxVSF+FjP//MxCjHgBi6A0R7Jc3AgAAAABJRU5ErkJggg==', 'base64');
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-0930-${name}.png`, fullPage: true });

async function noOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}
async function sharedDevice(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const info = test.info();
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: info.project.use.viewport ?? undefined, locale: 'tr-TR', timezoneId: 'Europe/Istanbul', isMobile: info.project.use.isMobile, hasTouch: info.project.use.hasTouch });
  await ctx.addInitScript(() => {
    const w = window as unknown as { __djQr?: string; BarcodeDetector: unknown };
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const g = c.getContext('2d')!;
    setInterval(() => { g.fillStyle = `hsl(${Date.now() % 360} 40% 50%)`; g.fillRect(0, 0, 320, 240); }, 100);
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => c.captureStream(10);
    w.BarcodeDetector = class { async detect() { return w.__djQr ? [{ rawValue: w.__djQr }] : []; } };
  });
  return { ctx, page: await ctx.newPage() };
}

test('09.30: NFC Dijitai Pass, sevkiyat QR ve terminalde kart + PIN ile eksiksiz teslim', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => { window.print = () => undefined; });
  const admin = await pwRequest.newContext({ baseURL });
  expect((await admin.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  const ok = async (r: Awaited<ReturnType<typeof admin.post>>) => { expect([200, 201], `${r.url()}: ${await r.text()}`).toContain(r.status()); return r.json(); };
  const meta = await (await admin.get('/api/meta')).json();
  const br = meta.branches.find((b: { code: string }) => b.code === CODE);
  const biz = meta.businesses.find((b: { id: string }) => b.id === br.businessId);
  const run = `${info.project.name === 'mobil' ? 'M' : 'D'}${Date.now().toString(36)}`;
  await ok(await admin.put(`/api/sube-ayarlari/${br.id}/hizli-giris`, { data: { quickLoginEnabled: true, cardShiftOnly: false, terminalLockMinutes: 2, terminalCloseMinutes: 15 } }));

  // Personel: hesap (kasa yetkisi YOK) + mal kabulü sorumluluğu
  const emp = (await ok(await admin.post('/api/personel', { data: { businessId: br.businessId, branchId: br.id, fullName: `NFC Personel ${run}`, title: 'Depo sorumlusu', monthlySalary: '30000.00', startDate: '2026-01-01' } }))).id as string;
  const email = `e2e-nfc-${run.toLowerCase()}@${SLUG}.test`;
  await ok(await admin.post(`/api/personel/${emp}/kullanici`, { data: { email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: STAFF_PW, branchManager: false, cashAccess: false, permissions: [] } }));
  await ok(await admin.post(`/api/personel/mobil/kisi/${emp}/sorumluluklar`, { data: { name: 'Mal kabulü', kind: 'GOODS_RECEIPT' } }));

  // Merkez: kart tasarımı (logo + renkler + önizleme)
  await page.context().addCookies((await admin.storageState()).cookies);
  await page.goto('/personel/giris-kartlari?g=pass');
  await page.getByLabel('İşletme', { exact: true }).selectOption(br.businessId);
  const design = page.getByRole('region', { name: 'Kart tasarımı ve kart ekleme' });
  await design.getByLabel(/^Logo/).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  await design.getByRole('button', { name: 'Logoyu kaydet' }).click();
  await expect(page.getByText('Logo kaydedildi')).toBeVisible();
  const savedColor = (await design.getByLabel('Kart rengi').inputValue()).toLowerCase();
  await design.getByLabel('Kart rengi').fill('#ffffff');
  await expect(design.getByText(/Yetersiz/)).toBeVisible();
  await expect(design.getByRole('button', { name: 'Renkleri kaydet' })).toBeDisabled();
  // Her çalıştırmada farklı koyu renk; kayıtlı renkle aynıysa "Renkleri kaydet" görünmez, bu yüzden kayıtlıdan farklı seçilir
  let n = (Date.now() % 200) + 16;
  if (`#7a1f${n.toString(16).padStart(2, '0')}` === savedColor) n = n === 215 ? 16 : n + 1;
  const dark = `#7a1f${n.toString(16).padStart(2, '0')}`;
  await design.getByLabel('Kart rengi').fill(dark);
  await design.getByRole('button', { name: 'Renkleri kaydet' }).click();
  await expect(page.getByText('Kart renkleri kaydedildi')).toBeVisible();
  const preview = page.getByLabel('Kart önizlemesi');
  await expect(preview.getByRole('img', { name: /logosu$/ })).toBeVisible();
  await expect(preview.getByRole('img', { name: 'NFC' })).toBeVisible();
  await expect(preview.getByLabel('Dijitai Pass NFC kart arka yüz')).not.toContainText(/DN-|DP-/);
  await noOverflow(page);
  await shots('kart-tasarimi', page);

  // NFC kart envantere (numara yalnız sistemde)
  await design.getByLabel('Kart türü').selectOption('NFC');
  await design.getByLabel('Kart sayısı').fill('1');
  const made = page.waitForResponse((r) => r.url().endsWith('/api/dijitai-pass/uret'));
  await design.getByRole('button', { name: 'Kartları envantere ekle' }).click();
  const serial = (await (await made).json()).serials[0] as string;
  expect(serial).toMatch(/^DN-\d{6}$/);

  // Şube cihazı: eşleştir, NFC okuyucu yap
  const pair = await ok(await admin.post('/api/sube-cihazlari', { data: { branchId: br.id, label: `Teslim tableti ${run}` } }));
  const { ctx, page: dev } = await sharedDevice(browser);
  await dev.goto(pair.path);
  await dev.getByRole('button', { name: 'Cihazı yetkilendir' }).click();
  await expect(dev.getByRole('heading', { name: 'Cihaz yetkilendirildi' })).toBeVisible();
  await page.goto('/personel/giris-kartlari?g=cihazlar');
  const devRow = page.getByRole('listitem').filter({ hasText: `Teslim tableti ${run}` });
  await devRow.getByRole('button', { name: 'NFC okuyucu yap' }).click();
  await expect(devRow.getByRole('button', { name: 'NFC yetkisini kaldır' })).toBeVisible();

  // Kartı okuyucuda tanımla (simülasyon) ve kişiye ata: baskıda numara, ad ve QR yok
  await page.goto('/personel/giris-kartlari?g=pass');
  await page.getByLabel('İşletme', { exact: true }).selectOption(br.businessId);
  await page.getByLabel('Envanter no veya kişi ara').fill(serial);
  const row = page.getByRole('row').filter({ hasText: serial });
  await row.getByRole('button', { name: 'Okuyucuda tanımla' }).click();
  const nfcDlg = page.getByRole('dialog');
  await expect(nfcDlg.getByText('Simülasyon kipi')).toBeVisible();
  await nfcDlg.getByLabel('Yetkili okuyucu').selectOption(pair.id);
  await nfcDlg.getByRole('button', { name: 'Okuyucuda tanımla' }).click();
  await expect(page.getByText(/okuyucuda tanımlandı \(simülasyon/)).toBeVisible();
  await expect(row.getByText('Simülasyon (gerçek kart değil)')).toBeVisible();
  await row.getByRole('button', { name: 'Kişiye ata' }).click();
  await page.getByRole('dialog').getByLabel('Personel').selectOption(emp);
  await page.getByRole('button', { name: 'Kartı ata', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Dijitai Pass baskı önizlemesi' });
  const faces = sheet.locator('.dj-pass-face');
  await expect(faces).toHaveCount(2);
  await expect(faces.getByRole('img', { name: /QR/ })).toHaveCount(0);
  for (const t of [serial, `NFC Personel ${run}`, 'Depo sorumlusu', br.name ?? '§']) await expect(faces.getByText(t)).toHaveCount(0);
  await expect(sheet.getByLabel(`${biz?.shortName ?? biz?.name ?? ''} kartı ön yüz`, { exact: false })).toBeVisible();
  await shots('nfc-baski', page);
  await sheet.getByRole('button', { name: 'Önizlemeyi kapat' }).click();

  // Kişi ilk PIN'ini kendi hesabında belirler; kasa yetkisi olmadığı için kasa düğmesi yok, biyometri önerisi yok
  const staff = await pwRequest.newContext({ baseURL });
  expect((await staff.post('/api/auth/giris', { data: { email, password: STAFF_PW } })).status()).toBe(200);
  await ok(await staff.post('/api/auth/kart/ilk-pin', { data: { newPin: PIN } }));
  const sp = await browser.newPage({ baseURL, viewport: info.project.use.viewport ?? undefined });
  await sp.context().addCookies((await staff.storageState()).cookies);
  await sp.goto('/sube');
  await expect(sp.getByRole('heading', { name: 'Gönderilerim' })).toBeVisible();
  await expect(sp.getByRole('button', { name: 'Kasa vardiyasını aç' })).toHaveCount(0);
  await expect(sp.getByText(/hızlı giriş ayarla|parmak izi|Face ID/i)).toHaveCount(0);
  await sp.close();

  // Sevkiyat: numara + QR; isteğe bağlı aşama
  const cp = await ok(await admin.post('/api/cariler', { data: { name: `E2E Tedarikçi ${run}`, kind: 'SUPPLIER' } }));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const ship = await ok(await admin.post('/api/mal-kabul/beklenen', { data: { businessId: br.businessId, branchId: br.id, counterpartyId: cp.id, waybillNo: `IRS-${run}`, waybillDate: today, expectedDate: today, lines: [{ name: 'Süt 1 L', unit: 'adet', quantity: '30' }, { name: 'Kahve 1 kg', unit: 'paket', quantity: '10' }] } }));
  expect(ship.shipmentNo).toMatch(/^SV-\d{6}$/);
  await page.goto('/mal-kabul');
  await page.getByRole('button', { name: 'Beklenen teslimatlar' }).click();
  await page.getByRole('row').filter({ hasText: ship.shipmentNo }).getByRole('button', { name: 'Aç' }).click();
  const shipDlg = page.getByRole('dialog');
  await expect(shipDlg.getByRole('img', { name: `${ship.shipmentNo} teslimat QR kodu` })).toBeVisible();
  await shipDlg.getByLabel('Kişi').fill('Depo Görevlisi');
  await shipDlg.getByRole('button', { name: 'Aşamayı kaydet' }).click();
  await expect(shipDlg.getByText('Depo Görevlisi')).toBeVisible();
  await noOverflow(page);
  await shots('sevkiyat-detay', page);
  const qr = (await (await admin.get(`/api/mal-kabul/beklenen/${ship.id}`)).json()).qr as string;
  await page.keyboard.press('Escape');

  // Terminal: NFC (simülasyon okutması) + PIN → kimlik → teslimat QR → eksiksiz teslim
  const passId = (await (await admin.get('/api/dijitai-pass')).json()).passes.find((p: { serialNo: string }) => p.serialNo === serial).id as string;
  const tap = await ok(await admin.post(`/api/dijitai-pass/${passId}/nfc-simule`, { data: {} }));
  await dev.goto('/sube/terminal');
  await expect(dev.getByRole('heading', { name: 'Teslim alma terminali' })).toBeVisible();
  await noOverflow(dev);
  await dev.getByRole('button', { name: /NFC kartı okuyucuya dokundur/ }).click();
  await dev.getByLabel('Okuyucudan gelen kod').fill(tap.message);
  await dev.getByRole('button', { name: 'Devam et' }).click();
  await expect(dev.getByText(`NFC Personel ${run}`)).toHaveCount(0); // PIN'den önce kimlik yok
  await dev.getByLabel('6 haneli PIN', { exact: true }).fill(PIN);
  await dev.getByRole('button', { name: 'Kimliğimi doğrula' }).click();
  await expect(dev.getByRole('heading', { name: `NFC Personel ${run}` })).toBeVisible();
  await expect(dev.getByText('Teslim alma yetkisi var')).toBeVisible();
  await expect(dev.getByText(/Depo sorumlusu/)).toBeVisible();
  // Kart okutmak kayıt oluşturmadı
  expect((await (await admin.get(`/api/mal-kabul/beklenen/${ship.id}`)).json()).receipts).toHaveLength(0);
  await shots('terminal-kimlik', dev);
  await dev.evaluate((p) => { (window as unknown as { __djQr?: string }).__djQr = p; }, qr);
  await dev.getByRole('button', { name: 'Teslimat QR’ını okut' }).click();
  await expect(dev.getByText(ship.shipmentNo, { exact: true })).toBeVisible();
  await expect(dev.getByText('Alıcı şube')).toBeVisible();
  await noOverflow(dev);
  await dev.getByRole('button', { name: 'Eksiksiz teslim al' }).click();
  await expect(dev.getByText(/Miktarlar sevkiyatla aynı/)).toBeVisible();
  await shots('terminal-teslim', dev);
  const after = await (await admin.get(`/api/mal-kabul/beklenen/${ship.id}`)).json();
  expect(after.status).toBe('RECEIVED');
  expect(after.receipts).toHaveLength(1);
  expect(after.receipts[0].methodLabel).toMatch(/NFC/);
  // Tekrar okutma (aynı NFC içeriği) reddedilir
  const replay = await dev.request.post('/api/terminal/teslimat/kimlik', { data: { proof: { nonce: 'x'.repeat(20), signature: 'y'.repeat(20) }, card: { nfc: tap.message }, pin: PIN } });
  expect(replay.status()).toBeGreaterThanOrEqual(400);
  await ctx.close();
  await staff.dispose();
  await admin.dispose();
});
