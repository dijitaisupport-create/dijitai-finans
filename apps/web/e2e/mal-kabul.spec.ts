import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function login(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('Mal kabulü: irsaliye satırlarıyla girilir, faturası beklenir, kısmi iade ve iptal yapılır', async ({ page }, info) => {
  await login(page, 'yonetici');
  await page.goto('/mal-kabul');
  await expect(page.getByRole('heading', { name: 'Mal kabulü', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Mal kabulü gir' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Mal kabulü gir' });
  const biz = dlg.getByLabel('İşletme');
  await biz.selectOption({ index: 1 });
  const sup = dlg.locator('select').nth(1);
  await expect(sup.locator('option').nth(1)).toBeAttached();
  await sup.selectOption({ index: 1 });
  const no = `E2E-${info.project.name}-${Date.now()}`;
  await dlg.getByLabel('İrsaliye no').fill(no);
  await dlg.getByRole('textbox', { name: 'Ürün 1' }).fill('Süt 1 L');
  await dlg.getByLabel('Miktar').fill('24');
  await dlg.getByLabel('Birim fiyat').fill('32,50');
  await dlg.getByRole('button', { name: 'Satır ekle' }).click();
  await dlg.getByRole('textbox', { name: 'Ürün 2' }).fill('Kahve çekirdeği');
  await dlg.getByLabel('Miktar').nth(1).fill('5');
  await dlg.getByLabel('Birim', { exact: true }).nth(1).fill('kg');
  await dlg.getByRole('button', { name: 'Mal kabulünü kaydet' }).click();

  await page.waitForURL(/\/mal-kabul\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: `İrsaliye ${no}` })).toBeVisible();
  await expect(page.getByText('Fatura bekleniyor')).toBeVisible();
  await expect(page.getByRole('row', { name: /Süt 1 L/ })).toContainText('24 adet');

  // Kısmi iade: açık miktar düşer
  await page.getByRole('button', { name: 'İade kaydet' }).click();
  const rd = page.getByRole('dialog', { name: 'İade kaydet' });
  await rd.getByLabel('İade irsaliye no').fill(`${no}-I`);
  await rd.getByLabel(/Süt 1 L/).fill('4');
  await rd.getByRole('button', { name: 'İadeyi kaydet' }).click();
  await expect(rd).toBeHidden();
  await expect(page.getByRole('row', { name: /Süt 1 L/ })).toContainText('20 adet');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // Listede faturası beklenen olarak görünür
  await page.goto('/mal-kabul');
  await expect(page.getByRole('link', { name: no, exact: true })).toBeVisible();

  // İade varken iptal reddedilir (geçmiş korunur)
  await page.getByRole('link', { name: no, exact: true }).click();
  await page.getByText('Kabulü iptal et').first().click();
  await page.getByLabel('Gerekçe').fill('E2E test kaydı');
  await page.getByRole('button', { name: 'Kabulü iptal et' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'İptal et' }).click();
  await expect(page.getByText('İptal edilemedi')).toBeVisible();
});

test('Mal kabulü: patron ekrana ve API’ye erişemez', async ({ page }) => {
  await login(page, 'patron');
  const r = await page.request.get('/api/mal-kabul');
  expect(r.status()).toBe(403);
  expect(await r.text()).not.toContain('waybillNo');
});
