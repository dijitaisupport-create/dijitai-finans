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

test('ay kapanışı: işletme başına açık işler görünür, eksik belge satırı ilgili aya götürür', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kapanis');
  await expect(page.getByRole('heading', { level: 1, name: 'Ay kapanışı' })).toBeVisible();
  await expect(page.getByText('Belgesi eksik kayıt').first()).toBeVisible();
  const now = await page.getByLabel('Ay', { exact: true }).inputValue();
  await page.getByRole('button', { name: 'Önceki ay' }).click();
  await expect(page.getByLabel('Ay', { exact: true })).not.toHaveValue(now);
  await expect(page.getByText('Belgesi eksik kayıt').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ayı kilitle' }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('ay-kapanisi', page);
  const link = page.getByRole('link', { name: 'Belgesi eksik kayıt' }).first();
  if (await link.count()) {
    const month = await page.getByLabel('Ay', { exact: true }).inputValue();
    await link.click();
    await page.waitForURL(/\/belgeler/);
    await expect(page.getByLabel('Ay', { exact: true })).toHaveValue(month);
  }
});

test('kira sözleşmesi düzenleme penceresinde sözleşme belgesi eklenebilir', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kiralar');
  await page.getByRole('button', { name: 'Sözleşmeyi düzenle' }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('heading', { name: 'Belgeler', exact: true })).toBeVisible();
  await expect(dlg.getByLabel('Belge türü')).toHaveValue('CONTRACT');
});

test('finans çalışanı kapanış listesini görür ama ayı kilitleyemez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/kapanis');
  await expect(page.getByRole('heading', { level: 1, name: 'Ay kapanışı' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ayı kilitle' })).toHaveCount(0);
});
