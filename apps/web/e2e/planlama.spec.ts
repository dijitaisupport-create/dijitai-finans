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

test('panel ve finansal takvim: gerçekleşen/beklenen ayrımı, gün-hafta-ay görünümü, kapanış bakiyesi', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page.getByRole('heading', { name: 'Gerçekleşen ve beklenen' })).toBeVisible();
  await expect(page.getByText('Tahmini ay sonu nakit').first()).toBeVisible();
  await page.goto('/finansal-takvim');
  await expect(page.getByRole('heading', { level: 1, name: 'Finansal takvim' })).toBeVisible();
  await expect(page.getByText(/Nakit açığı riski|Görünür dönemde nakit açığı beklenmiyor/).first()).toBeVisible();
  for (const v of ['Gün', 'Hafta', 'Ay']) {
    await page.getByRole('button', { name: v, exact: true }).click();
    await expect(page.getByRole('heading', { name: `${v} görünümü` })).toBeVisible();
  }
  await noHorizontalOverflow(page);
  await shots('finansal-takvim', page);
});

test('başa baş ve gelişmiş karşılaştırma: eksik maliyette kesin sonuç yok, dönem seçenekleri çalışır', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/basabas');
  await expect(page.getByRole('heading', { level: 1, name: 'Başa baş noktası' })).toBeVisible();
  await expect(page.getByText('Önerilen günlük satış hedefi')).toBeVisible();
  await page.getByRole('button', { name: 'Şube', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Şubelere göre' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('basabas', page);

  await page.goto('/karsilastirma/gelismis');
  await expect(page.getByRole('heading', { level: 1, name: 'Gelişmiş karşılaştırma' })).toBeVisible();
  for (const p of ['Dün', 'Son 3 ay', 'Geçen yıl aynı dönem', 'Bu ay']) {
    await page.getByLabel('Dönem').selectOption({ label: p });
    await expect(page.getByRole('row', { name: /^Toplam/ })).toBeVisible();
  }
  await page.getByLabel('Yan yana', { exact: true }).selectOption('branch');
  await expect(page.getByRole('heading', { name: 'Şubeler yan yana' })).toBeVisible();
  await page.getByLabel('Dönem').selectOption('custom');
  await expect(page.getByLabel('Başlangıç')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('karsilastirma-gelismis', page);
});

test('senaryo: hesaplama gerçek kayıt oluşturmaz, karşılaştırma tablosu görünür', async ({ page }) => {
  await login(page, 'yonetici');
  const before = await page.request.get('/api/hareketler?limit=1').then((r) => r.json());
  await page.goto('/senaryolar');
  await expect(page.getByRole('heading', { level: 1, name: 'Senaryo simülasyonu' })).toBeVisible();
  await page.getByLabel('Senaryo adı').fill(`E2E kira ${Date.now() % 10000}`);
  await page.getByLabel('Kira artışı (%)').fill('25');
  await page.getByLabel('Satış adedi değişimi (%)').fill('-10');
  await page.getByRole('button', { name: 'Kaydetmeden hesapla' }).click();
  await expect(page.getByRole('heading', { name: 'Karşılaştırma (12 ay)' })).toBeVisible();
  await expect(page.getByRole('table').last().getByRole('row')).toHaveCount(3);
  const after = await page.request.get('/api/hareketler?limit=1').then((r) => r.json());
  expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  await noHorizontalOverflow(page);
  await shots('senaryolar', page);
});

test('ortaklar: yönetici sermaye girer, finans çalışanı göremez', async ({ page, browser }) => {
  await login(page, 'yonetici');
  await page.goto('/ortaklar');
  await expect(page.getByRole('heading', { level: 1, name: 'Ortaklar ve sermaye' })).toBeVisible();
  const name = `E2E Ortak ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'Ortak ekle' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Ortak adı').fill(name);
  await dlg.getByRole('button', { name: 'Ortağı kaydet' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Hareketler' }).click();
  const pd = page.getByRole('dialog', { name });
  await pd.getByLabel('Tutar (₺)').fill('15000');
  const acc = pd.getByLabel('Kasa veya banka hesabı');
  await acc.selectOption({ index: 1 });
  await pd.getByRole('button', { name: 'Hareketi kaydet' }).click();
  await expect(pd.getByText('15.000,00').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await noHorizontalOverflow(page);
  await shots('ortaklar', page);

  const ctx = await browser.newContext();
  const p2 = await ctx.newPage();
  await login(p2, 'finans2');
  await p2.goto('/ortaklar');
  await expect(p2.getByText('Bu bölüm ayrı izin ister')).toBeVisible();
  expect((await p2.request.get('/api/ortaklar')).status()).toBe(403);
  await ctx.close();
});

test('bütçe: yıllık görünüm ve şube seçimi', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/butce');
  await page.getByRole('button', { name: 'Yıllık', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Aylara göre' })).toBeVisible();
  await expect(page.getByRole('row', { name: /^Yıl/ })).toBeVisible();
  await page.getByRole('button', { name: 'Yıllık bütçe gir' }).click();
  await expect(page.getByRole('dialog').getByLabel('Tutar türü')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Aylık', exact: true }).click();
  const branch = page.getByLabel('Şube', { exact: true });
  if (await branch.count()) {
    await branch.selectOption({ index: 1 });
    await expect(page.getByLabel('Net satış bütçesi')).toBeVisible();
  }
  await expect(page.getByRole('columnheader', { name: 'Ay sonu beklenen' }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('butce-yillik', page);
});

test('patron özeti planlama bölümü: yalnız toplamlar, ayrıntılar talep edilince', async ({ page }) => {
  let body = '';
  page.on('response', async (r) => { if (r.url().includes('/api/ozet/plan')) body = await r.text(); });
  await login(page, 'patron');
  await expect(page).toHaveURL(/\/ozet$/);
  await expect(page.getByRole('heading', { name: 'Bu ay ve önümüzdeki günler' })).toBeVisible();
  await expect(page.getByText('Tahmini ay sonu nakit')).toBeVisible();
  await expect(page.getByText('Önümüzdeki 30 gün (türe göre)')).toBeHidden();
  await page.getByText('Planlama ayrıntıları: takvim, hedefler ve şubeler').click();
  await expect(page.getByText('Önümüzdeki 30 gün (türe göre)')).toBeVisible();
  expect(body).not.toBe('');
  for (const k of ['"SALARY"', '"SGK"', '"memo"', '"category"', '"counterparty', '"iban', '"partner']) expect(body).not.toContain(k);
  expect((await page.request.get('/api/planlama/durum')).status()).toBe(403);
  expect((await page.request.get('/api/ortaklar')).status()).toBe(403);
  await noHorizontalOverflow(page);
  await shots('ozet-plan', page);
});
