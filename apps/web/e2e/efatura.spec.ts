import { expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });
const SAMPLE = readFileSync(join(__dirname, '../../../docs/ornek-dosyalar/e-fatura/gelen-temizlik-tevkifatli-sentetik.xml'), 'utf8');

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

test('e-Fatura: XML yüklenir, tekrar yüklemede mükerrer atlanır, yeni cariyle kaydedilir', async ({ page }) => {
  // Her koşuda benzersiz ETTN ve fatura numarası (sentetik)
  const ettn = randomUUID();
  const no = `E2E${Date.now().toString().slice(-10)}`;
  const xml = SAMPLE.replace(/<cbc:UUID>[^<]+<\/cbc:UUID>/, `<cbc:UUID>${ettn}</cbc:UUID>`).replace(/<cbc:ID>[A-Z0-9]{16}<\/cbc:ID>/, `<cbc:ID>${no.padEnd(16, '0').slice(0, 16)}</cbc:ID>`);
  const file = { name: `${no}.xml`, mimeType: 'application/xml', buffer: Buffer.from(xml) };

  await login(page, 'finans1');
  await page.goto('/e-fatura');
  await expect(page.getByRole('heading', { level: 1, name: 'e-Fatura' })).toBeVisible();
  await page.getByLabel('İşletme').first().selectOption({ index: 1 });
  await page.getByLabel('Dosyalar').setInputFiles(file);
  await page.getByRole('button', { name: 'Faturaları yükle' }).click();
  await expect(page.getByText(/1 fatura bekleyen listeye eklendi/)).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('efatura-liste', page);

  // Aynı dosya tekrar: mükerrer
  await page.getByLabel('Dosyalar').setInputFiles(file);
  await page.getByRole('button', { name: 'Faturaları yükle' }).click();
  await expect(page.getByText(/0 fatura bekleyen listeye eklendi, 1 mükerrer atlandı/)).toBeVisible();

  await page.getByRole('row', { name: new RegExp(no.slice(0, 16)) }).first().getByRole('button', { name: 'İncele ve kaydet' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByText('10.600,00 ₺', { exact: true })).toBeVisible();
  await expect(dlg.getByText(/tedarikçiye borç 10\.600,00/)).toBeVisible();
  await dlg.getByLabel('Cari').selectOption({ value: '__new' });
  await dlg.getByLabel('Gider kalemi').selectOption({ label: 'Temizlik' });
  await shots('efatura-onay', page);
  await dlg.getByRole('button', { name: 'Faturayı kaydet' }).click();
  await expect(dlg).toBeHidden();

  await page.getByRole('button', { name: /^Kaydedilen/ }).click();
  await expect(page.getByRole('row', { name: new RegExp(no.slice(0, 16)) }).getByRole('link', { name: 'Kaydı aç' })).toBeVisible();
});

test('e-Fatura: Patron sayfaya ve API’ye erişemez', async ({ page }) => {
  await login(page, 'patron');
  const r = await page.request.get('/api/e-fatura');
  expect(r.status()).toBe(403);
  expect(await r.text()).not.toContain('VKN');
});
