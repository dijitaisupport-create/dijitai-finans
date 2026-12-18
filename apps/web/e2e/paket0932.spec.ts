import { expect, Page, test } from '@playwright/test';

/**
 * Paket 09.32 uçtan uca: şube yöneticisi ekip merkezi (sayaçlar, dikkat edilmesi gerekenler, hızlı işlemler),
 * vardiya grupları, günlük sorumluluk ataması, izin talebi ve merkez onayı, merkez şube takibi ve departmanlar.
 * Maaş alanı hiçbir yanıtta yok; şube yöneticisi merkez uçlarına erişemez. Yeniden çalıştırılabilir.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'OP-02';
const MGR = `e2e-ekip-mudur@${SLUG}.test`;

async function noHorizontalOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}
async function login(page: Page, email: string) {
  const r = await page.request.post('/api/auth/giris', { data: { email, password: PW } });
  expect(r.status(), await r.text()).toBe(200);
}
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });

test('şube yöneticisi ekip merkezini kullanır; merkez şube takibini ve izin kararını görür', async ({ page }) => {
  await login(page, `yonetici@${SLUG}.test`);
  const meta = await (await page.request.get('/api/meta')).json();
  const br = meta.branches.find((b: { code: string }) => b.code === CODE);
  const r = await page.request.post('/api/kullanicilar', { data: { email: MGR, name: 'Ekip Müdür', role: 'BRANCH_STAFF', password: PW, permissions: ['branch_manager'], scopes: [{ branchId: br.id }] } });
  expect([201, 409]).toContain(r.status());

  // Merkez: departman kataloğu ve şube takip
  await page.goto('/personel/gorevler');
  await expect(page.getByRole('heading', { name: 'Departmanlar' })).toBeVisible();
  await page.goto('/personel/kim-nerede');
  await expect(page.getByRole('heading', { name: 'Şube takip' })).toBeVisible();
  const board = await (await page.request.get('/api/personel/sube-takip')).json();
  expect(JSON.stringify(board)).not.toMatch(/salary|maas|iban|sgk/i);
  const row = board.branches.find((b: { branchId: string }) => b.branchId === br.id);
  expect(row, 'pilot şube takipte görünmeli').toBeTruthy();
  await page.getByRole('button', { name: new RegExp(`^${row.branchName}`) }).locator('visible=true').first().click();
  const dlg = page.getByRole('dialog', { name: `${row.branchName} · operasyon` });
  await expect(dlg.getByRole('heading', { name: 'Dikkat edilmesi gerekenler' })).toBeVisible();
  await dlg.getByRole('button', { name: 'Pencereyi kapat' }).click();
  await noHorizontalOverflow(page);
  await page.request.post('/api/auth/cikis');

  // Şube yöneticisi
  await login(page, MGR);
  expect((await page.request.get('/api/personel/sube-takip')).status()).toBe(403);
  expect((await page.request.post('/api/personel/departmanlar', { data: { name: 'Yetkisiz departman' } })).status()).toBe(403);
  const ov = await (await page.request.get('/api/sube/ekip-merkezi')).json();
  expect(JSON.stringify(ov)).not.toMatch(/salary|maas|iban|sgk|phone|telefon/i);
  await page.goto('/sube');
  await expect(page.getByRole('heading', { name: 'Ekip merkezi' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dikkat edilmesi gerekenler' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Hızlı işlemler' })).toBeVisible();
  await noHorizontalOverflow(page);

  // Vardiya grupları: bugün / yarın
  await page.getByRole('button', { name: 'Vardiya grupları' }).first().click();
  await expect(page.getByRole('heading', { name: 'Vardiya grupları' })).toBeVisible();
  await page.getByRole('radio', { name: 'Yarın' }).or(page.getByRole('button', { name: 'Yarın', exact: true })).first().click();
  await expect(page.getByRole('heading', { name: /Ekip merkezi|Vardiya grupları/ }).first()).toBeVisible();
  await noHorizontalOverflow(page);

  // Günlük sorumluluk ataması (bugün, kişi ekipten)
  const resp = await (await page.request.get('/api/sube/ekip-merkezi/sorumluluklar')).json();
  expect(resp.people.length, 'şubede personel olmalı').toBeGreaterThan(0);
  await page.goto('/sube?b=sorumluluk');
  await expect(page.getByRole('heading', { name: 'Sorumluluk ata' })).toBeVisible();
  const tpl = resp.templates.find((t: { kind: string }) => t.kind === 'CLOSING');
  await page.getByRole('combobox', { name: 'Sorumluluk (zorunlu)' }).selectOption(tpl.id);
  await page.getByRole('combobox', { name: 'Personel (zorunlu)' }).selectOption(resp.people[0].id);
  await page.getByRole('button', { name: 'Sorumluluğu ata' }).click();
  await expect(page.getByText('Sorumluluk atandı').or(page.getByText('Bu sorumluluk zaten atanmış'))).toBeVisible();
  // Aynı atama ikinci kez: mükerrer kayıt oluşmaz
  const again = await page.request.post('/api/sube/ekip-merkezi/sorumluluklar', { data: { employeeId: resp.people[0].id, templateId: tpl.id, forDate: resp.date, shiftGroup: null } });
  expect([200, 201, 409]).toContain(again.status());
  const after = await (await page.request.get('/api/sube/ekip-merkezi/sorumluluklar')).json();
  expect(after.assignments.filter((a: { templateId: string; employeeId: string; temporary: boolean }) => a.templateId === tpl.id && a.employeeId === resp.people[0].id && a.temporary).length).toBe(1);

  // Personel adına izin talebi (ileri bir tarih); şube yöneticisi kendi açtığı talebe karar veremez
  const p = resp.people[resp.people.length - 1];
  const day = plusDays(40 + Math.floor(Math.random() * 200));
  const lr = await page.request.post('/api/sube/ekip-merkezi/izin-talepleri', { data: { employeeId: p.id, kind: 'ANNUAL_LEAVE', from: day, to: day, note: null } });
  expect([200, 201], await lr.text()).toContain(lr.status());
  const leaveId = (await lr.json()).id as string;
  const self = await page.request.post(`/api/sube/ekip-merkezi/izin-talepleri/${leaveId}/karar`, { data: { approve: true } });
  expect([403, 409, 422]).toContain(self.status());
  await page.goto('/sube?b=izin');
  await expect(page.getByRole('heading', { name: /bekleyen izin talepleri/i })).toBeVisible();
  await noHorizontalOverflow(page);
  await page.request.post('/api/auth/cikis');

  // Merkez onaylar → izin vardiyaya işlenir
  await login(page, `yonetici@${SLUG}.test`);
  await page.goto('/personel/kim-nerede');
  await expect(page.getByRole('heading', { name: /bekleyen izin talepleri/i })).toBeVisible();
  const ok = await page.request.post(`/api/personel/izin-talepleri/${leaveId}/karar`, { data: { approve: true } });
  expect(ok.status(), await ok.text()).toBe(200);
  const twice = await page.request.post(`/api/personel/izin-talepleri/${leaveId}/karar`, { data: { approve: true } });
  expect(twice.status()).toBe(409);
});
