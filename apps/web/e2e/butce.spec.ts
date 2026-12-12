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

test('bütçe: yönetici net satış hedefi girer, gerçekleşme oranı görünür', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/butce');
  await expect(page.getByRole('heading', { level: 1, name: 'Bütçe' })).toBeVisible();
  const input = page.getByLabel('Net satış bütçesi');
  await expect(input).toBeVisible();
  const target = String(100000 + Math.floor(Math.random() * 900000));
  await input.fill(target);
  await page.getByRole('button', { name: 'Bütçeyi kaydet' }).click();
  await expect(page.getByRole('button', { name: 'Bütçeyi kaydet' })).toBeDisabled();
  const row = page.getByRole('row', { name: /Net satış hedefi/ });
  await expect(row.getByText(/^%/)).toBeVisible();
  await expect(row.getByText(/Hedefin (altında|üstünde)|Hedefte/)).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('butce', page);
});

test('finans çalışanı bütçeyi düzenleyemez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/butce');
  await expect(page.getByRole('heading', { level: 1, name: 'Bütçe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bütçeyi kaydet' })).toHaveCount(0);
});
