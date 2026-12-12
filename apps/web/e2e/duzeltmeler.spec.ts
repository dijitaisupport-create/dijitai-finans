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

test('düzeltme geçmişi: ters kayıt gerekçesiyle listelenir, ilk kayda gidilir, kişiye göre süzülür', async ({ page }) => {
  await login(page, 'yonetici');
  const meta = await (await page.request.get('/api/meta')).json();
  const accs = (await (await page.request.get('/api/hesaplar')).json()).accounts as { id: string; businessId: string; kind: string }[];
  const biz = meta.businesses[0].id as string;
  const bank = accs.find((x) => x.businessId === biz && x.kind === 'BANK')!.id;
  const reason = `E2E düzeltme ${Math.random().toString(36).slice(2, 8)}`;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
  const j = await page.request.post('/api/hareketler', { data: { idempotencyKey: crypto.randomUUID(), type: 'EXPENSE_PAID', businessId: biz, date: today, amount: '321.45', accountId: bank, category: 'Temizlik' } });
  expect(j.status()).toBe(201);
  const id = (await j.json()).id;
  expect((await page.request.post(`/api/hareketler/${id}/ters-kayit`, { data: { reason } })).status()).toBe(201);

  await expect(page.locator('a[href="/duzeltmeler"]').first()).toBeAttached();
  await page.goto('/duzeltmeler');
  await expect(page.getByRole('heading', { level: 1, name: 'Düzeltme geçmişi' })).toBeVisible();
  const item = page.locator('.dj-interco-list > li').filter({ hasText: reason });
  await expect(item).toHaveCount(1);
  await noHorizontalOverflow(page);
  await shots('duzeltme-gecmisi', page);

  const select = page.getByLabel('Düzelten');
  const opts = await select.locator('option').allTextContents();
  expect(opts.length).toBeGreaterThan(1);
  await select.selectOption({ index: 1 });
  await expect(page.getByText('Düzeltme', { exact: true }).first()).toBeVisible();
  await select.selectOption({ index: 0 });
  await expect(page.locator('.dj-interco-list > li').filter({ hasText: reason })).toHaveCount(1);

  await page.locator('.dj-interco-list > li').filter({ hasText: reason }).getByRole('link', { name: 'İlk kaydı aç' }).click();
  await page.waitForURL(new RegExp(`/hareketler/${id}$`));
});

test('düzeltme geçmişi: patron erişemez', async ({ page }) => {
  await login(page, 'patron');
  expect((await page.request.get('/api/duzeltmeler')).status()).toBe(403);
});
