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
const total = async (page: Page) => (await page.getByRole('row', { name: /İşletme toplamı/ }).locator('td').nth(-2).innerText()).trim();

test('şube kârlılığı: kural tanımlanınca dağıtım sonrası görünüm aynı toplamı verir', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/sube-karliligi');
  await expect(page.getByRole('heading', { level: 1, name: 'Şube kârlılığı' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Merkez \(şubesiz\)/ })).toBeVisible();
  const before = await total(page);
  await page.getByRole('button', { name: 'Dağıtım kuralını düzenle' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Dağıtım ölçüsü').selectOption('EQUAL');
  await dlg.getByRole('button', { name: 'Kuralı kaydet' }).click();
  await expect(dlg).toBeHidden();
  await page.getByRole('button', { name: 'Dağıtım sonrası' }).click();
  await expect(page.getByRole('columnheader', { name: 'Merkez payı' })).toBeVisible();
  expect(await total(page)).toBe(before);
  await noHorizontalOverflow(page);
  await shots('sube-karliligi', page);
});
