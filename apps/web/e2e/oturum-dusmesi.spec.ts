import { test, expect } from '@playwright/test';

// Uzun süre açılmayan ana ekran uygulaması: çerez yok/oturum düşmüş → hata kutusu değil giriş ekranı
test.describe('Oturum düşünce giriş ekranına dönüş', () => {
  test('merkez ekranı oturumsuz açılınca /giris', async ({ page }) => {
    await page.context().clearCookies();
    await page.goto('/kontrol-ayarlari');
    await expect(page).toHaveURL(/\/giris(\?|$)/);
    await expect(page.getByText('Oturum gerekli')).toHaveCount(0);
  });
  test('patron özeti oturumsuz açılınca /giris', async ({ page }) => {
    await page.context().clearCookies();
    await page.goto('/ozet');
    await expect(page).toHaveURL(/\/giris(\?|$)/);
  });
  test('şube paneli oturumsuz açılınca /sube/giris', async ({ page }) => {
    await page.context().clearCookies();
    await page.goto('/sube');
    await expect(page).toHaveURL(/\/sube\/giris/);
  });
});
