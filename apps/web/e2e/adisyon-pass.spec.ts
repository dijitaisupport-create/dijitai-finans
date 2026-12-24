import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function loginAs(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('merkez yöneticisi Adisyon anahtarı üretir, bir kez görür ve iptal eder', async ({ page }) => {
  await loginAs(page, 'yonetici');
  await page.goto('/entegrasyonlar/adisyon');
  await expect(page.getByRole('heading', { name: 'Adisyon bağlantısı' })).toBeVisible();
  await page.getByRole('button', { name: 'Anahtar üret' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Ad').fill(`Adisyon e2e ${Date.now()}`);
  await dlg.getByRole('checkbox').first().check();
  await dlg.getByRole('button', { name: 'Anahtarı üret' }).click();
  await expect(dlg.getByText('Bu anahtar bir daha gösterilmeyecek')).toBeVisible();
  await expect(dlg.getByLabel('Entegrasyon anahtarı')).toHaveValue(/^djf_ad_/);
  await dlg.getByRole('button', { name: 'Kaydettim, kapat' }).click();
  await expect(page.locator('body')).not.toContainText('djf_ad_');
  const row = page.getByRole('row').filter({ hasText: 'Adisyon e2e' }).first();
  await expect(row).toContainText('Etkin');
  await row.getByRole('button', { name: 'Anahtarı iptal et' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Anahtarı iptal et' }).click();
  await expect(row).toContainText('İptal edildi');
});

test('finans çalışanı Adisyon bağlantı ekranını açamaz', async ({ page }) => {
  await loginAs(page, 'finans1');
  const r = await page.request.get('/api/entegrasyon-istemcileri');
  expect(r.status()).toBe(403);
});
