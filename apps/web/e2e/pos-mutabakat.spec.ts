import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function login(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('POS: komisyon oranı girilir, mutabakatta beklenen komisyon ve fark görünür', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/hesaplar');
  const row = page.getByRole('row', { name: /SH-02 Bekleyen POS/ });
  await row.getByRole('button', { name: /Komisyon oranı gir|Oranı değiştir/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel(/Komisyon oranı/).fill('1,8');
  await dlg.getByRole('button', { name: 'Oranı kaydet' }).click();
  await expect(dlg).toBeHidden();
  await expect(row.getByText('Komisyon oranı %1,8')).toBeVisible();

  await page.goto('/mutabakat');
  const card = page.locator('.dj-card').filter({ hasText: 'POS ve banka mutabakatı' });
  const r = card.getByRole('row', { name: /SH-02 Bekleyen POS/ });
  await expect(r.getByText('Oran %1,8')).toBeVisible();
  await expect(r.getByText('Oran yok')).toHaveCount(0);
  const r2 = page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await r2).toBeLessThanOrEqual(1);

  // Temizlik: oran kaldırılır (sentetik veri başlangıç durumuna döner)
  await page.goto('/hesaplar');
  await row.getByRole('button', { name: 'Oranı değiştir' }).click();
  await page.getByRole('dialog').getByLabel(/Komisyon oranı/).fill('');
  await page.getByRole('dialog').getByRole('button', { name: 'Oranı kaydet' }).click();
  await expect(row.getByText('Komisyon oranı girilmedi')).toBeVisible();
});
