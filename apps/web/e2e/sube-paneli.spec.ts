import { APIRequestContext, expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

/**
 * Paket 04 — şube paneli uçtan uca: QR bağlantısıyla giriş, kör sayımla vardiya açma, limit içi ve limit üstü masraf,
 * personeller arası kasa devri ve teslim doğrulaması, gün sonu; merkezde masraf onayı, performans ve yetki sınırı.
 * Yeniden çalıştırılabilir: şube personeli hesapları sabit adlıdır, yarım kalan vardiya önce kapatılır.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const BRANCH = 'Sahil Doğu';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });

async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

async function adminLogin(page: Page) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`yonetici@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|kurulum)$/);
}

async function prepare(req: APIRequestContext) {
  const s = await (await req.get('/api/sube-ayarlari')).json();
  const b = s.branches.find((x: { name: string }) => x.name === BRANCH);
  expect(b, `${BRANCH} şubesi sentetik veride olmalı`).toBeTruthy();
  expect((await req.put(`/api/sube-ayarlari/${b.id}`, { data: { cashAccountId: b.cashAccounts[0].id, autoApproveLimit: '300', dailyAutoLimit: null, documentRequiredAbove: '1000', requireQr: true } })).ok()).toBeTruthy();
  // Pilot varsayılanı kapalıdır; bu akış limitli kendiliğinden onayı da sınar
  expect((await req.put('/api/sube-ayarlari/kendiliginden-onay', { data: { enabled: true } })).ok()).toBeTruthy();
  for (const [who, name] of [['e2e-kasa1', 'Deniz Kasa'], ['e2e-kasa2', 'Ece Vardiya']]) {
    const r = await req.post('/api/kullanicilar', { data: { email: `${who}@${SLUG}.test`, name, role: 'BRANCH_STAFF', password: PW, permissions: [], scopes: [{ branchId: b.id }] } });
    expect([201, 409]).toContain(r.status());
  }
  const l = await (await req.post(`/api/sube-ayarlari/${b.id}/baglanti`, { data: { label: 'E2E kasa önü', expiresInDays: 30 } })).json();
  return l.path as string;
}

async function staffLogin(page: Page, link: string, who: string) {
  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1, name: BRANCH })).toBeVisible();
  await page.getByLabel('E-posta').fill(`${who}@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/sube$/);
  await expect(page.getByRole('heading', { level: 1, name: BRANCH })).toBeVisible();
}

async function logout(page: Page) {
  await page.getByRole('button', { name: 'Çıkış yap' }).first().click();
  await page.waitForURL(/\/sube\/giris/);
}

/** Önceki yarım kalmış çalıştırmadan açık vardiya/devir kaldıysa kapat */
async function settle(page: Page) {
  const dialog = page.getByRole('dialog');
  if (await page.getByRole('button', { name: 'Kasayı sayıp teslim al' }).isVisible()) {
    await page.getByRole('button', { name: 'Kasayı sayıp teslim al' }).click();
    await dialog.getByLabel('Kasada saydığınız para').fill('0');
    await dialog.getByRole('button', { name: 'Teslim al' }).click();
    await expect(page.getByText(/Kasa teslim alındı/)).toBeVisible();
  }
  if (await page.getByRole('button', { name: 'Devri geri al' }).isVisible()) {
    await page.getByRole('button', { name: 'Devri geri al' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Devri geri al' }).click();
    await expect(page.getByText('Kasa devri geri alındı')).toBeVisible();
  }
  if (await page.getByRole('button', { name: 'Gün sonunu yap' }).isVisible()) {
    await page.getByRole('button', { name: 'Gün sonunu yap' }).click();
    await dialog.getByLabel('Kasada saydığınız para').fill('0');
    await dialog.getByRole('button', { name: 'Günü kapat' }).click();
    await expect(page.getByText('Gün sonu kaydedildi')).toBeVisible();
  }
}

test('şube paneli: QR giriş, vardiya, masraf, kasa devri, gün sonu ve merkez onayı', async ({ page }) => {
  const tag = randomUUID().slice(0, 6);
  await adminLogin(page);
  const link = await prepare(page.request);
  await page.request.post('/api/auth/cikis');

  // QR zorunlu: genel girişten şube personeli giremez
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`e2e-kasa1@${SLUG}.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await expect(page.getByText(/QR bağlantısıyla/)).toBeVisible();

  // Geçersiz bağlantı açık uyarı verir
  await page.goto('/sube/giris?b=gecersiz-baglanti-0000000000000000000000');
  await expect(page.getByRole('heading', { name: 'Şube bağlantısı gerekli' })).toBeVisible();

  // 1. personel: vardiya aç, iki masraf, kasayı devret
  await staffLogin(page, link, 'e2e-kasa2');
  await settle(page);
  await logout(page);
  await staffLogin(page, link, 'e2e-kasa1');
  await settle(page);
  await noHorizontalOverflow(page);
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Vardiyayı aç' }).click();
  await expect(dialog.getByText('Sistemdeki tutar size gösterilmez', { exact: false })).toBeVisible();
  await dialog.getByLabel('Kasada saydığınız para').fill('1.000,00');
  await dialog.getByRole('button', { name: 'Vardiyayı aç' }).click();
  await expect(page.getByText('Vardiya açıldı')).toBeVisible();
  await expect(page.getByText(/Vardiya sizde/)).toBeVisible();

  for (const [amount, desc] of [['120', `Deterjan ${tag}`], ['450', `Cam tamiri ${tag}`]]) {
    await page.getByRole('button', { name: 'Fişsiz masraf gir' }).click();
    await dialog.getByLabel('Tutar').fill(amount);
    await dialog.getByLabel('Gider başlığı').selectOption({ index: 1 });
    await dialog.getByLabel('Ne için harcandı?').fill(desc);
    await dialog.getByRole('button', { name: 'Masrafı kaydet' }).click();
    await expect(page.getByText(amount === '120' ? 'Masraf kaydedildi' : 'Masraf merkez onayına gönderildi')).toBeVisible();
  }
  await expect(page.locator('li', { hasText: `Deterjan ${tag}` }).getByText('Onaylandı')).toBeVisible();
  await expect(page.locator('li', { hasText: `Cam tamiri ${tag}` }).getByText('Onay bekliyor')).toBeVisible();
  await shots('sube-paneli', page);

  await page.getByRole('button', { name: 'Kasayı devret' }).click();
  await dialog.getByLabel('Teslim alacak kişi').selectOption({ label: 'Ece Vardiya' });
  await dialog.getByLabel('Kasada saydığınız para').fill('880');
  await dialog.getByRole('button', { name: 'Kasayı devret' }).click();
  await expect(page.getByText('Kasa devredildi')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Devri geri al' })).toBeVisible();

  // Şube personeli merkez ekranına giremez, API reddeder
  expect((await page.request.get('/api/hesaplar')).status()).toBe(403);
  await page.goto('/panel');
  await page.waitForURL(/\/sube$/);
  await logout(page);

  // 2. personel: kör sayımla teslim al (farklı), gün sonu
  await staffLogin(page, link, 'e2e-kasa2');
  await page.getByRole('button', { name: 'Kasayı sayıp teslim al' }).click();
  await dialog.getByLabel('Kasada saydığınız para').fill('870');
  await dialog.getByRole('button', { name: 'Teslim al' }).click();
  await expect(page.getByText('Kasa teslim alındı, sayımlar farklı')).toBeVisible();
  await page.getByRole('button', { name: 'Gün sonunu yap' }).click();
  await dialog.getByLabel('Kasada saydığınız para').fill('870');
  await dialog.getByLabel(/Z raporu toplamı/).fill('500');
  await dialog.getByRole('button', { name: 'Günü kapat' }).click();
  await expect(page.getByText('Gün sonu kaydedildi')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Vardiyayı aç' })).toBeVisible();
  await logout(page);

  // Merkez: limit üstü masrafı onayla
  await adminLogin(page);
  await page.goto('/sube-onaylari');
  const item = page.locator('li', { hasText: `Cam tamiri ${tag}` });
  await expect(item.getByText(/kendiliğinden onay sınırını/)).toBeVisible();
  await noHorizontalOverflow(page);
  await item.getByRole('button', { name: 'Masrafı onayla' }).click();
  await dialog.getByRole('button', { name: 'Masrafı onayla' }).click();
  await expect(page.getByText('Masraf onaylandı ve deftere yazıldı')).toBeVisible();
  await expect(page.locator('li', { hasText: `Cam tamiri ${tag}` })).toHaveCount(0);
  await page.getByRole('button', { name: 'Onaylanan' }).click();
  await expect(page.locator('li', { hasText: `Cam tamiri ${tag}` }).getByRole('link', { name: 'Defter kaydını aç' })).toBeVisible();
  await shots('sube-onaylari', page);

  // Merkez: gün sonu satışını yaz (Z 500, kart yok → nakit 500); sayım ancak bundan sonra kaydedilir
  await page.goto('/sube-gun-sonlari');
  const day = page.locator('li', { hasText: BRANCH }).filter({ has: page.getByRole('button', { name: 'Gün sonunu incele' }) }).first();
  await expect(day.getByText('Nakit satış')).toBeVisible();
  await noHorizontalOverflow(page);
  await day.getByRole('button', { name: 'Gün sonunu incele' }).click();
  // Aynı gün için başka projeden (diğer ekran boyutu çalıştırması) satış yazıldıysa ekran ikinci kez yazmayı önermez
  if (await dialog.getByRole('button', { name: 'Satışları yaz' }).count()) {
    await dialog.getByRole('button', { name: 'Satışları yaz' }).click();
    await expect(page.getByText('Satışlar deftere yazıldı')).toBeVisible();
  } else {
    await dialog.getByLabel('Satış nereden girildi?').fill('Aynı gün önceki e2e çalıştırması');
    await dialog.getByRole('button', { name: 'Sayımı kaydet' }).click();
    await expect(page.getByText('Sayım kaydedildi, satış yazılmadı')).toBeVisible();
  }

  await page.goto('/sube-performansi');
  await expect(page.locator('tr', { hasText: BRANCH })).toBeVisible();
  await noHorizontalOverflow(page);
  await page.goto('/sube-belgeleri');
  await expect(page.getByText('Eksik belgeler')).toBeVisible();
  await expect(page.locator('tr', { hasText: BRANCH }).getByText('Z raporu').first()).toBeVisible();
  await page.goto('/sube-ayarlari');
  await expect(page.getByRole('heading', { name: BRANCH })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Şube masraflarında kendiliğinden onay' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kendiliğinden onayı kapat' })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('sube-ayarlari', page);
});
