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
// Sentetik, içeriği anlamsız küçük PDF (yalnız imza denetimi için)
const pdf = (tag: string) => Buffer.from(`%PDF-1.4\n% sentetik e2e ${tag} ${Date.now()}\n%%EOF\n`);

test('eksik belgeler: kayda dekont eklenir, listeden çıkar, gerekçeyle kaldırılır', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/belgeler');
  await expect(page.getByRole('heading', { level: 1, name: 'Eksik belgeler' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('eksik-belgeler', page);
  const first = page.getByRole('link', { name: 'Belge ekle' }).first();
  await expect(first).toBeVisible();
  const href = (await first.getAttribute('href'))!;
  await first.click();
  await page.waitForURL(new RegExp(href));

  await expect(page.getByText('Bu kayda bağlı belge yok')).toBeVisible();
  await page.getByLabel('Dosya', { exact: true }).setInputFiles({ name: 'dekont kasım.pdf', mimeType: 'application/pdf', buffer: pdf('a') });
  await page.getByRole('button', { name: 'Belgeyi ekle' }).click();
  await expect(page.getByRole('link', { name: 'dekont kasım.pdf' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('hareket-belge', page);

  // İndirme bağlantısı dosyayı ek olarak verir
  const res = await page.request.get(`/api${(await page.getByRole('link', { name: 'dekont kasım.pdf' }).getAttribute('href'))!.replace(/^\/api/, '')}`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-disposition']).toContain('attachment');

  // Belgelenen kayıt eksik listesinden çıkar
  await page.goto('/belgeler');
  await expect(page.locator(`a[href="${href}"]`)).toHaveCount(0);

  // Kaldırınca kayıt yeniden eksik sayılır
  await page.goto(href);
  await page.getByRole('button', { name: 'dekont kasım.pdf belgesini kaldır' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Kaldırma gerekçesi').fill('Yanlış kayda eklendi (e2e)');
  await dlg.getByRole('button', { name: 'Belgeyi kaldır' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByText(/Kaldırılan belgeler \(\d+\)/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'dekont kasım.pdf' })).toHaveCount(0);
});

test('belge izni olmayan finans çalışanı belgeleri göremez, API reddeder; patron eksik listeye erişemez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/belgeler');
  const link = page.getByRole('link', { name: 'Belge ekle' }).first();
  if (await link.count()) {
    const href = (await link.getAttribute('href'))!;
    await page.goto(href);
    await expect(page.getByText('“Belgeler” izni gerekir', { exact: false })).toBeVisible();
    const id = href.split('/').pop();
    const r = await page.request.get(`/api/belgeler?journalId=${id}`);
    expect(r.status()).toBe(403);
  }
  // Sayfa içi yönlendirme sürerken yeni girişe geçmek gezintiyi iptal edebiliyor (ERR_ABORTED); önce boş sayfaya çık
  await page.goto('about:blank');
  await page.context().clearCookies();
  await login(page, 'patron');
  const r2 = await page.request.get('/api/belgeler/eksik');
  expect(r2.status()).toBe(403);
  expect(await r2.text()).not.toMatch(/journalId|memo/);
});
