import { expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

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

test('cariler: kiracı alacağı listede, cari eklenir, vadeli satış cariye bağlanır ve borç/alacak özetinde görünür', async ({ page }) => {
  await login(page, 'finans1');
  await page.goto('/cariler');
  await expect(page.getByRole('heading', { level: 1, name: 'Cariler' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Kiracı B (sentetik)' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('cariler', page);

  const name = `E2E Müşteri ${randomUUID().slice(0, 6)}`;
  await page.getByLabel('Cari adı / unvanı').fill(name);
  await page.getByRole('button', { name: 'Cariyi kaydet' }).click();
  await expect(page.getByText(`${name} eklendi`)).toBeVisible();

  await page.goto('/hareketler/yeni');
  await page.getByLabel('İşlem türü').selectOption('CREDIT_SALE');
  await page.getByLabel('Cari (müşteri)').selectOption({ label: name });
  await page.getByLabel('Tutar (KDV hariç)').fill('1.234,50');
  await page.getByRole('button', { name: 'Hareketi kaydet' }).click();
  await expect(page.getByText('Hareket kaydedildi')).toBeVisible();

  await page.goto('/cariler');
  await page.getByPlaceholder('Cari adı').fill(name);
  await page.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('Vadeli satış').first()).toBeVisible();
  await expect(page.locator('table').first()).toContainText('1.234,50');
  await noHorizontalOverflow(page);
  await shots('cari-karti', page);

  await page.goto('/borc-alacak');
  await expect(page.getByRole('heading', { level: 1, name: 'Borç ve alacak' })).toBeVisible();
  await expect(page.getByRole('link', { name })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Kiracı B (sentetik)' })).toBeVisible();
  await page.getByRole('button', { name: 'Borçlar' }).click();
  await expect(page.getByRole('cell', { name: /Cari atanmamış/ })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('borc-alacak', page);
});

test('patron cari ve borç/alacak sayfalarını göremez', async ({ page }) => {
  await login(page, 'patron');
  const r = await page.request.get('/api/cariler');
  expect(r.status()).toBe(403);
  const r2 = await page.request.get('/api/borc-alacak');
  expect(r2.status()).toBe(403);
  expect(await r2.text()).not.toContain('Kiracı');
});
