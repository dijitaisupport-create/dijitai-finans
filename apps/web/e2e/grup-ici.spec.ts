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

test('grup içi: bankada ayrı görünen virman önerilir, açıklamayla eşleştirilir ve listeden çıkar', async ({ page }) => {
  await login(page, 'yonetici');
  const meta = await (await page.request.get('/api/meta')).json();
  const accs = (await (await page.request.get('/api/hesaplar')).json()).accounts as { id: string; businessId: string; kind: string }[];
  const [a, b] = meta.businesses as { id: string; shortName: string }[];
  const bankA = accs.find((x) => x.businessId === a.id && x.kind === 'BANK')!.id;
  const bankB = accs.find((x) => x.businessId === b.id && x.kind === 'BANK')!.id;
  const act = (meta.activities as { id: string }[])[0].id;
  // Her çalıştırmada benzersiz tutar
  const amount = (5000 + Math.floor(Math.random() * 4000) + Math.floor(Math.random() * 100) / 100).toFixed(2);
  const shown = Number(amount).toLocaleString('tr-TR', { minimumFractionDigits: 2 });
  const d = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const post = (body: object) => page.request.post('/api/hareketler', { data: { idempotencyKey: crypto.randomUUID(), ...body } });
  expect((await post({ type: 'EXPENSE_PAID', businessId: a.id, date: d, amount, accountId: bankA, category: 'Temizlik', memo: `Virman ${b.shortName}` })).status()).toBe(201);
  expect((await post({ type: 'CASH_SALE', businessId: b.id, activityId: act, date: d, amount, accountId: bankB })).status()).toBe(201);

  // Menüde "Ay sonu" altında sekme olarak
  await page.goto('/mutabakat');
  await page.getByRole('navigation', { name: 'Ay sonu bölümleri' }).getByRole('link', { name: 'Grup içi işlemler' }).click();
  await page.waitForURL(/\/grup-ici$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Grup içi işlemler' })).toBeVisible();
  const item = page.locator('.dj-interco-list > li').filter({ hasText: shown });
  await expect(item).toHaveCount(1);
  await expect(item.getByText('Güçlü öneri')).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('grup-ici', page);

  await item.getByRole('button', { name: 'Eşleştir' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByRole('button', { name: 'Transfer olarak eşleştir' })).toBeDisabled();
  await dlg.getByLabel('Açıklama').fill('E2E fon aktarımı');
  await dlg.getByRole('button', { name: 'Transfer olarak eşleştir' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('.dj-interco-list > li').filter({ hasText: shown })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Grup içi cari bakiyeleri' })).toBeVisible();
});

test('grup içi: onay izni olmayan finans çalışanı eşleştiremez; patron erişemez', async ({ page }) => {
  await login(page, 'finans2');
  await page.goto('/grup-ici');
  await expect(page.getByRole('heading', { level: 1, name: 'Grup içi işlemler' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Grup içi cari bakiyeleri' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Eşleştir' })).toHaveCount(0);
  await page.context().clearCookies();
  await login(page, 'patron');
  expect((await page.request.get('/api/grup-ici')).status()).toBe(403);
});
