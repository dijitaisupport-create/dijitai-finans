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

test('masraf kartları: takvim gerçek kayıtları gösterir, yeni kart eklenir ve faturası tek adımda kaydedilir', async ({ page }) => {
  await login(page, 'finans1');
  await page.goto('/masraf-kartlari');
  await expect(page.getByRole('heading', { level: 1, name: 'Masraf kartları ve faturalar' })).toBeVisible();
  // Sentetik veride bu ayın 10'unda girilen elektrik kaydı takvimde "Kaydedildi" görünür
  await expect(page.getByRole('row', { name: /Kafe Çarşı elektrik/ }).getByText('Kaydedildi')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('masraf-takvim', page);

  const name = `E2E internet ${randomUUID().slice(0, 6)}`;
  await page.getByRole('button', { name: 'Masraf kartı ekle' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Kart adı').fill(name);
  await dlg.getByLabel('Gider kalemi').selectOption({ label: 'İnternet ve telefon' });
  await dlg.getByLabel('Vade günü').fill('28');
  await dlg.getByLabel('Tahmini tutar').fill('850');
  await dlg.getByRole('button', { name: 'Kartı kaydet' }).click();
  await expect(dlg).toBeHidden();

  const row = page.getByRole('row', { name: new RegExp(name) }).first();
  await expect(row.getByText(/İleride|7 gün içinde|Vadesi geçti/)).toBeVisible();
  await row.getByRole('button', { name: 'Faturayı kaydet' }).click();
  const rec = page.getByRole('dialog');
  await rec.getByLabel('Faturadaki tutar (KDV hariç)').fill('912,30');
  await rec.getByLabel('Durum').selectOption('ACCRUED');
  await noHorizontalOverflow(page);
  await rec.getByRole('button', { name: 'Faturayı kaydet' }).click();
  await expect(rec).toBeHidden();
  const done = page.getByRole('row', { name: new RegExp(name) }).first();
  await expect(done.getByText('Kaydedildi')).toBeVisible();
  await expect(done).toContainText('912,30');
  await expect(done).toContainText('62,30'); // tahminden fark
  await shots('masraf-kayit', page);
});

test('masraf başlıkları ve kartlar sekmesi; faturalar firma/şubeye göre gruplu; başlık filtresi', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/masraf-kartlari');
  await expect(page.getByRole('columnheader', { name: 'Geçen dönem' })).toBeVisible();
  await expect(page.locator('tr.dj-row-section').first()).toBeVisible();
  await page.getByLabel('Başlık').selectOption('BILL');
  await expect(page.getByRole('row', { name: /Kafe Çarşı elektrik/ })).toBeVisible();
  await page.getByRole('button', { name: 'Masraf başlıkları' }).click();
  await expect(page.getByRole('heading', { name: 'Masraf başlıkları' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Toplam masraf/ })).toBeVisible();
  const head = page.getByRole('button', { name: /Faturalar \(elektrik/ });
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(/firma ve şubeye göre/).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('masraf-basliklari', page);
  await page.getByRole('button', { name: 'Kartlar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kartlar', exact: true })).toBeVisible();
});

test('gider kalemi listeden seçilir; patron masraf uçlarına erişemez', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/gider-kalemleri');
  await expect(page.getByRole('heading', { level: 1, name: 'Gider kalemleri ve gelir kaynakları' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Elektrik', exact: true })).toBeVisible();
  await noHorizontalOverflow(page);
  await page.context().clearCookies();
  await login(page, 'patron');
  expect((await page.request.get('/api/masraf-kartlari/takvim')).status()).toBe(403);
  expect((await page.request.get('/api/gider-kalemleri')).status()).toBe(403);
});
