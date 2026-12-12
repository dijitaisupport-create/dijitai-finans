import { expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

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

test('krediler: yeni kredi eşit taksitle eklenir, ilk taksit ödenir', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/krediler');
  await expect(page.getByRole('heading', { level: 1, name: 'Krediler' })).toBeVisible();
  const name = `E2E kredi ${randomUUID().slice(0, 6)}`;
  await page.getByRole('button', { name: 'Kredi ekle' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('İşletme').selectOption({ index: 1 });
  await dlg.getByLabel('Kredi adı').fill(name);
  await dlg.getByLabel('Banka / kredi veren').fill('Örnek Banka (sentetik)');
  await dlg.getByLabel('Kredi tutarı (anapara)').fill('120000');
  await dlg.getByLabel('Paranın girdiği hesap').selectOption({ index: 1 });
  await dlg.getByLabel('Taksit sayısı').fill('12');
  await dlg.getByLabel('Taksit başına faiz').fill('1500');
  await dlg.getByRole('button', { name: 'Eşit taksit oluştur' }).click();
  await expect(dlg.getByText('Anapara toplamı tutuyor')).toBeVisible();
  await noHorizontalOverflow(page);
  await dlg.getByRole('button', { name: 'Krediyi kaydet' }).click();
  await expect(dlg).toBeHidden();

  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('120.000,00');
  await shots('krediler', page);
  await row.getByRole('button', { name: 'Taksitleri aç' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('button', { name: '1. taksiti öde', exact: true }).click();
  await d.getByLabel('Ödenen hesap').selectOption({ index: 1 });
  await d.getByRole('button', { name: 'Taksit ödemesini kaydet' }).click();
  await expect(d.getByRole('button', { name: '1. taksiti öde', exact: true })).toHaveCount(0);
  await expect(d.getByText(/Ödendi/)).toHaveCount(1);
  await noHorizontalOverflow(page);
  await shots('kredi-taksit', page);
  await d.press('Escape');
  await expect(row).toContainText('110.000,00');
});
