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
    const r = await req.post('/api/kullanicilar', { data: { email: `${who}@${SLUG}.test`, name, role: 'BRANCH_STAFF', password: PW, permissions: ['branch_cash'], scopes: [{ branchId: b.id }] } });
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
  await expect(page).toHaveURL(/\/sube\/giris/, { timeout: 15000 });
}


/**
 * Paket 08 gün sonu: sihirbaz (nakit + her POS cihazı, belgeler, kör sayım, kontrol). Aynı gün için gün sonu daha önce
 * gönderildiyse (diğer ekran boyutu çalıştırması) satış ikinci kez istenmez; vardiya yalnız sayımla kapanır.
 */
async function closeDay(page: Page, counted: string, cash = '0', pos = '0') {
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Gün sonu gir' }).first().click();
  await expect(dialog.getByRole('button', { name: /^(Devam et|Vardiyayı kapat)$/ })).toBeVisible();
  if (await dialog.getByRole('button', { name: 'Vardiyayı kapat' }).isVisible()) {
    await dialog.getByLabel('Kasada saydığınız para').fill(counted);
    await dialog.getByRole('button', { name: 'Vardiyayı kapat' }).click();
    await expect(page.getByText('Vardiya kapatıldı')).toBeVisible();
    return false;
  }
  await expect(dialog.getByText('Sistemdeki tutar', { exact: false })).toHaveCount(0);
  await dialog.getByLabel('Nakit satış').fill(cash);
  const posInputs = dialog.getByRole('textbox', { name: / tutarı/ });
  for (let i = 0; i < (await posInputs.count()); i++) await posInputs.nth(i).fill(i === 0 ? pos : '0');
  await dialog.getByRole('button', { name: 'Devam et' }).click();
  const reasons = dialog.getByLabel('Ekleyemiyorsanız nedeni');
  for (let i = 0; i < (await reasons.count()); i++) await reasons.nth(i).fill('E2E: rapor çıktısı alınamadı');
  await dialog.getByRole('button', { name: 'Devam et' }).click();
  await dialog.getByLabel('Kasada saydığınız para').fill(counted);
  await dialog.getByRole('button', { name: 'Devam et' }).click();
  await expect(dialog.getByText('Toplam satış').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Günü kapat ve gönder' }).click();
  await expect(page.getByText('Gün sonu merkeze gönderildi')).toBeVisible();
  return true;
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
  if (await page.getByRole('button', { name: 'Gün sonu gir' }).first().isVisible()) await closeDay(page, '0');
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
  await page.getByRole('button', { name: 'Kasa vardiyasını aç' }).click();
  await expect(dialog.getByText('Sistemdeki tutar size gösterilmez', { exact: false })).toBeVisible();
  await dialog.getByLabel('Kasada saydığınız para').fill('1.000,00');
  await dialog.getByRole('button', { name: 'Kasa vardiyasını aç' }).click();
  await expect(page.getByText('Vardiya açıldı')).toBeVisible();
  await expect(page.getByText('Kasa sizde', { exact: false }).first()).toBeVisible();

  for (const [amount, desc] of [['120', `Deterjan ${tag}`], ['450', `Cam tamiri ${tag}`]]) {
    await page.getByRole('button', { name: 'Fişsiz masraf gir' }).click();
    await dialog.getByLabel('Tutar').fill(amount);
    // Arama destekli tek seçici (combobox): yaz, listeden seç
    await dialog.getByRole('combobox', { name: 'Gider başlığı' }).fill('Bakım');
    await dialog.getByRole('option').first().click();
    await expect(dialog.getByRole('combobox', { name: 'Gider başlığı' })).not.toHaveValue('');
    await dialog.getByLabel('Ne için harcandı?').fill(desc);
    await dialog.getByRole('button', { name: 'Masrafı gönder' }).click();
    await expect(page.getByText(amount === '120' ? 'Masraf kaydedildi' : 'Masraf merkez onayına gönderildi')).toBeVisible();
  }
  await page.getByRole('group', { name: 'Gönderi türü' }).getByRole('button', { name: /^Masraf/ }).click();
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
  await closeDay(page, '870', '500', '0');
  await expect(page.getByRole('button', { name: 'Kasa vardiyasını aç' })).toBeVisible();
  await page.getByRole('group', { name: 'Gönderi türü' }).getByRole('button', { name: /^Gün sonu/ }).click();
  await expect(page.getByText(/Merkez kontrolünde|Sonuçlandı|Düzeltme istendi|Satış/).first()).toBeVisible();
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

  // Merkez: Şube operasyonu › Gün sonu ve nakit. Bu çalıştırma bildirdiyse satışları yaz (nakit 500, cihaz 0)
  await page.goto('/sube-gun-sonlari');
  await page.getByRole('button', { name: 'Son 31 gün' }).click();
  const row = page.locator('tr', { hasText: BRANCH }).first();
  await expect(row).toBeVisible();
  await noHorizontalOverflow(page);
  await row.getByRole('button', { name: /^(İncele|Ayrıntı)$/ }).click();
  await expect(dialog.getByRole('heading', { name: 'Satışlar' })).toBeVisible();
  await expect(dialog.getByText('Kaynak karşılaştırması', { exact: false })).toBeVisible();
  if (await dialog.getByRole('button', { name: 'Satış kararı ver' }).count()) {
    await dialog.getByRole('button', { name: 'Satış kararı ver' }).click();
    const post = dialog.getByLabel(/Satışları deftere yaz/);
    if (await post.isEnabled()) {
      await post.check();
      await dialog.getByRole('button', { name: 'Satışları yaz' }).click();
      await expect(page.getByText('Satışlar deftere yazıldı')).toBeVisible();
    } else {
      await dialog.getByRole('button', { name: 'Karşılaştır ve kapat' }).click();
      await expect(page.getByText(/Satış (başka kaynakla aynı|farkı incelemeye)/)).toBeVisible();
    }
  }
  await shots('sube-gun-sonlari', page);
  await page.keyboard.press('Escape');

  await page.goto('/sube-performansi');
  await expect(page.locator('tr', { hasText: BRANCH })).toBeVisible();
  await noHorizontalOverflow(page);
  await page.goto('/sube-belgeleri');
  await expect(page.getByText('Eksik belgeler')).toBeVisible();
  await expect(page.locator('tr', { hasText: BRANCH }).first()).toBeVisible();
  await page.goto('/sube-ayarlari');
  await expect(page.getByRole('heading', { name: BRANCH })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Şube masraflarında kendiliğinden onay' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kendiliğinden onayı kapat' })).toBeVisible();
  await expect(page.getByRole('region', { name: `${BRANCH} POS cihazları` })).toBeVisible();
  await noHorizontalOverflow(page);
  await shots('sube-ayarlari', page);
});
