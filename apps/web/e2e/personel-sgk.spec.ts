import { expect, Page, test } from '@playwright/test';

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

test('personel: şube maliyeti, SGK ve elden teslim bölümleri açılır', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/personel');
  await expect(page.getByRole('heading', { level: 1, name: 'Personel' })).toBeVisible();
  await page.getByRole('button', { name: 'Şube maliyeti', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Şubelere göre personel/ })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Çalışan başına satış/ })).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: 'SGK', exact: true }).click();
  await expect(page.getByText(/SGK/).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: 'Elden teslimler', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Elden maaş teslimleri/ })).toBeVisible();
  await noHorizontalOverflow(page);
});

test('personel: bordro izni olmayan kullanıcı maaş sekmelerini görmez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/personel');
  await expect(page.getByRole('heading', { level: 1, name: 'Personel' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Elden teslimler', exact: true })).toHaveCount(0);
});
