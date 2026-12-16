import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const PW = 'Kurulum-Deneme-2026';

/** Her çalıştırmada yeni, boş bir sentetik müşteri (yalnız yerel *_dev veritabanı) */
function emptyTenant(): string {
  const api = path.resolve(__dirname, '../../api');
  return execFileSync('npx', ['tsx', '--env-file=.env', 'src/scripts/e2e-empty-tenant.ts'], { cwd: api, env: { ...process.env, E2E_PASSWORD: PW }, shell: process.platform === 'win32' }).toString().trim();
}

test('kurulum rehberi: boş müşteri adımları sırayla tamamlar, panel gerçek veriyi gösterir', async ({ page }) => {
  const email = emptyTenant();
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(email);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/panel$/);
  // Yeni müşteri: eksik gösterge kartları yerine başlangıç kartı ve sıradaki adım
  await expect(page.getByRole('heading', { name: 'Kuruluma başlayın' })).toBeVisible();
  await expect(page.locator('.dj-kpi')).toHaveCount(0);
  await expect(page.getByText('Sıradaki adım', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Kuruluma devam et' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Kurulum rehberi' })).toBeVisible();
  await expect(page.getByText('1 / 9 adım tamamlandı')).toBeVisible();

  const s1 = page.locator('#adim-1');
  await s1.getByLabel('İşletme adı').fill('Deneme Kafe İşletmesi');
  await s1.getByLabel('Kısa ad').fill('Deneme Kafe');
  await s1.getByRole('button', { name: 'İşletmeyi ekle' }).click();
  await expect(s1.getByText('Tamam · 1 işletme')).toBeVisible();

  const s4 = page.locator('#adim-4');
  await s4.getByLabel('İşletme', { exact: true }).selectOption({ label: 'Deneme Kafe İşletmesi' });
  await s4.getByLabel('Hesap türü').selectOption('CASH');
  await s4.getByLabel('Hesap adı').fill('Kafe kasası');
  await s4.getByRole('button', { name: 'Hesabı ekle' }).click();
  await expect(s4.getByText('Tamam · 1 hesap')).toBeVisible();

  const s5 = page.locator('#adim-5');
  await s5.getByLabel('Hesap', { exact: true }).selectOption({ label: 'Kafe kasası (Deneme Kafe)' });
  await s5.getByLabel('Tutar').fill('1.500,00');
  await s5.getByRole('button', { name: 'Açılış bakiyesini kaydet' }).click();
  // Önce vazgeç: kayıt oluşmaz, girilen değer korunur
  await expect(page.getByRole('dialog')).toContainText('1.500,00 ₺');
  await page.getByRole('dialog').getByRole('button', { name: 'Vazgeç' }).click();
  await expect(s5.getByText('Yapılacak')).toBeVisible();
  await expect(s5.getByLabel('Tutar')).toHaveValue('1.500,00');
  await s5.getByRole('button', { name: 'Açılış bakiyesini kaydet' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Açılış bakiyesini kaydet' }).click();
  await expect(s5.getByText('Tamam · 1 açılış kaydı')).toBeVisible();

  const s8 = page.locator('#adim-8');
  await s8.getByLabel('İşletme', { exact: true }).selectOption({ label: 'Deneme Kafe İşletmesi' });
  await s8.getByLabel('Veri türü').selectOption('COSTS');
  await s8.getByLabel('Kaynak adı').fill('Luca');
  await s8.getByLabel('Bu güne kadar eksiksiz').fill('2026-11-30');
  await s8.getByRole('button', { name: 'Beyanı kaydet' }).click();
  await expect(s8.getByRole('cell', { name: 'Luca' })).toBeVisible();

  // Gelecek tarihli beyan reddedilir, hata kart içinde görünür
  await s8.getByLabel('İşletme', { exact: true }).selectOption({ label: 'Deneme Kafe İşletmesi' });
  await s8.getByLabel('Veri türü').selectOption('SALES');
  await s8.getByLabel('Kaynak adı').fill('Genresman');
  await s8.getByLabel('Bu güne kadar eksiksiz').fill('2099-01-01');
  await s8.getByRole('button', { name: 'Beyanı kaydet' }).click();
  await expect(s8.getByText('Kaydedilemedi')).toBeVisible();

  await expect(page.getByText('5 / 9 adım tamamlandı')).toBeVisible();
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw).toBeLessThanOrEqual(r.w + 1);
  await page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-kurulum.png`, fullPage: true });

  await page.getByRole('link', { name: 'Panele git' }).click();
  await page.waitForURL(/\/panel$/);
  await expect(page.getByRole('heading', { name: 'Kuruluma başlayın' })).toHaveCount(0);
  await expect(page.locator('.dj-kpi', { hasText: 'Kullanılabilir' }).first()).toContainText('1.500,00');
});
