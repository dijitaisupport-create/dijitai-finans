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

test('filtre satırında girdiler aynı hizada (açıklama metni girdiyi yukarı itmez); kasa defterinde bugün ve bu ay bandı', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kasa-defteri');
  await expect(page.getByRole('heading', { level: 1, name: 'Kasa defteri' })).toBeVisible();
  const tops = await page.locator('.dj-filters .dj-field').evaluateAll((els) => els.map((e) => (e.querySelector('input, select') as HTMLElement).getBoundingClientRect()));
  // Aynı satırdaki alanların girdileri aynı yükseklikte başlar
  const rows = new Map<number, number[]>();
  for (const r of tops) {
    const k = Math.round(r.top / 40);
    rows.set(k, [...(rows.get(k) ?? []), r.top]);
  }
  for (const ys of rows.values()) expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(1);
  const band = page.getByRole('region', { name: 'Bugün ve bu ay özeti' });
  await expect(band.getByRole('heading', { name: /^Bugün/ })).toBeVisible();
  await expect(band.getByRole('heading', { name: /^Bu ay/ })).toBeVisible();
  await expect(band.getByText('Masraf').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('kasa-defteri-bant', page);
});

test('personel: şubelere göre kişi sayısı, resmî/elden maaş, SGK ve toplam maliyet; maaş formunda elden kısım', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/personel');
  const card = page.getByRole('heading', { name: 'Şubelere göre' });
  await expect(card).toBeVisible();
  for (const h of ['Resmî', 'Elden', 'SGK ve vergi', 'Toplam maliyet']) await expect(page.getByRole('columnheader', { name: h, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Kartı düzenle' }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByLabel(/Elden ödenen kısım/)).toBeVisible();
  await expect(dlg.getByLabel(/Aylık SGK ve vergi maliyeti/)).toBeVisible();
  await dlg.getByRole('button', { name: 'Pencereyi kapat' }).click();
  await noHorizontalOverflow(page);
  await shots('personel-subeler', page);
});

test('cari: bu ay alınan/ödenen ve faturalar bölümü; hareket formunda fatura ve irsaliye no', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/cariler');
  await page.locator('table a[href^="/cariler/"]').first().click();
  await expect(page.getByRole('heading', { name: 'Faturalar', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cari ekstresi' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('cari-detay', page);
  await page.goto('/hareketler/yeni');
  await page.getByLabel('İşlem türü').selectOption('COST_ACCRUED').catch(async () => { await page.getByRole('radio', { name: /Vadeli maliyet|Vadeli alış/ }).first().check(); });
  await expect(page.getByLabel(/İrsaliye no/)).toBeVisible();
  await expect(page.getByLabel(/Fatura no/)).toBeVisible();
});

test('uygulama olarak eklenebilir: manifest ve simgeler', async ({ page }) => {
  const r = await page.request.get('/manifest.webmanifest');
  expect(r.status()).toBe(200);
  const m = await r.json();
  expect(m).toMatchObject({ short_name: 'Dijitai Finans', display: 'standalone', start_url: '/' });
  for (const i of m.icons as { src: string }[]) expect((await page.request.get(i.src)).status()).toBe(200);
  await page.goto('/giris');
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#15182F');
});
