import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function loginAs(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

/** F3: merkez yöneticisi yemek kartı kanalı ekler; satırda kanal, oran ve ödeme süresi görünür; süre değiştirilebilir. */
test('yemek kartı tahsilat kanalı eklenir ve süresi değiştirilir', async ({ page }) => {
  await loginAs(page, 'yonetici');
  await page.goto('/hesaplar');
  const name = `E2E Yemek kartı ${Date.now().toString(36)}`;
  await page.getByRole('button', { name: 'Tahsilat kanalı ekle' }).click();
  const dlg = page.getByRole('dialog', { name: 'Tahsilat kanalı ekle' });
  await dlg.getByLabel('Kanal').selectOption('MEAL_CARD');
  await dlg.getByLabel('İşletme').selectOption({ index: 1 });
  await dlg.getByLabel('Hesap adı').fill(name);
  await dlg.getByLabel(/Komisyon oranı/).fill('8');
  await dlg.getByLabel(/Ödeme süresi/).fill('15');
  await dlg.getByRole('button', { name: 'Kanalı kaydet' }).click();
  await expect(dlg).toBeHidden();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Yemek kartı Komisyon oranı %8 · Ödeme süresi 15 gün');
  await row.getByRole('button', { name: 'Oran ve süreyi değiştir' }).click();
  const d2 = page.getByRole('dialog');
  await d2.getByLabel(/Ödeme süresi/).fill('20');
  await d2.getByRole('button', { name: 'Oranı ve süreyi kaydet' }).click();
  await expect(row).toContainText('Ödeme süresi 20 gün');
});
