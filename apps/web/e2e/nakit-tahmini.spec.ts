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

test('nakit tahmini: bugünkü nakit ve 7/30/90 gün ufukları görünür, işletme filtresi çalışır', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/nakit-tahmini');
  await expect(page.getByRole('heading', { level: 1, name: 'Nakit tahmini' })).toBeVisible();
  await expect(page.getByText('Bugün kullanılabilir nakit')).toBeVisible();
  for (const d of [7, 30, 90]) await expect(page.getByText(new RegExp(`^${d} gün sonra`))).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Haftalık görünüm' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('nakit-tahmini', page);
  await page.getByLabel('İşletme').selectOption({ index: 1 });
  await expect(page.getByText('Bugün kullanılabilir nakit')).toBeVisible();
});

test('bordro izni olmayan finans çalışanı maaşların tahmine katılmadığını görür; patron erişemez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/nakit-tahmini');
  await expect(page.getByText('Maaşlar bordro izni olmadığı için tahmine katılmadı')).toBeVisible();
  await page.context().clearCookies();
  await login(page, 'patron');
  const r = await page.request.get('/api/nakit-tahmini');
  expect(r.status()).toBe(403);
});
