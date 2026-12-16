import { expect, Page, test } from '@playwright/test';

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

test('Dijitai AI: analiz çalışır, özet 3–5 öncelik gösterir, bulgu takibi kaydedilir, asistan kaynak ve güncellikle yanıtlar', async ({ page }) => {
  test.setTimeout(90_000);
  await login(page, 'yonetici');
  await page.goto('/ai');
  await expect(page.getByRole('heading', { level: 1, name: 'Günlük yönetici özeti' })).toBeVisible();
  await page.getByRole('button', { name: 'Analizi şimdi çalıştır' }).first().click();
  await expect(page.getByText(/Analiz tamamlandı/)).toBeVisible({ timeout: 30_000 });
  const prio = page.locator('.dj-brief-list > li');
  await expect(prio.first()).toBeVisible();
  const n = await prio.count();
  expect(n).toBeGreaterThanOrEqual(3);
  expect(n).toBeLessThanOrEqual(5);
  await expect(prio.first().getByText('Neden:')).toBeVisible();
  await expect(prio.first().getByText('Önerilen adım:')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('ai-ozet', page);

  // Bulgu takibi: durum değişir, geçmişe yazılır; finansal kayıt oluşmaz uyarısı görünür
  await page.getByRole('navigation', { name: /Dijitai AI bölümleri/ }).getByRole('link', { name: 'Finansal bulgular' }).click();
  await page.waitForURL(/\/ai\/bulgular$/);
  await page.getByRole('button', { name: /^Ayrıntı ve işlem/ }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByText('Nasıl bulundu')).toBeVisible();
  await expect(dlg.getByText(/hiçbir finansal kayıt oluşturulmaz/)).toBeVisible();
  await dlg.getByLabel('Durum').selectOption('REVIEWING');
  await dlg.getByLabel(/^Not/).fill('E2E: inceleniyor');
  await dlg.getByRole('button', { name: 'Takibi kaydet' }).click();
  await expect(dlg.getByText('Kaydedildi')).toBeVisible();
  await expect(dlg.getByText(/E2E: inceleniyor/).first()).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/ai/asistan');
  await page.getByRole('button', { name: 'Bu hafta hangi ödemeler var?' }).click();
  await expect(page.getByText('Soru: “Bu hafta hangi ödemeler var?”')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Kapsam', { exact: true })).toBeVisible();
  await expect(page.getByText('Güncellik', { exact: true })).toBeVisible();
  await noHorizontalOverflow(page);

  await page.goto('/ai/kontrol');
  await expect(page.getByText('Kapalı (yalnız kurala dayalı)').first()).toBeVisible();
  await noHorizontalOverflow(page);
});

test('Dijitai AI yetkisi: finans çalışanı kontrol merkezini görmez; patron AI ekranına giremez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/ai');
  await expect(page.getByRole('heading', { level: 1, name: 'Günlük yönetici özeti' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'AI kontrol merkezi' })).toHaveCount(0);
  await page.goto('/ai/kontrol');
  await expect(page.getByText(/yetki|izin/i).first()).toBeVisible();

  await page.context().clearCookies();
  await login(page, 'patron');
  await page.goto('/ai/bulgular');
  await page.waitForURL(/\/ozet$/);
  const r = await page.request.get('/api/ai/bulgular');
  expect(r.status()).toBe(403);
});
