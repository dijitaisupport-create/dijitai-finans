import { expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });

test('aktarım ön izlemesi: satır türü önerisi, satıra tür seçimi, toplu "aktarma" ve onay', async ({ page }) => {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill('finans1@pilot-sentetik.test');
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/panel$/);
  const ref = randomUUID().slice(0, 6);
  const csv = `Tarih;Açıklama;Tutar;Dekont No\n04.12.2026;EFT UCRETI ${ref};-7,50;${ref}-1\n05.12.2026;MARKET ${ref};-180,00;${ref}-2\n06.12.2026;SGK ODEMESI ${ref};-900,00;${ref}-3\n`;
  await page.goto('/aktarim');
  await page.getByLabel('Hesap').selectOption({ label: 'Sahil Banka (TL)' });
  await page.getByLabel('Dosya', { exact: true }).setInputFiles({ name: `satir-${ref}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await page.getByRole('button', { name: 'Yükle ve ön izle' }).click();
  await expect(page).toHaveURL(/\/aktarim\/[0-9a-f-]+/);

  // Açıklamaya göre öneri: banka masrafı gider olarak önerilir, SGK için uyarı
  await expect(page.getByLabel('2. satırın türü')).toHaveValue('EXPENSE|Banka masrafı ve komisyon');
  await expect(page.locator('.dj-rowtype-reason', { hasText: 'Öneri' })).toBeVisible();
  await expect(page.locator('.dj-rowtype-reason', { hasText: 'Kontrol edin' })).toBeVisible();
  // Satıra tür seçimi kaydedilir ve yeniden yüklemede korunur
  await page.getByLabel('3. satırın türü').selectOption('EXPENSE|Diğer gider');
  await expect(page.getByText('Siz seçtiniz')).toBeVisible();
  // Toplu seçim: SGK satırı başka ekrandan girildiği için aktarılmaz
  await page.getByLabel('4. satırı seç').check();
  await page.getByLabel(/Seçili 1 satır için tür/).selectOption('SKIP');
  await page.getByRole('button', { name: 'Seçili satırlara uygula' }).click();
  await expect(page.getByLabel('4. satırın türü')).toHaveValue('SKIP');
  await expect(page.locator('.dj-kpi', { hasText: 'Aktarılmayan' }).locator('.dj-kpi-value')).toHaveText('1');
  await shots('aktarim-satir-turu', page);
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw).toBeLessThanOrEqual(r.w + 1);

  await page.getByRole('button', { name: '3 satırı aktar' }).click();
  await expect(page.getByRole('dialog')).toContainText('1 satır “Aktarma” seçildiği için kaydedilmez');
  await page.getByRole('dialog').getByRole('button', { name: '3 satırı aktar' }).click();
  await expect(page.getByText('2 hareket kaydedildi')).toBeVisible();
  await expect(page.locator('td', { hasText: 'Aktarılmadı' })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Gider · Banka masrafı ve komisyon/ })).toBeVisible();
});

test('aktarım ön izlemesi: virman satırı kendi hesabına transfer olarak kaydedilir', async ({ page }) => {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill('finans1@pilot-sentetik.test');
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/panel$/);
  const ref = randomUUID().slice(0, 6);
  // Tutar her çalıştırmada farklı: aynı gün aynı tutarda önceki transfer "aktarma" önerisine yol açar
  const kurus = 100 + Math.floor(Math.random() * 9000);
  await page.goto('/aktarim');
  await page.getByLabel('Hesap').selectOption({ label: 'Sahil Banka (TL)' });
  await page.getByLabel('Dosya', { exact: true }).setInputFiles({ name: `virman-${ref}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`Tarih;Açıklama;Tutar;Dekont No\n07.12.2026;VIRMAN ${ref};-${Math.floor(kurus / 100)},${String(kurus % 100).padStart(2, '0')};${ref}-1\n`, 'utf8') });
  await page.getByRole('button', { name: 'Yükle ve ön izle' }).click();
  await expect(page).toHaveURL(/\/aktarim\/[0-9a-f-]+/);
  await expect(page.locator('.dj-rowtype-reason', { hasText: 'Hesaplar arası transfer' })).toBeVisible();
  const sel = page.getByLabel('2. satırın türü');
  const opt = await sel.locator('option', { hasText: 'Transfer →' }).first().getAttribute('value');
  await sel.selectOption(opt!);
  await expect(page.getByText('Siz seçtiniz')).toBeVisible();
  await page.getByRole('button', { name: '1 satırı aktar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '1 satırı aktar' }).click();
  await expect(page.getByText('1 hareket kaydedildi')).toBeVisible();
  await expect(page.getByRole('cell', { name: /Transfer →/ })).toBeVisible();
});
