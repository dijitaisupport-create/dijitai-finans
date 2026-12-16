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

test('gün sonu: şube kartları, kasa sayımı ekrandan girilir ve kart durumu güncellenir', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page.locator('a[href="/gun-sonu"]').first()).toBeAttached();
  await page.goto('/gun-sonu');
  await expect(page.getByRole('heading', { level: 1, name: 'Gün sonu' })).toBeVisible();
  await expect(page.getByText('Sayımı girilmemiş kasa')).toBeVisible();
  const day = page.getByLabel('Gün', { exact: true });
  await expect(page.getByRole('button', { name: 'Sonraki gün' })).toBeDisabled();
  // Hareketli bir gün bulmak için geriye git
  const today = await day.inputValue();
  await page.getByRole('button', { name: 'Önceki gün' }).click();
  await expect(day).not.toHaveValue(today);
  await expect(page.getByText('Bekleyen POS').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('gun-sonu', page);

  for (let i = 0; i < 10 && !(await page.getByRole('button', { name: 'Kasayı say' }).count()); i++) {
    const before = await day.inputValue();
    await page.getByRole('button', { name: 'Önceki gün' }).click();
    await expect(day).not.toHaveValue(before);
    await expect(page.getByText('Sayımı girilmemiş kasa')).toBeVisible();
  }
  const btns = page.getByRole('button', { name: 'Kasayı say' });
  const n = await btns.count();
  expect(n).toBeGreaterThan(0);
  const selected = await day.inputValue();
  const expected = (await btns.first().locator('xpath=ancestor::li[1]').locator('dt:text-is("Beklenen") + dd').innerText()).replace(/[^\d,-]/g, '');
  await btns.first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByLabel('Sayım tarihi')).toHaveValue(selected);
  await dlg.getByLabel('Sayılan nakit').fill(expected);
  await dlg.getByRole('button', { name: 'Sayımı kaydet' }).click();
  await expect(dlg.getByText('Kasa tuttu')).toBeVisible();
  await dlg.getByRole('button', { name: 'Kapat', exact: true }).last().click();
  await expect(page.getByRole('button', { name: 'Kasayı say' })).toHaveCount(n - 1);
  await expect(page.getByText('Sayıldı').first()).toBeVisible();
});

test('gün sonu: POS geçiş penceresi seçilen günle açılır; finans2 yalnız kendi işletmelerini görür; patron erişemez', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/gun-sonu');
  await expect(page.getByText('Sayımı girilmemiş kasa')).toBeVisible();
  const pos = page.getByRole('button', { name: 'Banka geçişini kaydet' });
  if (await pos.count()) {
    const selected = await page.getByLabel('Gün', { exact: true }).inputValue();
    await pos.first().click();
    await expect(page.getByRole('dialog').getByLabel('Geçiş tarihi')).toHaveValue(selected);
    await page.getByRole('dialog').getByRole('button', { name: 'Vazgeç' }).click();
  }
  await page.context().clearCookies();
  await login(page, 'finans2');
  const r = await page.request.get('/api/gun-sonu');
  expect(r.status()).toBe(200);
  const body = await r.json();
  const allowed = new Set(body.groups.map((g: { businessName: string }) => g.businessName));
  expect(allowed.size).toBeLessThanOrEqual(2);
  await page.context().clearCookies();
  await login(page, 'patron');
  const o = await page.request.get('/api/gun-sonu');
  expect(o.status()).toBe(403);
});

test('kasa sayım farkı onay bekler; yetkili kişi Kontrol ve mutabakat ekranından gerekçeyle onaylar', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/gun-sonu');
  await expect(page.getByText('Sayımı girilmemiş kasa')).toBeVisible();
  const day = page.getByLabel('Gün', { exact: true });
  // Beklenen tutarı 10 TL'den büyük, sayılmamış bir kasa bul (yeni sentetik şubelerin boş kasaları fark üretemez)
  let li: ReturnType<typeof page.locator> | null = null;
  let expected = 0;
  for (let i = 0; i < 30 && !li; i++) {
    const items = page.locator('li').filter({ has: page.getByRole('button', { name: 'Kasayı say' }) });
    for (let k = 0; k < (await items.count()); k++) {
      const cand = items.nth(k);
      if (!(await cand.locator('dt:text-is("Beklenen")').count())) continue;
      const v = Number((await cand.locator('dt:text-is("Beklenen") + dd').innerText()).replace(/[^\d,-]/g, '').replace(',', '.'));
      if (v > 10) { li = cand; expected = v; break; }
    }
    if (li) break;
    const before = await day.inputValue();
    await page.getByRole('button', { name: 'Önceki gün' }).click();
    await expect(day).not.toHaveValue(before);
    await expect(page.getByText('Sayımı girilmemiş kasa')).toBeVisible();
  }
  if (!li) throw new Error('Sayılacak, beklenen tutarı olan kasa bulunamadı');
  const btn = li.getByRole('button', { name: 'Kasayı say' });
  const account = (await li.locator('.dj-dayend-name').innerText()).trim();
  await btn.click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Sayılan nakit').fill(String(Math.max(0, expected - 10)).replace('.', ','));
  await dlg.getByRole('button', { name: 'Sayımı kaydet' }).click();
  await expect(dlg.getByText(/Sayım farkı/)).toBeVisible();
  await expect(dlg.getByText(/Fark henüz deftere yazılmadı/)).toBeVisible();
  await dlg.getByRole('button', { name: 'Kapat', exact: true }).last().click();

  await page.goto('/mutabakat');
  const row = page.locator('tr', { hasText: 'Onay bekliyor' }).filter({ has: page.getByRole('button', { name: 'Farkı onayla' }) }).first();
  await expect(row).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('mutabakat-sayim-farki', page);
  await row.getByRole('button', { name: 'Farkı onayla' }).click();
  await expect(dlg.getByText('Onaylanınca ne olur?')).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Farkı onayla' })).toBeDisabled();
  await dlg.getByLabel('Gerekçe').fill(`E2E sayım tekrarlandı (${account})`);
  await dlg.getByRole('button', { name: 'Farkı onayla' }).click();
  await expect(page.locator('tr', { hasText: `E2E sayım tekrarlandı (${account})` }).getByText('Onaylandı, deftere yazıldı')).toBeVisible();
});
