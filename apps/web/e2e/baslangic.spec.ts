import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function login(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('Başlangıç kontrol listesi: yönetici eksikleri panelde ve kurulumda görür; açık borç bölümü var', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page.getByText(/Başlangıç kontrol listesinde \d+ eksik/)).toBeVisible();
  await page.getByRole('link', { name: 'Eksikleri gör' }).click();
  await page.waitForURL(/\/kurulum#baslangic$/);
  const card = page.locator('#baslangic');
  await expect(card.getByRole('heading', { name: 'Başlangıç kontrol listesi' })).toBeVisible();
  await expect(card.locator('.dj-ready').first()).toBeVisible();
  await expect(card.getByText(/Örnek \(sentetik\) kayıtlar var/)).toBeVisible();
  await expect(page.locator('#acik-kalemler').getByRole('heading', { name: /Açık borç ve alacaklar/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Başlangıç kontrol listesi: patron erişemez', async ({ page }) => {
  await login(page, 'patron');
  const r = await page.request.get('/api/kurulum/baslangic');
  expect(r.status()).toBe(403);
});
