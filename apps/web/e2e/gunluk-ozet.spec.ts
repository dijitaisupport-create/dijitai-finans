import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });

async function login(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}
async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

test('günlük özet: kısa özet, rakamlar ve her konu neden, önerilen adım ve kaynakla görünür; konu ilgili ekrana götürür', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page.locator('a[href="/gunluk-ozet"]').first()).toBeAttached();
  await page.goto('/gunluk-ozet');
  await expect(page.getByRole('heading', { level: 1, name: 'Günlük özet' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kısaca' })).toBeVisible();
  await expect(page.getByText('Kullanılabilir nakit').first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Bugün ilgilenilecekler' })).toBeVisible();
  const items = page.locator('.dj-brief-list > li');
  expect(await items.count()).toBeGreaterThan(0);
  const first = items.first();
  await expect(first.getByText('Neden:')).toBeVisible();
  await expect(first.getByText('Önerilen adım:')).toBeVisible();
  await expect(first.getByText(/Kaynak:/)).toBeVisible();
  // Patron özetine özgü işlem düğmesi yok; yalnız bağlantılar
  await expect(page.getByRole('button', { name: /Öde|Onayla|Eşleştir/ })).toHaveCount(0);
  await noHorizontalOverflow(page);
  await shots('gunluk-ozet', page);
  const href = await first.getByRole('link', { name: 'Ekrana git' }).getAttribute('href');
  await first.getByRole('link', { name: 'Ekrana git' }).click();
  await page.waitForURL(new RegExp(`${href}$`));
});

test('günlük özet: patron erişemez', async ({ page }) => {
  await login(page, 'patron');
  expect((await page.request.get('/api/gunluk-ozet')).status()).toBe(403);
});
