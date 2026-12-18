import { expect, Page, test } from '@playwright/test';

/**
 * Paket 09.8–09.13 uçtan uca: şube yöneticisi telefondan/masaüstünden gelecek haftanın vardiyasını atar ve yayımlar,
 * gerçekleşen çalışma ekranını açar; yetkisiz personel vardiya uçlarına erişemez; merkez Kim Nerede, puantaj ve görev
 * tanımlarını görür. Yeniden çalıştırılabilir (hesaplar sabit adlı, atama aynı günün satırının yerine geçer).
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'OP-02';

async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

async function login(page: Page, email: string) {
  const r = await page.request.post('/api/auth/giris', { data: { email, password: PW } });
  expect(r.status(), await r.text()).toBe(200);
}

test('şube yöneticisi vardiya atar ve yayımlar; personel vardiya ekranına erişemez; merkez Kim Nerede ve puantajı görür', async ({ page }) => {
  await login(page, `yonetici@${SLUG}.test`);
  const meta = await (await page.request.get('/api/meta')).json();
  const br = meta.branches.find((b: { code: string }) => b.code === CODE);
  expect(br).toBeTruthy();
  for (const [who, name, perms] of [['e2e-vardiya-mudur', 'Vardiya Müdür', ['branch_manager']], ['e2e-vardiya-personel', 'Vardiya Personel', []]] as const) {
    const r = await page.request.post('/api/kullanicilar', { data: { email: `${who}@${SLUG}.test`, name, role: 'BRANCH_STAFF', password: PW, permissions: perms, scopes: [{ branchId: br.id }] } });
    expect([201, 409]).toContain(r.status());
  }
  // Merkez ekranları
  await page.goto('/personel/kim-nerede');
  await expect(page.getByRole('heading', { name: 'Kim Nerede' })).toBeVisible();
  // Masaüstünde şube tablosu, telefonda önce şube özetleri (09.20)
  await expect(page.getByRole('heading', { name: 'Şubelere göre' }).or(page.getByRole('region', { name: 'Şube özetleri' }))).toBeVisible();
  await noHorizontalOverflow(page);
  await page.goto('/personel/puantaj');
  await expect(page.getByRole('heading', { name: 'Puantaj' })).toBeVisible();
  await expect(page.getByText(/Yasal fazla mesai kuralları doğrulanmadığı için hesaplanmaz/)).toHaveCount(1);
  await page.goto('/personel/gorevler');
  await expect(page.getByRole('cell', { name: 'Barista', exact: true }).or(page.getByRole('rowheader', { name: 'Barista' }))).toBeVisible();
  await page.request.post('/api/auth/cikis');

  // Yetkisiz şube personeli
  await login(page, `e2e-vardiya-personel@${SLUG}.test`);
  expect((await page.request.get('/api/sube/program')).status()).toBe(403);
  expect((await page.request.get('/api/sube/ekip')).status()).toBe(403);
  await page.goto('/sube');
  await expect(page.getByRole('heading', { name: 'Vardiyam' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ekip merkezi' })).toHaveCount(0);
  await page.request.post('/api/auth/cikis');

  // Şube yöneticisi
  await login(page, `e2e-vardiya-mudur@${SLUG}.test`);
  await page.goto('/sube');
  await expect(page.getByRole('heading', { name: 'Ekip merkezi' })).toBeVisible();
  const ekip = await (await page.request.get('/api/sube/ekip')).json();
  expect(JSON.stringify(ekip)).not.toMatch(/monthlySalary|salary|maas/i);
  await page.getByRole('button', { name: 'Vardiya değiştir' }).click();
  await expect(page.getByRole('heading', { name: /Haftalık vardiya ·/ })).toBeVisible();
  await page.getByRole('button', { name: 'Sonraki hafta' }).click();
  await page.getByRole('button', { name: 'Vardiya ata', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Tümü').check();
  await dialog.getByRole('group', { name: 'Günler' }).getByRole('checkbox').first().check();
  await dialog.getByLabel('Vardiya', { exact: true }).selectOption({ label: 'Sabah (08:00–16:00)' });
  await dialog.getByRole('button', { name: 'Vardiyayı kaydet' }).click();
  await expect(page.getByText(/kaydedildi \(taslak\)/)).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: /yayımla$/ }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Programı yayımla' }).click();
  await expect(page.getByText(/yayımlandı/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Çalışma', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Gerçekleşen çalışma' })).toBeVisible();
  await page.getByRole('button', { name: 'Ekibim' }).click();
  await expect(page.getByRole('heading', { name: 'Ekibim' })).toBeVisible();
  await noHorizontalOverflow(page);
});
