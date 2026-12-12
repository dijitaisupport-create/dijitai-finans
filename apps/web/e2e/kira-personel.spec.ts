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

test('kiralar: yeni sözleşme eklenir, ay tahakkuk edilir, kısmi tahsilat açık alacağı gösterir', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kiralar');
  await expect(page.getByRole('heading', { level: 1, name: 'Kiralar' })).toBeVisible();
  // Sentetik veride kiracılar ve ödenen kira kartları görünür
  await expect(page.getByRole('row', { name: /Kiracı A \(sentetik\)/ }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('kiralar', page);

  const lessee = `E2E Kiracı ${randomUUID().slice(0, 6)}`;
  await page.getByRole('button', { name: 'Kira sözleşmesi ekle' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Taşınmaz').fill('E2E dükkân (sentetik)');
  await dlg.getByLabel('Kiracı', { exact: true }).fill(lessee);
  await dlg.getByLabel('Aylık kira (KDV hariç)').fill('30000');
  await dlg.getByLabel('Başlangıç tarihi').fill('2026-01-01');
  await dlg.getByRole('button', { name: 'Sözleşmeyi kaydet' }).click();
  await expect(dlg).toBeHidden();

  const row = page.getByRole('row', { name: new RegExp(lessee) }).first();
  await row.getByRole('button', { name: 'Tahakkuk ettir' }).click();
  await expect(row.getByRole('link', { name: /30\.000,00/ })).toBeVisible();
  await row.getByRole('button', { name: 'Tahsilat gir' }).click();
  const c = page.getByRole('dialog');
  await c.getByLabel('Tahsil edilen tutar').fill('18000');
  await c.getByLabel('Giren hesap').selectOption({ index: 1 });
  await c.getByRole('button', { name: 'Tahsilatı kaydet' }).click();
  await expect(c).toBeHidden();
  await expect(row.getByText('12.000,00 ₺', { exact: true })).toBeVisible();
  await expect(row.getByText(/Kısmi ödendi/)).toBeVisible();
});

test('personel: yönetici personel ekler ve maaşını kaydeder; bordro izni olmayan maaşı görmez', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/personel');
  await expect(page.getByRole('heading', { level: 1, name: 'Personel' })).toBeVisible();
  await noHorizontalOverflow(page);
  const name = `E2E Personel ${randomUUID().slice(0, 6)}`;
  await page.getByRole('button', { name: 'Personel ekle' }).first().click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Ad soyad').fill(name);
  await dlg.getByLabel('Unvan').fill('Barista');
  await dlg.getByLabel('Aylık net maaş').fill('28000');
  await dlg.getByRole('button', { name: 'Personeli kaydet' }).click();
  await expect(dlg).toBeHidden();
  await page.getByLabel('Ara', { exact: true }).fill(name);
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row.getByText('Ödenmedi')).toBeVisible();
  await shots('personel', page);
  // Avans ver: gider değildir, açık avans olarak görünür
  await row.getByRole('button', { name: 'Avans ver' }).click();
  const a = page.getByRole('dialog');
  await a.getByLabel('Avans tutarı').fill('5000');
  await a.getByLabel('Ödenen hesap').selectOption({ index: 1 });
  await a.getByRole('button', { name: 'Avansı kaydet' }).click();
  await expect(a).toBeHidden();
  await expect(row.getByText(/Açık avans 5\.000,00/)).toBeVisible();

  await row.getByRole('button', { name: 'Maaşı kaydet' }).click();
  const p = page.getByRole('dialog');
  await p.getByLabel('Ödenen hesap').selectOption({ index: 1 });
  await p.getByRole('button', { name: 'Tamamını kes' }).click();
  await expect(p.getByText(/Hesaptan çıkacak: 23\.000,00/)).toBeVisible();
  await p.getByRole('button', { name: 'Maaşı kaydet' }).click();
  await expect(p).toBeHidden();
  await expect(row.getByText(/Ödendi · 28\.000,00/)).toBeVisible();
  await expect(row.getByText(/Açık avans/)).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, 'finans2');
  await page.goto('/personel');
  await expect(page.getByText('Maaş bilgileri gizli')).toBeVisible();
  await expect(page.getByText('28.000,00')).toHaveCount(0);
  const r = await page.request.get('/api/personel');
  expect(await r.text()).not.toContain('monthlySalary');
});
