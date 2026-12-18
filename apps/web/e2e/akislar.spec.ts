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
  if (!who.startsWith('patron3')) await page.waitForURL(/\/(panel|ozet)$/);
}

async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

test('merkez yöneticisi: panel gerçek veriyle açılır, rakamdan kaynak kayda inilir', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page).toHaveURL(/\/panel$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Grup Finans Paneli' })).toBeVisible();
  const tile = page.locator('.dj-kpi', { hasText: 'Net faaliyet geliri' });
  await expect(tile.locator('.dj-kpi-value')).toContainText('₺');
  await expect(tile.locator('.dj-kpi-value')).not.toHaveText('0,00 ₺');
  await expect(page.getByText('Merkez (şubesiz)').first()).toBeVisible();
  await expect(page.getByText(/Dağıtılmamış/).first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('panel', page);
  // Tam ay karşılaştırması
  await page.getByRole('button', { name: 'Tam ay' }).click();
  await expect(page.getByText('Tam ay, önceki tam ayla')).toBeVisible();
  await expect(page.locator('.dj-kpi', { hasText: 'Yönetimsel sonuç' }).getByText('Geçici', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Bu ay (bugüne kadar)' }).click();
  // Rakamdan kaynağa
  await tile.getByRole('link', { name: /Kaynak kayıtları/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Net faaliyet geliri');
  await page.locator('table a').first().click();
  await expect(page.getByRole('heading', { name: 'Yevmiye satırları' })).toBeVisible();
  await expect(page.getByText('Toplam').first()).toBeVisible();
});

test('patron: doğrudan özete gider, detay sayfaları ve API kapalıdır', async ({ page }) => {
  await login(page, 'patron');
  await expect(page).toHaveURL(/\/ozet$/);
  await expect(page.getByRole('heading', { name: 'Grup özeti' })).toBeVisible();
  await expect(page.locator('.dj-kpi', { hasText: 'Dönem geliri' }).locator('.dj-kpi-value')).toContainText('₺');
  await expect(page.getByRole('link', { name: 'Gelir ve gider' })).toHaveCount(0);
  await noHorizontalOverflow(page);
  await shots('ozet', page);
  // Faaliyete tıklama yalnız toplu görünümü değiştirir
  await page.getByRole('button', { name: /Otopark: .* Bu faaliyete göre filtrele/ }).click();
  await expect(page.getByLabel('Faaliyet', { exact: true })).toHaveValue(/.+/);
  // Doğrudan adres
  await page.goto('/panel');
  await expect(page).toHaveURL(/\/ozet$/);
  for (const url of ['/api/hareketler', '/api/panel', '/api/meta', '/api/aktarim']) {
    const r = await page.request.get(url);
    expect(r.status(), url).toBe(403);
  }
  const body = await (await page.request.get('/api/ozet')).text();
  for (const s of ['memo', 'lesseeName', 'fullName', 'monthlySalary', 'ibanLast4', 'Kiracı', 'email']) expect(body).not.toContain(s);
});

test('kapsamsız patron hesabı giremez', async ({ page }) => {
  await login(page, 'patron3');
  await expect(page.getByText('görüntüleme kapsamı tanımlanmamış')).toBeVisible();
});

test('finans çalışanı: hareket kaydeder, tekrar gönderim tek kayıt üretir', async ({ page }) => {
  await login(page, 'finans1');
  await page.goto('/hareketler/yeni');
  await page.getByLabel('İşlem türü').selectOption('EXPENSE_PAID');
  await page.getByLabel('İşletme').selectOption({ label: 'Grup Dağıtım Merkezi' });
  await page.getByLabel('Tutar (KDV hariç)').fill('1.234,56');
  await page.getByLabel('Kasa / banka hesabı').selectOption({ label: 'Dağıtım Merkezi Banka (TL)' });
  await page.getByLabel('Gider / maliyet kalemi').selectOption({ label: 'Kırtasiye' });
  const memo = `e2e-${randomUUID().slice(0, 8)}`;
  await page.getByLabel(/Açıklama/).fill(memo);
  await noHorizontalOverflow(page);
  await shots('hareket-formu', page);
  await page.getByRole('button', { name: 'Hareketi kaydet' }).click();
  await expect(page.getByText('Hareket kaydedildi')).toBeVisible();
  await page.getByRole('link', { name: 'Kaydı aç' }).click();
  await expect(page.getByText(memo)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Kırtasiye' })).toBeVisible();
});

test('finans çalışanı: CSV aktarımı ön izleme, onay ve ikinci yüklemede mükerrer', async ({ page }) => {
  await login(page, 'finans1');
  const ref = randomUUID().slice(0, 6);
  const csv = `Tarih;Açıklama;Tutar;Dekont No\n02.12.2026;E2E tahsilat;1.500,00;${ref}-1\n03.12.2026;E2E ödeme;-250,75;${ref}-2\nhatalı;;x;\n`;
  const upload = async () => {
    await page.goto('/aktarim');
    await page.getByLabel('Hesap').selectOption({ label: 'Sahil Banka (TL)' });
    await page.getByLabel('Dosya', { exact: true }).setInputFiles({ name: `ekstre-${ref}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await page.getByRole('button', { name: 'Yükle ve ön izle' }).click();
    await expect(page).toHaveURL(/\/aktarim\/[0-9a-f-]+/);
  };
  await upload();
  await expect(page.locator('.dj-kpi', { hasText: 'Geçerli' }).locator('.dj-kpi-value')).toHaveText('2');
  await expect(page.locator('.dj-kpi', { hasText: 'Hatalı' }).locator('.dj-kpi-value')).toHaveText('1');
  await shots('aktarim-onizleme', page);
  await page.getByRole('button', { name: '2 satırı aktar' }).click();
  // Kritik onay: sonucu ve geri alma yolunu gösterir
  await expect(page.getByRole('dialog')).toContainText('ters kayıtla');
  await page.getByRole('dialog').getByRole('button', { name: '2 satırı aktar' }).click();
  await expect(page.getByText('2 hareket kaydedildi')).toBeVisible();
  await upload();
  await expect(page.getByText('daha önce aktarılmış')).toBeVisible();
  await expect(page.locator('.dj-kpi', { hasText: 'Mükerrer' }).locator('.dj-kpi-value')).toHaveText('2');
  await expect(page.getByRole('button', { name: '0 satırı aktar' })).toBeDisabled();
});

test('diğer ekranlar açılır, başlık ve taşma kontrolü', async ({ page }) => {
  await login(page, 'yonetici');
  await expect(page).toHaveURL(/\/panel$/);
  for (const [url, h] of [['/hesaplar', 'Banka ve kasa'], ['/transferler', 'Para transferleri'], ['/karsilastirma', 'Aylık karşılaştırma'], ['/mutabakat', 'Kontrol ve mutabakat'], ['/isletmeler', 'İşletme, şube ve faaliyetler'], ['/hareketler', 'Gelir ve gider hareketleri']] as const) {
    await page.goto(url);
    await expect(page.getByRole('heading', { level: 1, name: h })).toBeVisible();
    await expect(page.locator('.dj-alert[data-tone="critical"]')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    await noHorizontalOverflow(page);
    await shots(url.slice(1), page);
  }
  await page.goto('/karsilastirma');
  await expect(page.getByRole('img', { name: /sütun grafiği/ })).toBeVisible();
});
