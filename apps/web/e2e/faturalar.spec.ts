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

test('ödenecekler: özet kutuları, liste ve sekmelerle masraf kartları / gider başlıklarına geçiş', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/odenecekler');
  await expect(page.getByRole('heading', { level: 1, name: 'Ödenecekler' })).toBeVisible();
  await expect(page.getByText('Toplam açık borç')).toBeVisible();
  await expect(page.getByText('Onay bekleyen e-Fatura').first()).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('odenecekler', page);

  const tabs = page.getByRole('navigation', { name: 'Faturalar ve masraflar bölümleri' });
  await tabs.getByRole('link', { name: 'Gider başlıkları' }).click();
  await page.waitForURL(/\/gider-basliklari$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Gider başlıkları' })).toBeVisible();
  await page.getByLabel('Ay', { exact: true }).fill('2026-11');
  await expect(page.getByRole('button', { name: /Faturalar \(elektrik/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Ödenen kira/ })).toBeVisible();
  // Başlık açılınca kalemler görünür, kalem bağlantısı Gelir ve gider listesini filtreler
  await page.getByRole('button', { name: /Faturalar \(elektrik/ }).click();
  const elektrik = page.getByRole('link', { name: 'Elektrik' }).first();
  await expect(elektrik).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('gider-basliklari', page);
  await page.getByRole('button', { name: 'İşletme / şube', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Toplam' })).toBeVisible();
  await page.getByRole('button', { name: 'Başlıklar', exact: true }).click();
  await page.getByRole('button', { name: /Faturalar \(elektrik/ }).click();
  await page.getByRole('link', { name: 'Elektrik' }).first().click();
  await page.waitForURL(/\/hareketler\?category=Elektrik&month=2026-11/);
  await expect(page.getByRole('button', { name: /Kalem filtresini kaldır: Elektrik/ })).toBeVisible();
  await expect(page.getByLabel('Başlangıç')).toHaveValue('2026-11-01');

  await page.goto('/masraf-kartlari?ay=2026-11');
  await expect(page.getByLabel('Ay', { exact: true })).toHaveValue('2026-11');
  // Kartlar başlıklara göre gruplanır
  await expect(page.getByRole('columnheader', { name: /Faturalar \(elektrik/ }).first()).toBeVisible();
});

test('personel: şubelere göre personel, maaş, resmi/elden ve SGK tablosu; bordro izni olmayan tutar görmez', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/personel');
  // Paket 03/6: şube maliyeti ayrı bölümde; maaş ayrıntıları brüt/net/ek ödemeler/SGK işçi-işveren olarak ayrıldı
  await page.getByRole('group', { name: 'Personel bölümleri' }).getByRole('button', { name: 'Şube maliyeti' }).click();
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Şubelere göre personel ve maliyet' }) });
  await expect(card).toBeVisible();
  for (const h of ['Personel', 'Net maaş', 'Brüt', 'SGK işçi / işveren', 'İşverene maliyet']) await expect(card.getByRole('columnheader', { name: h, exact: true })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('personel-subeler', page);
  // Kart formunda resmi kısım ve SGK alanları
  await page.getByRole('group', { name: 'Personel bölümleri' }).getByRole('button', { name: 'Personel listesi' }).click();
  await page.getByRole('button', { name: 'Kartı düzenle' }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByLabel(/Resmi \(bordrolu\) kısım/)).toBeVisible();
  await expect(dlg.getByLabel(/Aylık SGK işveren payı/)).toBeVisible();
  await page.keyboard.press('Escape');

  await page.context().clearCookies();
  await login(page, 'finans2');
  await page.goto('/personel');
  await expect(page.getByText('Maaş bilgileri gizli')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'SGK işçi / işveren' })).toHaveCount(0);
});

test('kasa defteri: üstte bugün / bu ay / şu an kasada bilgi şeridi; filtre satırı hizalı', async ({ page }) => {
  await login(page, 'yonetici');
  await page.goto('/kasa-defteri');
  await expect(page.getByRole('heading', { level: 2, name: /^Bugün · / })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Bu ay · / })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Şu an kasada' })).toBeVisible();
  // Filtre alanlarının giriş kutuları aynı hizada (üst kenarları eşit)
  const tops = await page.locator('form.dj-filters .dj-field').evaluateAll((els) => els.map((e) => Math.round((e.querySelector('input,select') as HTMLElement).getBoundingClientRect().top)));
  if (test.info().project.name === 'masaustu' && tops.length > 1) expect(new Set(tops).size, `filtre kutuları aynı satırda hizalı olmalı: ${tops.join(',')}`).toBe(1);
  await noHorizontalOverflow(page);
  await shots('kasa-defteri-bilgi', page);
});
