import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const INFORMAL = 'OP-03 Belgesiz Kasa (belgesiz)';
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
const tlNum = (s: string) => Number(s.replace(/[^\d,-]/g, '').replace(',', '.'));

test('kasa defteri: belgesiz kasada gelen/çıkan, elden nakit çıkışı, geçen ayla karşılaştırma ve günlük giriş', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page.locator('a[href="/kasa-defteri"]').first()).toBeAttached();
  await page.goto('/kasa-defteri');
  await expect(page.getByRole('heading', { level: 1, name: 'Kasa defteri' })).toBeVisible();
  await page.getByLabel('Kasa', { exact: true }).selectOption({ label: INFORMAL });
  await expect(page.locator('p.muted').getByText('Belgesiz kasa').first()).toBeVisible();
  await expect(page.getByText('Şu an kasada').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bu ay ve geçen ay' })).toBeVisible();
  const inCard = page.locator('.dj-card', { has: page.getByRole('heading', { name: 'Gelen para: nereden geldi' }) });
  await expect(inCard.getByText('Otopark günlük hasılat').first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Elden nakit çıkışı', exact: true })).toBeVisible();
  await expect(page.getByRole('cell').getByText('Faturasız').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('kasa-defteri', page);

  // Günlük giriş: kasa seçili gelir, en sık kaynak önerilir
  await page.getByRole('link', { name: 'Günlük kasa girişi yap' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Günlük kasa girişi' })).toBeVisible();
  await expect(page.getByLabel('Kasa', { exact: true })).toHaveValue(/.+/);
  await expect(page.getByText('Belgesiz kasa: kayıtlar faturasız girilir')).toBeVisible();
  await expect(page.getByLabel('Kaynak 1')).not.toHaveValue('');
  await page.getByLabel('Tutar').first().fill('1234,50');
  await page.getByRole('button', { name: 'Masraf satırı ekle' }).click();
  await page.getByLabel('Masraf 1').selectOption({ label: 'Elektrik' });
  await page.getByLabel('Tutar').nth(1).fill('200');
  await expect(page.getByLabel('Faturasız / fişsiz')).toBeChecked();
  await page.getByLabel(/^Elden nakit çıkışı/).fill('500');
  const countedAlready = await page.getByText('Bu gün için sayım zaten girildi').count();
  if (!countedAlready) {
    const exp = await page.locator('dt:has-text("Beklenen kasa") + dd').innerText();
    await page.getByLabel('Kasada sayılan tutar').fill(String(tlNum(exp)).replace('.', ','));
    await expect(page.locator('dt:has-text("Sayım farkı") + dd')).toContainText('0,00');
  }
  await noHorizontalOverflow(page);
  await shots('kasa-gunluk-giris', page);
  await page.getByRole('button', { name: 'Günü kaydet' }).click();
  await expect(page.getByText('3 kayıt girildi')).toBeVisible();
  if (!countedAlready) await expect(page.getByText('incelemeye düştü')).toHaveCount(0);
  await page.getByRole('link', { name: 'Kasa defterini aç' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Kasa defteri' })).toBeVisible();
  await expect(page.getByText('Elektrik').first()).toBeVisible();
});

test('kasa defteri: izni olmayan finans çalışanı belgesiz kasayı göremez; patron yalnız toplamı görür', async ({ page }) => {
  await login(page, 'finans1');
  await page.goto('/kasa-defteri');
  await expect(page.getByRole('heading', { level: 1, name: 'Kasa defteri' })).toBeVisible();
  await expect(page.getByText('Şu an kasada').first()).toBeVisible();
  await expect(page.getByLabel('Kasa', { exact: true }).locator('option', { hasText: 'belgesiz' })).toHaveCount(0);
  expect((await page.request.get('/api/kasa-defteri?informal=1')).status()).toBe(403);
  await noHorizontalOverflow(page);
  await page.context().clearCookies();

  await login(page, 'patron');
  expect((await page.request.get('/api/kasa-defteri')).status()).toBe(403);
  expect((await page.request.post('/api/kasa-defteri/gunluk', { data: {} })).status()).toBe(403);
  await page.goto('/ozet');
  await expect(page.getByRole('heading', { name: 'Kasa: belgesiz kasalar ve elden nakit' })).toBeVisible();
  await expect(page.getByText('Elden nakit çıkışı (net)')).toBeVisible();
  await expect(page.getByText('OP-03')).toHaveCount(0);
  await noHorizontalOverflow(page);
  await shots('ozet-kasa', page);
});

test('firmasız nakit birimi: lunapark gibi bir yer eklenir, nakit gelir ve masraf girilir, carisi satır satır kalanla görünür', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/isletmeler');
  await expect(page.getByRole('heading', { level: 1, name: 'İşletme, şube ve faaliyetler' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Firma ekle' }).first()).toBeVisible();
  const name = `Lunapark ${test.info().project.name} ${Date.now().toString().slice(-6)}`;
  await page.getByRole('button', { name: 'Firmasız nakit birimi ekle' }).click();
  await page.getByLabel('Birim adı').fill(name);
  await page.getByRole('button', { name: 'Birimi kaydet' }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText(`${name} Kasası`);
  await noHorizontalOverflow(page);
  await shots('firmasiz-birim', page);
  await row.getByRole('link', { name: 'Günlük giriş' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Günlük kasa girişi' })).toBeVisible();
  // Yeni birimde kendi gelir kaynağı ve faaliyeti önerilir
  await expect(page.getByLabel('Kaynak 1').locator('option:checked')).toHaveText(`${name} hasılatı`);
  await expect(page.getByLabel('Faaliyet').locator('option:checked')).toHaveText(/^Lunapark/);
  await page.getByLabel('Tutar').first().fill('4000');
  await page.getByRole('button', { name: 'Masraf satırı ekle' }).click();
  await page.getByLabel('Masraf 1').selectOption({ label: 'Temizlik' });
  await page.getByLabel('Tutar').nth(1).fill('250');
  await page.getByLabel(/^Elden nakit çıkışı/).fill('3000');
  await page.getByRole('button', { name: 'Günü kaydet' }).click();
  await expect(page.getByText('3 kayıt girildi')).toBeVisible();
  await page.getByRole('link', { name: 'Kasa defterini aç' }).click();
  await expect(page.getByRole('heading', { name: 'Hareketler ve kalan (cari)' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Kalan' })).toBeVisible();
  await expect(page.getByRole('cell', { name: `${name} hasılatı` }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Elden nakit çıkışı', exact: true }).first()).toBeVisible();
  await expect(page.getByText(/^Devreden/)).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('firmasiz-birim-cari', page);
});
