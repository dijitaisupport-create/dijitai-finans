import { expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

/**
 * Paket 08 — telefonda gün sonu sihirbazı (375 px): her çalıştırmada yeni sentetik şube, kasa, bekleyen POS hesabı ve
 * iki POS cihazı açılır (gün sonu şube+gün başına tektir). Kör sayım, cihaz bazında tutar, Z raporu fotoğrafı (galeriden),
 * eksik cihaz raporu gerekçesi (aynı belge ikinci kez yüklenmez), tek gönderim; merkezde tek satır özet, ayrıntı ve satış kararı.
 * Yalnız geliştirme veritabanında çalışır.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/mobil-${name}.png`, fullPage: true });

async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

test('telefonda gün sonu: nakit + iki POS cihazı, belge, kör sayım, merkez kararı', async ({ page }) => {
  const tag = randomUUID().slice(0, 6);
  const branchName = `E2E Gün Sonu ${tag}`;
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`yonetici@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|kurulum)$/);

  // Kurulum (API): şube, kasa, bekleyen POS, iki cihaz, personel, QR bağlantısı
  const req = page.request;
  const biz = (await (await req.get('/api/isletmeler')).json())[0];
  const branch = await (await req.post('/api/subeler', { data: { name: branchName, code: `E${tag}`, businessId: biz.id, validFrom: '2026-01-01' } })).json();
  const cash = await (await req.post('/api/hesaplar', { data: { businessId: biz.id, branchId: branch.id, name: `${branchName} kasa`, kind: 'CASH' } })).json();
  const pos = await (await req.post('/api/hesaplar', { data: { businessId: biz.id, branchId: branch.id, name: `${branchName} POS`, kind: 'POS_PENDING' } })).json();
  expect((await req.put(`/api/sube-ayarlari/${branch.id}`, { data: { cashAccountId: cash.id, autoApproveLimit: '0', dailyAutoLimit: null, documentRequiredAbove: '0', requireQr: false } })).ok()).toBeTruthy();
  for (const [name, no] of [['Kasa POS', `TR${tag}01`], ['Paket POS', `TR${tag}02`]]) {
    const r = await req.post(`/api/sube-ayarlari/${branch.id}/pos-cihazlari`, { data: { name, bankName: 'Örnek Banka', terminalNo: no, posAccountId: pos.id, commissionRate: '2,5', settlementDays: 1, activeFrom: '2026-01-01' } });
    expect(r.status(), await r.text()).toBe(201);
  }
  const staff = `e2e-gs-${tag}@${SLUG}.test`;
  expect((await req.post('/api/kullanicilar', { data: { email: staff, name: `Gün Sonu ${tag}`, role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: branch.id }] } })).status()).toBe(201);
  const link = (await (await req.post(`/api/sube-ayarlari/${branch.id}/baglanti`, { data: { label: 'E2E telefon', expiresInDays: 1 } })).json()).path as string;
  await req.post('/api/auth/cikis');

  // Personel: QR bağlantısıyla giriş, vardiyayı aç (kör sayım)
  await page.goto(link);
  await page.getByLabel('E-posta').fill(staff);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/sube$/);
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Kasa vardiyasını aç' }).first().click();
  await dialog.getByLabel('Kasada saydığınız para').fill('5.000,00');
  await dialog.getByRole('button', { name: 'Kasa vardiyasını aç' }).click();
  await expect(page.getByText('Vardiya açıldı')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('sube-ana-ekran', page);

  // Gün sonu sihirbazı: 1 satışlar
  await page.getByRole('button', { name: 'Gün sonu gir' }).first().click();
  await expect(dialog.getByRole('list', { name: 'Gün sonu adımları' })).toBeVisible();
  await expect(dialog.getByText('Kasa POS')).toBeVisible();
  await expect(dialog.getByText(`terminal …${tag.slice(-2)}01`)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Devam et' })).toBeDisabled();
  await dialog.getByLabel('Nakit satış').fill('25.000');
  await dialog.getByRole('textbox', { name: 'Kasa POS tutarı' }).fill('32.500,00');
  await expect(dialog.getByRole('button', { name: 'Devam et' })).toBeDisabled(); // Paket POS cevapsız: boş ≠ 0
  await dialog.getByRole('textbox', { name: 'Paket POS tutarı' }).fill('18750');
  await expect(dialog.getByText('51.250,00')).toBeVisible(); // canlı toplam POS
  await expect(dialog.getByText('76.250,00')).toBeVisible(); // canlı toplam satış
  await noHorizontalOverflow(page);
  await shots('gun-sonu-satislar', page);
  // Ekran genişlikleri: 360 / 390 / 768 / 1440 px — yatay taşma yok
  for (const w of [360, 390, 768, 1440]) {
    await page.setViewportSize({ width: w, height: 800 });
    await noHorizontalOverflow(page);
    await page.screenshot({ path: `../../artifacts/ekran/genislik-${w}-gun-sonu.png` });
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await dialog.getByRole('button', { name: 'Devam et' }).click();

  // 2 belgeler: Z raporu galeriden eklenir; Paket POS raporu gerekçeyle eksik; Kasa POS raporu gerekçeyle eksik
  const zItem = dialog.locator('li', { hasText: 'Z raporu' });
  // Her çalıştırmada farklı görüntü (aynı dosya ikinci kez yüklenemez): üzerinde çalıştırma etiketi yazan sentetik Z raporu
  const dataUrl = await page.evaluate((t) => {
    const c = document.createElement('canvas');
    c.width = 600; c.height = 900;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 900); g.fillStyle = '#000'; g.font = '28px monospace';
    ['SENTETIK Z RAPORU', `E2E ${t}`, 'TOPLAM 76.250,00'].forEach((line, i) => g.fillText(line, 40, 80 + i * 50));
    return c.toDataURL('image/jpeg', 0.9);
  }, `${tag}-${Date.now()}`);
  const img = Buffer.from(dataUrl.split(',')[1], 'base64');
  await zItem.locator('input[type=file]').nth(1).setInputFiles({ name: `z-raporu-${tag}.jpg`, mimeType: 'image/jpeg', buffer: img });
  await expect(zItem.getByText('Eklendi')).toBeVisible();
  const reasons = dialog.getByLabel('Ekleyemiyorsanız nedeni');
  await expect(reasons).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: 'Devam et' })).toBeDisabled();
  await reasons.nth(0).fill('Cihazın kağıdı bitti');
  await reasons.nth(1).fill('Rapor yarın eklenecek');
  await shots('gun-sonu-belgeler', page);
  await dialog.getByRole('button', { name: 'Devam et' }).click();

  // 3 kör sayım: beklenen tutar gösterilmez
  await expect(dialog.getByText(/Sistemdeki tutar size gösterilmez/)).toBeVisible();
  await expect(dialog.getByText('5.000,00')).toHaveCount(0);
  await dialog.getByLabel('Kasada saydığınız para').fill('7.450');
  await dialog.getByRole('button', { name: 'Devam et' }).click();

  // 4 kontrol et ve gönder (tek gönderim)
  await expect(dialog.locator('.dj-summary-total')).toContainText('76.250,00');
  await shots('gun-sonu-kontrol', page);
  await dialog.getByRole('button', { name: 'Günü kapat ve gönder' }).click();
  await expect(page.getByText('Gün sonu merkeze gönderildi')).toBeVisible();
  await expect(page.locator('li', { hasText: '76.250,00' }).getByText('Merkez kontrolünde')).toBeVisible();
  // Aynı gün ikinci gün sonu açılmaz
  expect((await page.request.get('/api/sube/gun-sonu').then((r) => r.json())).canSubmit).toBe(false);
  // Merkez uçları şube personeline kapalı
  expect((await page.request.get('/api/sube-gun-sonlari/raporlar')).status()).toBe(403);
  await page.getByRole('button', { name: 'Çıkış yap' }).first().click();
  await page.waitForURL(/\/sube\/giris/);

  // Merkez: tek satır özet → ayrıntı → satışları yaz
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`yonetici@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|kurulum)$/);
  await page.goto('/sube-gun-sonlari');
  const row = page.locator('tr', { hasText: branchName });
  await expect(row).toContainText('51.250,00');
  await expect(row.getByText('2 eksik belge')).toBeVisible();
  await row.getByRole('button', { name: 'İncele' }).click();
  await expect(dialog.getByText('Cihazın kağıdı bitti').or(dialog.getByText('Rapor yarın eklenecek')).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Satış kararı ver' }).click();
  await dialog.getByRole('button', { name: 'Satışları yaz' }).click();
  await expect(page.getByText('Satışlar deftere yazıldı')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('merkez-gun-sonu', page);
  await page.keyboard.press('Escape');
  for (const w of [360, 390, 768, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await noHorizontalOverflow(page);
    await page.screenshot({ path: `../../artifacts/ekran/genislik-${w}-merkez-gun-sonu.png` });
  }
});
