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

test.describe.configure({ mode: 'serial' });

test('kontrol ayarları: yönetici eşiği değiştirir ve geri alır; finans çalışanı yalnız görür', async ({ page }) => {
  await login(page, 'yonetici');
  if (test.info().project.name === 'mobil') await page.getByRole('button', { name: 'Menü' }).click();
  const group = page.getByRole('button', { name: 'Ayarlar', exact: true });
  if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
  await page.getByRole('link', { name: 'Kontrol ve bildirim ayarları' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Kontrol ve bildirim ayarları' })).toBeVisible();
  const min = page.getByLabel('Uyarı için en küçük fiyat farkı etkisi');
  const before = await min.inputValue();
  await min.fill('150');
  await page.getByRole('button', { name: 'Ayarları kaydet' }).click();
  await expect(page.getByText('Ayarlar kaydedildi')).toBeVisible();
  await expect(min).toHaveValue('150');
  await noHorizontalOverflow(page);
  await shots('kontrol-ayarlari', page);
  await min.fill(before);
  await page.getByRole('button', { name: 'Ayarları kaydet' }).click();
  await expect(page.getByText('Ayarlar kaydedildi')).toBeVisible();

  await page.context().clearCookies();
  await login(page, 'finans1');
  await page.goto('/kontrol-ayarlari');
  await expect(page.getByText('Bu ayarları yalnız merkez yöneticisi değiştirebilir')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ayarları kaydet' })).toHaveCount(0);
});
