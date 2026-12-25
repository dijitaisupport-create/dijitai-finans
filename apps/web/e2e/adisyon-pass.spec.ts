import { expect, Page, test } from '@playwright/test';

const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
async function loginAs(page: Page, who: string) {
  await page.goto('/giris');
  await page.getByLabel('E-posta').fill(`${who}@pilot-sentetik.test`);
  await page.getByLabel('Parola').fill(PW);
  await page.getByRole('button', { name: 'Giriş yap' }).click();
  await page.waitForURL(/\/(panel|ozet)$/);
}

test('merkez yöneticisi Adisyon anahtarı üretir, bir kez görür ve iptal eder', async ({ page }) => {
  await loginAs(page, 'yonetici');
  await page.goto('/entegrasyonlar/adisyon');
  await expect(page.getByRole('heading', { name: 'Adisyon bağlantısı' })).toBeVisible();
  await page.getByRole('button', { name: 'Anahtar üret' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Ad').fill(`Adisyon e2e ${Date.now()}`);
  await dlg.getByRole('checkbox').first().check();
  await dlg.getByRole('button', { name: 'Anahtarı üret' }).click();
  await expect(dlg.getByText('Bu anahtar bir daha gösterilmeyecek')).toBeVisible();
  await expect(dlg.getByLabel('Entegrasyon anahtarı')).toHaveValue(/^djf_ad_/);
  await dlg.getByRole('button', { name: 'Kaydettim, kapat' }).click();
  await expect(page.locator('body')).not.toContainText('djf_ad_');
  const row = page.getByRole('row').filter({ hasText: 'Adisyon e2e' }).first();
  await expect(row).toContainText('Etkin');
  await row.getByRole('button', { name: 'Anahtarı iptal et' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Anahtarı iptal et' }).click();
  await expect(row).toContainText('İptal edildi');
});

test('finans çalışanı Adisyon bağlantı ekranını açamaz', async ({ page }) => {
  await loginAs(page, 'finans1');
  const r = await page.request.get('/api/entegrasyon-istemcileri');
  expect(r.status()).toBe(403);
});

test('personel kartında şube başına Adisyon rolü seçilir ve kalıcı olur', async ({ page }) => {
  await loginAs(page, 'yonetici');
  await page.goto('/personel');
  const list = await (await page.request.get('/api/personel')).json();
  const emp = (list.items as { id: string; fullName: string; active: boolean; branchId: string | null }[]).find((x) => x.active && x.branchId)!;
  const open = async () => {
    await page.goto('/personel');
    await page.getByRole('row').filter({ hasText: emp.fullName }).first().getByRole('button', { name: 'Görev ve vardiya kartı' }).click();
    return page.getByRole('region', { name: 'Adisyon rolü' });
  };
  for (const [value, label] of [['garson', 'Garson'], ['', 'Yok']] as const) {
    const sec = await open();
    const sel = sec.getByLabel(/ana şube/);
    if ((await sel.inputValue()) === value) continue;
    await sel.selectOption(value);
    await sec.getByRole('button', { name: 'Rolü kaydet' }).click();
    await expect(sec.getByRole('button', { name: 'Rolü kaydet' })).toHaveCount(0);
    const r = await (await page.request.get(`/api/personel/${emp.id}/adisyon-rol`)).json();
    expect(r.items[0].role, label).toBe(value || null);
  }
});
