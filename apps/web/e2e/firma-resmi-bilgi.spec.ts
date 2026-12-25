import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });

test('firma resmî bilgileri: giriş, hatalı vergi numarası ve doğrulama işareti', async ({ page }) => {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill('yonetici@pilot-sentetik.test');
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/panel$/);
  await page.goto('/isletmeler');
  const name = `Resmî Deneme ${test.info().project.name} ${Date.now()}`;
  await page.getByRole('button', { name: 'Firma ekle' }).first().click();
  await page.getByLabel('Firma adı').fill(name);
  await page.getByRole('button', { name: 'Firmayı kaydet' }).click();
  const section = page.getByRole('region', { name: `${name} resmî bilgileri` });
  await expect(section.getByText('henüz girilmedi')).toBeVisible();
  await section.getByRole('button', { name: 'Resmî bilgileri gir' }).click();

  const dialog = page.getByRole('dialog', { name: 'Resmî bilgiler' });
  const check = dialog.getByLabel('Vergi levhasıyla karşılaştırdım, bilgiler doğru');
  await expect(dialog.getByLabel('Resmî unvan')).toHaveValue(name);
  await expect(check).toBeDisabled();
  await dialog.getByLabel('Vergi numarası').fill('123 456 7891');
  await dialog.getByLabel('Vergi dairesi').fill('Örnek V.D.');
  await dialog.getByLabel('Adres').fill('Örnek Mah. Deneme Cad. No: 1');
  await dialog.getByRole('button', { name: 'Resmî bilgileri kaydet' }).click();
  await expect(dialog.getByText('Vergi numarası geçersiz')).toBeVisible();

  await dialog.getByLabel('Vergi numarası').fill('123 456 7890');
  await check.check();
  await shots('firma-resmi-form', page);
  await dialog.getByRole('button', { name: 'Resmî bilgileri kaydet' }).click();
  await expect(section.getByText('123 456 7890')).toBeVisible();
  await expect(section.getByText('Doğrulanmamış kayıttan')).toBeHidden();
  await shots('firma-resmi-kart', page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('firmasız otopark ortak Otopark faaliyetiyle açılır, ada özel yeni faaliyet oluşmaz', async ({ page }) => {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill('yonetici@pilot-sentetik.test');
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/panel$/);
  await page.goto('/isletmeler');
  const name = `Zeytinlik Otopark ${test.info().project.name} ${Date.now()}`;
  await page.getByRole('button', { name: 'Firmasız nakit birimi ekle' }).click();
  const dialog = page.getByRole('dialog', { name: 'Firmasız nakit birimi ekle' });
  await dialog.getByLabel('Birim adı').fill(name);
  await dialog.getByLabel('Faaliyet').selectOption({ label: 'Otopark' });
  await dialog.getByRole('button', { name: 'Birimi kaydet' }).click();
  await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText(`${name} Kasası`);
  const activities = page.locator('.dj-card', { has: page.getByRole('heading', { name: 'Faaliyet türleri' }) });
  await expect(activities).toContainText('Otopark');
  await expect(activities).not.toContainText(name);
});
