import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function loginAs(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

/** F4: vadeli borç ödenecekler ekranında üç taksite bölünür, sonra plan kaldırılır (ortak örnek veri kirlenmez). */
test('ödeme planı: borç taksitlere bölünür ve plan kaldırılır', async ({ page }) => {
  await loginAs(page, 'yonetici');
  const ctx = page.context().request;
  const meta = await (await ctx.get('/api/meta')).json();
  const biz = meta.businesses[0].id as string;
  const name = `E2E Taksit ${Date.now().toString(36)}`;
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const r = await ctx.post('/api/hareketler', { data: { type: 'EXPENSE_ACCRUED', idempotencyKey: `e2e-${name}`, businessId: biz, allocation: 'CENTER', date: today, dueDate: today, amount: '9000', category: 'Diğer gider', memo: name } });
  expect(r.status()).toBe(201);
  await page.goto('/odenecekler');
  const row = page.getByRole('row', { name: new RegExp(name) });
  await row.getByRole('button', { name: 'Taksitlere böl' }).click();
  const dlg = page.getByRole('dialog', { name: 'Ödeme planı' });
  await dlg.getByLabel('Taksit sayısı').fill('3');
  await dlg.getByRole('button', { name: 'Aylık eşit böl' }).click();
  await expect(dlg.getByLabel('3. taksit tutarı')).toHaveValue('3.000,00');
  await dlg.getByRole('button', { name: 'Ödeme planını kaydet' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(`Taksit 1/3.*${name}|${name}.*Taksit 1/3`) })).toBeVisible();
  await page.getByRole('row', { name: new RegExp(name) }).first().getByRole('button', { name: 'Ödeme planı' }).click();
  await page.getByRole('dialog', { name: 'Ödeme planı' }).getByRole('button', { name: /Planı kaldır/ }).click();
  await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(1);
});
