import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function loginAs(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

/** F9: resmî değer ve açıklama girilir, durum değişir; sonra temizlenir (ortak örnek veri kirlenmez). */
test('müşavir mutabakatı: fark, açıklama ve CSV bağlantısı', async ({ page }) => {
  await loginAs(page, 'yonetici');
  await page.goto('/musavir-mutabakati');
  const stock = page.getByRole('row', { name: /Ay sonu stok değeri/ });
  await expect(stock).toContainText('Kaynak yok');
  const row = page.getByRole('row', { name: /Net satış/ });
  await row.getByLabel(/resmî değeri/).fill('1');
  await page.getByRole('button', { name: 'Mutabakatı kaydet' }).click();
  await expect(row).toContainText('Fark açıklanmadı');
  await row.getByLabel(/açıklaması/).fill('E2E deneme');
  await page.getByRole('button', { name: 'Mutabakatı kaydet' }).click();
  await expect(row).toContainText('Fark açıklandı');
  await row.getByLabel(/resmî değeri/).fill('');
  await row.getByLabel(/açıklaması/).fill('');
  await page.getByRole('button', { name: 'Mutabakatı kaydet' }).click();
  await expect(row).toContainText('Resmî değer girilmedi');
  await expect(page.getByRole('link', { name: 'CSV olarak indir' })).toHaveAttribute('href', /\/api\/musavir-mutabakati\/csv\?businessId=.*&month=\d{4}-\d{2}/);
});
