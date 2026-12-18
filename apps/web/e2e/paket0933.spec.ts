import { expect, Page, request as pwRequest, test } from '@playwright/test';

/**
 * Paket 09.33 uçtan uca (masaüstü + mobil): personel mesaide molaya çıkar ve molayı bitirir; molada mesaiyi bitirmek
 * isteyince uyarı alır. Telefonundan saatlik izin talebi açar, geri çeker; yıllık izin talebini yönetici onaylar.
 * Şube yöneticisi ekip merkezinde sayaçlara dokunup filtreli listeyi ve personel detayını açar (hassas alan yok).
 * Merkez şube takibinde karşılaştırma sırasını ve karar bekleyen izinleri görür. Konum Playwright ile sahtelenir.
 * Yeniden çalıştırılabilir: her çalıştırmada yeni sentetik personel açılır. Yalnız geliştirme veritabanı.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'KF-04';
const BRANCH = { latitude: 41.0369, longitude: 28.9851 };

async function noOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });

test('mola, mobil izin merkezi, ekip merkezi sayaçları, personel detayı ve merkez takibi', async ({ page, context, baseURL }, info) => {
  const admin = await pwRequest.newContext({ baseURL });
  expect((await admin.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  const meta = await (await admin.get('/api/meta')).json();
  const br = meta.branches.find((b: { code: string }) => b.code === CODE);
  const set = await admin.put(`/api/personel/mobil/ayarlar/${br.id}`, { data: { staffMobileEnabled: true, geoClockEnabled: true, geoLat: BRANCH.latitude, geoLng: BRANCH.longitude, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true } });
  expect(set.status(), await set.text()).toBe(200);
  const run = `${info.project.name}-${Date.now().toString(36)}`;
  const mk = async (name: string, manager: boolean) => {
    const emp = await admin.post('/api/personel', { data: { businessId: br.businessId, branchId: br.id, fullName: name, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' } });
    expect(emp.status(), await emp.text()).toBe(201);
    const id = (await emp.json()).id as string;
    const email = `e2e-0933-${manager ? 'm' : 'p'}-${run}@${SLUG}.test`;
    const u = await admin.post(`/api/personel/${id}/kullanici`, { data: { email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: manager, permissions: [] } });
    expect(u.status(), await u.text()).toBe(201);
    return { id, email };
  };
  const staff = await mk(`Mola Personel ${run}`, false);
  const mgr = await mk(`Ekip Yönetici ${run}`, true);

  // Personel: telefon kaydı ve merkez onayı
  await context.grantPermissions(['geolocation'], { origin: baseURL });
  await context.setGeolocation({ ...BRANCH, accuracy: 10 });
  expect((await page.request.post('/api/auth/giris', { data: { email: staff.email, password: PW } })).status()).toBe(200);
  await page.goto('/sube');
  await page.getByRole('button', { name: 'Cihaz talebi oluştur' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Talebi gönder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Tamam' }).click();
  const ov = await (await admin.get('/api/personel/mobil')).json();
  const pending = ov.people.find((p: { employeeId: string }) => p.employeeId === staff.id).pending;
  expect((await admin.post(`/api/personel/mobil/cihazlar/${pending.id}/onayla`, { data: {} })).status()).toBe(200);

  // Mesai başlamadan mola yok: düğme görünmez, sunucu reddeder
  await page.reload();
  await expect(page.getByTestId('mola-basla')).toHaveCount(0);
  expect((await page.request.post('/api/benim/mola/basla', { data: { key: `e2e-${run}-x` } })).status()).toBe(409);
  await expect(page.getByText('Şubedesiniz', { exact: true })).toBeVisible();
  await page.getByTestId('mesai-basla').click();
  await expect(page.getByText(/^Mesainiz \d\d:\d\d itibarıyla başladı/)).toBeVisible();

  // Molaya çık → molada → molayı bitir
  await page.getByTestId('mola-basla').click();
  await expect(page.getByTestId('mola-bitir')).toBeVisible();
  await expect(page.getByText('Bugünkü mola')).toBeVisible();
  await noOverflow(page);
  // Yönetici ekranında "Molada" sayacı (gerçek kayıttan)
  const m = await pwRequest.newContext({ baseURL });
  expect((await m.post('/api/auth/giris', { data: { email: mgr.email, password: PW } })).status()).toBe(200);
  const live = await (await m.get('/api/sube/ekip-merkezi')).json();
  expect(live.breaks.onBreak.map((b: { id: string }) => b.id)).toContain(staff.id);
  expect(JSON.stringify(live)).not.toMatch(/salary|maas|iban|sgk|tckn|phone|telefon/i);
  await page.getByTestId('mola-bitir').click();
  await expect(page.getByTestId('mola-basla')).toBeVisible();

  // İkinci mola açıkken mesaiyi bitirmek uyarı verir; onayla ikisi birlikte kapanır
  await page.getByTestId('mola-basla').click();
  await expect(page.getByTestId('mola-bitir')).toBeVisible();
  await page.getByTestId('mesai-bitir').click();
  const warn = page.getByRole('dialog');
  await expect(warn.getByText('Açık molanız var')).toBeVisible();
  await warn.getByTestId('mola-ile-bitir').click();
  await expect(page.getByText(/^Mesainiz \d\d:\d\d itibarıyla bitti/)).toBeVisible();

  // Mobil izin merkezi: saatlik mazeret izni → geri çek; yıllık izin → yönetici kararı
  await page.getByRole('link', { name: 'İzinlerim' }).first().click();
  await expect(page.getByRole('heading', { name: 'İzinlerim' })).toBeVisible();
  const d1 = plusDays(30 + Math.floor(Math.random() * 300));
  await page.getByTestId('izin-yeni').click();
  await page.getByRole('combobox', { name: /İzin türü/ }).selectOption('EXCUSE_LEAVE');
  await page.getByRole('checkbox', { name: /Saatlik izin/ }).check();
  await page.getByLabel(/^Gün/).fill(d1);
  await page.getByLabel(/^Başlangıç saati/).fill('10:00');
  await page.getByLabel(/^Bitiş saati/).fill('12:00');
  await page.getByTestId('izin-gonder').click();
  const row = page.getByTestId('izin-satir').filter({ hasText: 'Mazeret izni' }).first();
  await expect(row.getByText('Bekliyor')).toBeVisible();
  await row.getByRole('button', { name: 'Talebi geri çek' }).click();
  await expect(page.getByTestId('izin-satir').filter({ hasText: 'Mazeret izni' }).first().getByText('Geri çekildi')).toBeVisible();
  await noOverflow(page);
  const d2 = plusDays(30 + Math.floor(Math.random() * 300));
  const annual = await page.request.post('/api/benim/izin', { data: { kind: 'ANNUAL_LEAVE', from: d2, to: d2, note: null } });
  expect(annual.status(), await annual.text()).toBe(201);
  const annualId = (await annual.json()).id as string;
  // Personel kendi talebine karar veremez (yönetici ucu kapalı)
  expect((await page.request.post(`/api/sube/ekip-merkezi/izin-talepleri/${annualId}/karar`, { data: { approve: true } })).status()).toBe(403);
  await page.request.post('/api/auth/cikis');

  // Şube yöneticisi: ekip merkezi sayaçları, filtreli liste, personel detayı, izin kararı
  expect((await page.request.post('/api/auth/giris', { data: { email: mgr.email, password: PW } })).status()).toBe(200);
  await page.goto('/sube');
  await expect(page.getByRole('heading', { name: 'Ekip merkezi' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dikkat edilmesi gerekenler' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Departman personel yeterliliği' })).toBeVisible();
  await noOverflow(page);
  await page.getByRole('button', { name: /^Mesaisi tamamlanan: \d+ kişi/ }).click();
  const list = page.getByRole('dialog');
  await expect(list.getByTestId('sayac-liste')).toBeVisible();
  await list.getByRole('button', { name: `Mola Personel ${run}` }).click();
  const det = page.getByTestId('personel-detay');
  await expect(det).toBeVisible();
  await expect(det.getByText('Mola (gerçek / plan)')).toBeVisible();
  for (const tab of ['Vardiya', 'Sorumluluk ve görev', 'İzin ve zimmet']) {
    await det.getByRole('radio', { name: tab }).or(det.getByRole('button', { name: tab, exact: true })).first().click();
  }
  await expect(det.getByText('Yıllık izin · Bekliyor')).toBeVisible();
  await noOverflow(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Pencereyi kapat' }).click();
  const detail = await (await page.request.get(`/api/sube/ekip-merkezi/kisi/${staff.id}`)).json();
  expect(JSON.stringify(detail)).not.toMatch(/salary|maas|monthlySalary|iban|sgk|tckn|nationalId|phone|telefon/i);
  expect(detail.records[0].breakCount).toBeGreaterThanOrEqual(2);

  await page.goto('/sube?b=izin');
  const pend = page.getByTestId('izin-bekleyen').getByRole('listitem').filter({ hasText: `Mola Personel ${run}` });
  await pend.getByRole('button', { name: 'İncelemeye al' }).click();
  await expect(pend.getByText('İnceleniyor')).toBeVisible();
  await pend.getByRole('button', { name: 'İzni onayla' }).click();
  await expect(page.getByText(`Mola Personel ${run}: izin onaylandı`, { exact: false })).toBeVisible();
  await noOverflow(page);
  await page.request.post('/api/auth/cikis');

  // Merkez: şube takip karşılaştırması ve karar bekleyen izinler
  expect((await page.request.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  await page.goto('/personel/kim-nerede');
  await expect(page.getByRole('heading', { name: 'Şube takip' })).toBeVisible();
  await expect(page.getByTestId('sube-takip-toplam')).toBeVisible();
  await page.getByRole('combobox', { name: 'Şubeleri sırala' }).selectOption('name');
  await noOverflow(page);
  // Patron personel ekranlarına erişemez
  await page.request.post('/api/auth/cikis');
  expect((await page.request.post('/api/auth/giris', { data: { email: `patron@${SLUG}.test`, password: PW } })).status()).toBe(200);
  expect((await page.request.get('/api/personel/sube-takip')).status()).toBe(403);
  expect((await page.request.get('/api/personel/izin-talepleri')).status()).toBe(403);
});
