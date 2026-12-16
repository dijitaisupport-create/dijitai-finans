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

test('bildirimler: yönetici kontrolü çalıştırır, zil sayacı ve liste görünür, okundu işaretlenir', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kontrol-ayarlari');
  await page.getByRole('button', { name: 'Kontrolü şimdi çalıştır' }).click();
  await expect(page.getByText(/yeni bildirim oluştu/)).toBeVisible();
  await page.getByRole('button', { name: 'Deneme bildirimi gönder' }).click();
  await expect(page.getByText(/Deneme bildirimi oluşturuldu/)).toBeVisible();
  await page.reload();
  const bell = page.getByRole('button', { name: /^Bildirimler, \d+ okunmamış/ }).locator('visible=true');
  await expect(bell).toBeVisible();
  await bell.click();
  const dialog = page.getByRole('dialog', { name: 'Bildirimler' });
  await expect(dialog).toBeVisible();
  const first = dialog.getByRole('listitem').filter({ hasText: 'Deneme bildirimi' }).first();
  await expect(first).toBeVisible();
  await expect(first.getByRole('link', { name: 'Aç' })).toBeVisible();
  await shots('bildirimler', page);
  // Önceki çalıştırmalardan kalan deneme bildirimleri olabilir: okunmamış sayısı bir azalmalı
  const unread = dialog.getByRole('listitem').filter({ hasText: 'Deneme bildirimi' }).filter({ has: page.getByRole('button', { name: 'Okundu' }) });
  const before = await unread.count();
  await first.getByRole('button', { name: 'Okundu' }).click();
  await expect(unread).toHaveCount(before - 1);
  await dialog.getByRole('button', { name: 'Pencereyi kapat' }).click();

  // Patron bildirim ucuna erişemez
  await page.context().clearCookies();
  await login(page, 'patron');
  const r = await page.request.get('/api/bildirimler');
  expect(r.status()).toBe(403);
});
