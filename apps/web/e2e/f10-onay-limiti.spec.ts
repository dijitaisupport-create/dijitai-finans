import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function loginAs(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

/** F10: merkez yöneticisi finans çalışanına onay limiti verir, sonra sınırsıza geri alır (ortak örnek veri kirlenmez). */
test('onay limiti verilir ve kaldırılır', async ({ page }) => {
  await loginAs(page, 'yonetici');
  await page.goto('/kullanicilar');
  const row = page.getByRole('row', { name: /Finans Çalışanı 2/ });
  await expect(row).toContainText('Sınırsız');
  await row.getByRole('button', { name: 'Onay limiti' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Sınırsız (limit yok)').uncheck();
  await dlg.getByLabel('Onay limiti (TL)').fill('25.000');
  await dlg.getByRole('button', { name: 'Limiti kaydet' }).click();
  await expect(row).toContainText('25.000,00 ₺');
  await row.getByRole('button', { name: 'Onay limiti' }).click();
  await page.getByRole('dialog').getByLabel('Sınırsız (limit yok)').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Limiti kaydet' }).click();
  await expect(row).toContainText('Sınırsız');
});
