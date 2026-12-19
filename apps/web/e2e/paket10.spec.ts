import { expect, Page, test } from '@playwright/test';

/** Paket 10 uçtan uca (masaüstü + mobil): merkez yöneticisi Sistem durumu ekranında lisans ve kullanımı görür; patron göremez. */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';

async function noOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

test('lisans ve kullanım kartı; patron erişemez', async ({ page }) => {
  expect((await page.request.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  await page.goto('/sistem-durumu');
  await expect(page.getByRole('heading', { name: 'Lisans ve kullanım' })).toBeVisible();
  await expect(page.getByText('Plan tanımlanmamış (sınırsız)')).toBeVisible();
  await expect(page.getByRole('row', { name: /^Şube\b/ }).getByText('Sınırsız')).toBeVisible();
  await expect(page.getByRole('row', { name: /Etkin kullanıcı/ })).toBeVisible();
  await noOverflow(page);
  await page.request.post('/api/auth/cikis');
  expect((await page.request.post('/api/auth/giris', { data: { email: `patron@${SLUG}.test`, password: PW } })).status()).toBe(200);
  const r = await page.request.get('/api/kurulum/lisans');
  expect(r.status()).toBe(403);
  expect(await r.text()).not.toContain('maxBranches');
});

test('Paket 10.1: dosya alanı kartı yalnız sayı ve boyut gösterir; patron erişemez', async ({ page }) => {
  expect((await page.request.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  await page.goto('/sistem-durumu');
  await expect(page.getByRole('heading', { name: 'Dosya alanı' })).toBeVisible();
  await expect(page.getByText(/Lisansta sayılan .* · diskte /)).toBeVisible();
  await expect(page.getByRole('row', { name: /İzin ve rapor ekleri/ })).toBeVisible();
  await page.getByText('Dosyası saklanmayan akışlar').click();
  await expect(page.getByText(/e-Fatura XML dosyaları/)).toBeVisible();
  await noOverflow(page);
  await page.request.post('/api/auth/cikis');
  expect((await page.request.post('/api/auth/giris', { data: { email: `patron@${SLUG}.test`, password: PW } })).status()).toBe(200);
  expect((await page.request.get('/api/kurulum/depolama')).status()).toBe(403);
});
