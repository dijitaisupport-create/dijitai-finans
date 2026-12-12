import { expect, Page, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const shots = (name: string, page: Page) => page.screenshot({ path: `../../artifacts/ekran/${test.info().project.name}-${name}.png`, fullPage: true });

async function login(page: Page, email: string, password = PW) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(email);
  await page.getByLabel('Parola').fill(password);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('kullanıcılar: yönetici finans çalışanı açar, bordro izni verir, hesabı kapatır; finans çalışanı sayfayı göremez', async ({ page }) => {
  await login(page, `yonetici@${SLUG}.test`);
  await page.goto('/kullanicilar');
  await expect(page.getByRole('heading', { level: 1, name: 'Kullanıcılar' })).toBeVisible();
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw).toBeLessThanOrEqual(r.w + 1);

  const tag = randomUUID().slice(0, 6);
  const email = `e2e-${tag}@${SLUG}.test`;
  await page.getByRole('button', { name: 'Kullanıcı ekle' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Ad soyad').fill(`E2E Çalışan ${tag}`);
  await dlg.getByLabel('E-posta').fill(email);
  await dlg.getByLabel('Geçici parola').fill('Gecici-Parola-2026');
  await dlg.getByLabel('Merkez Kafe İşletmesi').check();
  await dlg.getByRole('button', { name: 'Hesabı aç' }).click();
  await expect(dlg).toBeHidden();
  const row = page.getByRole('row', { name: new RegExp(`E2E Çalışan ${tag}`) });
  await expect(row.getByText('Merkez Kafe')).toBeVisible();
  await shots('kullanicilar', page);

  await row.getByRole('button', { name: 'Düzenle' }).click();
  await page.getByRole('dialog').getByLabel(/Bordro/).check();
  await page.getByRole('dialog').getByRole('button', { name: 'Değişiklikleri kaydet' }).click();
  await expect(row.getByText(/Bordro/)).toBeVisible();

  // Yeni hesap kendi parolasıyla girer; kullanıcı sayfasını göremez
  await page.context().clearCookies();
  await login(page, email, 'Gecici-Parola-2026');
  await page.goto('/kullanicilar');
  await expect(page.getByText('Bu sayfa için yetkiniz yok')).toBeVisible();
  expect((await page.request.get('/api/kullanicilar')).status()).toBe(403);

  // Yönetici hesabı kapatır; kapalı hesap giriş yapamaz
  await page.context().clearCookies();
  await login(page, `yonetici@${SLUG}.test`);
  await page.goto('/kullanicilar');
  await page.getByRole('row', { name: new RegExp(`E2E Çalışan ${tag}`) }).getByRole('button', { name: 'Hesabı kapat' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Hesabı kapat' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`E2E Çalışan ${tag}`) }).getByText('Kapalı')).toBeVisible();
  const res = await page.request.post('/api/auth/giris', { data: { email, password: 'Gecici-Parola-2026' } });
  expect(res.status()).toBe(401);
});
