import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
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

test('kasa defteri: tarih aralığı, geçen yıl karşılaştırması, rakamdan filtreli detay ve sayım farkları', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kasa-defteri');
  await expect(page.getByRole('heading', { level: 1, name: 'Kasa defteri' })).toBeVisible();
  // Bugün / Bu ay bandı korunur
  await expect(page.getByRole('heading', { name: /^Bugün ·/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Bu ay ·/ })).toBeVisible();

  await page.getByLabel('Dönem').selectOption('range');
  await page.getByLabel('Başlangıç').fill('2026-12-01');
  await page.getByLabel('Karşılaştır').selectOption('gecen-yil');
  await expect(page.getByRole('heading', { name: /^Seçilen dönem ·/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dönem karşılaştırması' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Geçen yıl/ }).first()).toBeVisible();
  await noHorizontalOverflow(page);

  // Rakamdan detaya: çıkan kalemine tıklayınca liste daralır, filtre etiketi görünür, kaldırılabilir
  await page.getByRole('button', { name: 'Çıkan: hareketleri göster' }).click();
  await expect(page.getByText(/Yalnız: Çıkan para/)).toBeVisible();
  await page.getByRole('button', { name: 'Filtreyi kaldır, tüm hareketleri göster' }).click();
  await expect(page.getByText(/Yalnız:/)).toHaveCount(0);

  await expect(page.getByRole('heading', { name: 'Masrafların kalemlere dağılımı' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kasa sayımları ve farklar' })).toBeVisible();
});

test('mobil + İşlem menüsü: her işlem tek ekrana gider', async ({ page }) => {
  test.skip(test.info().project.name !== 'mobil', 'Yalnız mobil üst çubukta');
  await login(page, 'yonetici');
  await page.goto('/panel');
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: /İşlem/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Ne kaydetmek istiyorsunuz?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('link')).toHaveCount(7);
  await dlg.getByRole('link', { name: /Gider kaydet/ }).click();
  await page.waitForURL(/\/hareketler\/yeni\?type=EXPENSE_PAID/);
  // Aynı sayfadayken başka tür seçilince form o türle açılır
  await page.getByRole('button', { name: /İşlem/ }).click();
  await page.getByRole('dialog').getByRole('link', { name: /Tahsilat kaydet/ }).click();
  await page.waitForURL(/type=COLLECTION/);
  await expect(page.getByText('Alacak kapanır, nakit girer', { exact: false }).first()).toBeVisible();
});
