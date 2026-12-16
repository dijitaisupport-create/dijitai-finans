import { expect, Page, test } from '@playwright/test';

/**
 * Yalnız mobil projede çalışır (playwright.config: masaüstü projesi *.mobil.spec.ts dosyalarını almaz).
 * "+ İşlem" menüsü yalnız mobil üst çubuktadır; masaüstünde yan menü kullanılır.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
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

test('mobil + İşlem menüsü: her işlem tek ekrana gider', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/panel');
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: /İşlem/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Ne kaydetmek istiyorsunuz?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('link')).toHaveCount(7);
  await dlg.getByRole('link', { name: /Gider kaydet/ }).click();
  await page.waitForURL(/\/hareketler\/yeni\?type=EXPENSE_PAID/);
  // Aynı sayfadayken başka tür seçilince form o türle açılır
  await page.getByRole('button', { name: /İşlem/ }).click();
  await page.getByRole('dialog').getByRole('link', { name: /Tahsilat kaydet/ }).click();
  await page.waitForURL(/type=COLLECTION/);
  await expect(page.getByText('Alacak kapanır, nakit girer', { exact: false }).first()).toBeVisible();
});
