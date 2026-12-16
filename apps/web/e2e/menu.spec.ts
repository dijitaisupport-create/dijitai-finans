import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: false });

async function login(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('yan menü: işe göre gruplar, ilgili sayfalar sekmede, ayarlar katlanır ve hatırlanır', async ({ page }) => {
  await login(page, 'yonetici');
  const menu = page.getByRole('navigation', { name: 'Ana menü' });
  const mobile = test.info().project.name === 'mobil';
  if (mobile) await page.getByRole('button', { name: 'Menü' }).click();
  for (const g of ['Özet', 'Para', 'Ödemeler ve faturalar', 'Kontrol', 'Ayarlar']) await expect(menu.getByRole('group', { name: g })).toBeAttached();
  // Ayarlar kapalı: görünen bağlantı sayısı az
  const ayarlar = menu.getByRole('button', { name: /Ayarlar/ });
  await expect(ayarlar).toHaveAttribute('aria-expanded', 'false');
  const visible = await menu.getByRole('link').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).length);
  expect(visible).toBeLessThanOrEqual(18); // Paket 07: Özet grubuna Finansal planlama eklendi
  await shots('menu', page);
  await ayarlar.click();
  await expect(ayarlar).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('link', { name: 'Kullanıcılar' })).toBeVisible();
  await page.reload();
  if (mobile) await page.getByRole('button', { name: 'Menü' }).click();
  await expect(menu.getByRole('button', { name: /Ayarlar/ })).toHaveAttribute('aria-expanded', 'true');

  // Raporlar tek bağlantı; sekmelerle gelişmiş karşılaştırmaya geçilir, menüde Raporlar seçili kalır
  await menu.getByRole('link', { name: 'Raporlar' }).click();
  await page.waitForURL(/\/karsilastirma$/);
  const tabs = page.getByRole('navigation', { name: 'Raporlar bölümleri' });
  await tabs.getByRole('link', { name: 'Gelişmiş karşılaştırma' }).click();
  await page.waitForURL(/\/karsilastirma\/gelismis$/);
  await expect(tabs.getByRole('link', { name: 'Gelişmiş karşılaştırma' })).toHaveAttribute('aria-current', 'page');
  if (mobile) await page.getByRole('button', { name: 'Menü' }).click();
  await expect(menu.getByRole('link', { name: 'Raporlar' })).toHaveAttribute('aria-current', 'page');
  // Bütçe Finansal planlama sekmelerinde
  await page.goto('/butce');
  await expect(page.getByRole('navigation', { name: 'Finansal planlama bölümleri' }).getByRole('link', { name: 'Bütçe' })).toHaveAttribute('aria-current', 'page');
  // Eski adresler çalışır
  await page.goto('/transferler');
  await expect(page.getByRole('navigation', { name: 'Banka ve kasa bölümleri' }).getByRole('link', { name: 'Para transferleri' })).toHaveAttribute('aria-current', 'page');
});

test('yan menü: finans çalışanı kullanıcılar ve patron önizlemesini görmez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/karsilastirma');
  await expect(page.getByRole('navigation', { name: 'Raporlar bölümleri' }).getByRole('link', { name: 'Patron Özeti önizleme' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Ana menü' }).getByRole('link', { name: 'Kullanıcılar' })).toHaveCount(0);
});
