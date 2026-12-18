import { expect, Page, request as pwRequest, test } from '@playwright/test';

/**
 * Ara paket 09.24–09.29 uçtan uca (masaüstü + mobil): merkez şubede personel panelini ve konumlu mesaiyi açar; personel
 * kendi telefonunu kaydeder, merkez onaylar; şube dışındayken "Mesaiye başla" pasif, şubedeyken tek dokunuşla başlar;
 * bugünkü işini tamamlar, takvimini ve sorumluluklarını açar, mesaiyi bitirir. Yönetici görev ve talep ekranlarını,
 * merkez Mobil personel ve Dijitai Pass ekranlarını görür. Konum Playwright ile sahtelenir (gerçek GPS değildir).
 * Yeniden çalıştırılabilir: her çalıştırmada yeni sentetik personel açılır. Yalnız geliştirme veritabanı.
 */
const PW = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';
const SLUG = 'pilot-sentetik';
const CODE = 'KF-04';
const BRANCH = { latitude: 41.0369, longitude: 28.9851 };
const FAR = { latitude: 41.0469, longitude: 28.9851 }; // ~1,1 km kuzey

async function noOverflow(page: Page) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect(r.sw, 'sayfa yatay taşmamalı').toBeLessThanOrEqual(r.w + 1);
}

test('personel telefonu kaydeder, şubede mesaiye başlar, işini tamamlar; yönetici ve merkez ekranları çalışır', async ({ page, context, baseURL }, info) => {
  const admin = await pwRequest.newContext({ baseURL });
  expect((await admin.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  const meta = await (await admin.get('/api/meta')).json();
  const br = meta.branches.find((b: { code: string }) => b.code === CODE);
  expect(br).toBeTruthy();
  const set = await admin.put(`/api/personel/mobil/ayarlar/${br.id}`, { data: { staffMobileEnabled: true, geoClockEnabled: true, geoLat: BRANCH.latitude, geoLng: BRANCH.longitude, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true } });
  expect(set.status(), await set.text()).toBe(200);
  const run = `${info.project.name}-${Date.now().toString(36)}`;
  const mk = async (name: string, manager: boolean) => {
    const emp = await admin.post('/api/personel', { data: { businessId: br.businessId, branchId: br.id, fullName: name, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' } });
    expect(emp.status(), await emp.text()).toBe(201);
    const id = (await emp.json()).id as string;
    const email = `e2e-mobil-${manager ? 'm' : 'p'}-${run}@${SLUG}.test`;
    const u = await admin.post(`/api/personel/${id}/kullanici`, { data: { email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: manager, permissions: [] } });
    expect(u.status(), await u.text()).toBe(201);
    return { id, email };
  };
  const staff = await mk(`Mobil Personel ${run}`, false);
  const mgr = await mk(`Mobil Yönetici ${run}`, true);

  // Personel: kayıtsız telefon
  await context.grantPermissions(['geolocation'], { origin: baseURL });
  await context.setGeolocation({ ...FAR, accuracy: 10 });
  expect((await page.request.post('/api/auth/giris', { data: { email: staff.email, password: PW } })).status()).toBe(200);
  await page.goto('/sube');
  await expect(page.getByText(/^Merhaba Mobil/)).toBeVisible();
  await expect(page.getByText('Bu telefon kayıtlı değil')).toBeVisible();
  await page.getByRole('button', { name: 'Cihaz talebi oluştur' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Talebi gönder' }).click();
  await expect(page.getByText('Talebiniz merkeze iletildi', { exact: false })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Tamam' }).click();
  await expect(page.getByText('Telefon kaydınız merkez onayı bekliyor')).toBeVisible();

  // Merkez onaylar (kişi kendi telefonunu onaylayamaz)
  const ov = await (await admin.get('/api/personel/mobil')).json();
  const pending = ov.people.find((p: { employeeId: string }) => p.employeeId === staff.id).pending;
  expect(pending).toBeTruthy();
  expect((await admin.post(`/api/personel/mobil/cihazlar/${pending.id}/onayla`, { data: {} })).status()).toBe(200);

  // Şube dışında: başlat pasif; şubede: tek dokunuş
  await page.reload();
  await expect(page.getByText('Şubeye ulaştığınızda mesainizi başlatabilirsiniz')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mesaiye başla' })).toBeDisabled();
  await noOverflow(page);
  await context.setGeolocation({ ...BRANCH, accuracy: 10 });
  await page.getByRole('button', { name: 'Tekrar kontrol et' }).click();
  await expect(page.getByText('Şubedesiniz', { exact: true })).toBeVisible();
  await page.getByTestId('mesai-basla').click();
  await expect(page.getByText(/^Mesainiz \d\d:\d\d itibarıyla başladı/)).toBeVisible();
  await expect(page.getByText('Başlangıç saati')).toBeVisible();
  // İstek gövdeleri dışında konum yazılmaz: yerel depolamada koordinat yok
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toMatch(/41\.03|28\.98/);

  // Yönetici görev ekler (API), personel tamamlar
  const m = await pwRequest.newContext({ baseURL });
  expect((await m.post('/api/auth/giris', { data: { email: mgr.email, password: PW } })).status()).toBe(200);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const t = await m.post('/api/sube/gorevler', { data: { title: 'Bar dolabını kontrol et', employeeId: staff.id, date: today } });
  expect(t.status(), await t.text()).toBe(201);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Bugünkü işlerim 0/1' })).toBeVisible();
  await page.getByRole('button', { name: 'Tamamla' }).click();
  await expect(page.getByRole('heading', { name: 'Bugünkü işlerim 1/1' })).toBeVisible();

  await page.getByRole('link', { name: 'Takvimim' }).click();
  await expect(page.getByRole('heading', { name: 'Takvimim' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bu hafta' })).toBeVisible();
  await noOverflow(page);
  await page.goto('/sube/sorumluluklar');
  await expect(page.getByRole('heading', { name: 'Zimmetlerim' })).toBeVisible();
  await page.goto('/sube');
  await page.getByTestId('mesai-bitir').click();
  await expect(page.getByText(/^Mesainiz \d\d:\d\d itibarıyla bitti/)).toBeVisible();
  // Personel yönetici ve merkez uçlarına erişemez
  expect((await page.request.get('/api/sube/gorevler')).status()).toBe(403);
  expect((await page.request.get('/api/personel/mobil')).status()).toBe(403);

  // Yönetici ekranları
  await page.request.post('/api/auth/cikis');
  expect((await page.request.post('/api/auth/giris', { data: { email: mgr.email, password: PW } })).status()).toBe(200);
  await page.goto('/sube?b=gorevler');
  const todayCard = page.getByRole('region', { name: /Bugünün görevleri/ });
  await expect(todayCard.getByRole('listitem').filter({ hasText: `Mobil Personel ${run}` }).getByText('Tamamlandı')).toBeVisible();
  // Tamamlanan görev "dikkat isteyen" listesine girmez
  await expect(page.getByRole('region', { name: 'Dikkat isteyen görevler' }).getByText(`Mobil Personel ${run}`)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Dikkat isteyen görevler' })).toBeVisible();
  await page.getByRole('button', { name: 'Mesai talepleri', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bekleyen mesai talepleri' })).toBeVisible();
  await page.getByRole('button', { name: 'Ekibim' }).click();
  await page.getByRole('listitem').filter({ hasText: `Mobil Personel ${run}` }).getByRole('button', { name: 'Sorumluluk ve zimmet' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Zimmet adı').fill('Kasa anahtarı');
  await dlg.getByRole('button', { name: 'Ekle', exact: true }).click();
  await expect(dlg.getByText('Kasa anahtarı')).toBeVisible();
  await noOverflow(page);

  // Merkez: Mobil personel ve Dijitai Pass
  await page.request.post('/api/auth/cikis');
  expect((await page.request.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  await page.goto('/personel/mobil');
  await expect(page.getByRole('heading', { name: 'Kişisel telefonlar' })).toBeVisible();
  await page.getByRole('button', { name: /^Şube ayarları/ }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Kafe Pasaj' })).toBeVisible();
  // Ekip merkezi uyarı ayarları: geç kalma toleransı ve aynı anda mola sınırı (alan bazlı hata, sonra kayıt)
  await page.getByRole('row').filter({ hasText: 'Kafe Pasaj' }).getByRole('button', { name: 'Ayarları düzenle' }).click();
  const sd = page.getByRole('dialog');
  await sd.getByLabel(/Aynı anda en çok moladaki kişi/).fill('0');
  await expect(sd.getByText('1 ile 50 arasında tam sayı yazın veya boş bırakın')).toBeVisible();
  await expect(sd.getByRole('button', { name: 'Ayarları kaydet' })).toBeDisabled();
  await sd.getByLabel(/Aynı anda en çok moladaki kişi/).fill('2');
  await sd.getByLabel(/Geç kalma toleransı/).fill('12');
  await noOverflow(page);
  await sd.getByRole('button', { name: 'Ayarları kaydet' }).click();
  await expect(sd).toHaveCount(0);
  const saved = (await (await page.request.get('/api/personel/mobil')).json()).branches.find((b: { name: string }) => b.name === 'Kafe Pasaj');
  expect(saved).toMatchObject({ maxConcurrentBreaks: 2, lateGraceMinutes: 12 });
  expect((await admin.put(`/api/personel/mobil/ayarlar/${saved.id}`, { data: { staffMobileEnabled: saved.staffMobileEnabled, geoClockEnabled: saved.geoClockEnabled, geoLat: saved.geoLat, geoLng: saved.geoLng, geoRadiusM: saved.geoRadiusM, geoMaxAccuracyM: saved.geoMaxAccuracyM, geoMaxAgeSec: saved.geoMaxAgeSec, geoCheckOnEnd: saved.geoCheckOnEnd, tasksEnabled: saved.tasksEnabled, maxConcurrentBreaks: null, lateGraceMinutes: 10 } })).status()).toBe(200);
  await page.goto('/personel/giris-kartlari?g=pass');
  await expect(page.getByRole('heading', { name: 'Kart envanteri' })).toBeVisible();
  await noOverflow(page);
  await admin.dispose();
  await m.dispose();
});

test('Dijitai Pass kişiye atanır, basılır ve teslim alınır; beklenen teslimat şubede eksikle kaydedilir', async ({ page, baseURL }, info) => {
  const admin = await pwRequest.newContext({ baseURL });
  expect((await admin.post('/api/auth/giris', { data: { email: `yonetici@${SLUG}.test`, password: PW } })).status()).toBe(200);
  const meta = await (await admin.get('/api/meta')).json();
  const br = meta.branches.find((b: { code: string }) => b.code === CODE);
  const run = `${info.project.name}-${Date.now().toString(36)}`;
  const emp = (await (await admin.post('/api/personel', { data: { businessId: br.businessId, branchId: br.id, fullName: `Pass Personel ${run}`, title: 'Barista', monthlySalary: '30000.00', startDate: '2026-01-01' } })).json()).id as string;
  const email = `e2e-pass-${run}@${SLUG}.test`;
  expect((await admin.post(`/api/personel/${emp}/kullanici`, { data: { email, role: 'BRANCH_STAFF', mode: 'PASSWORD', password: PW, branchManager: false, permissions: [] } })).status()).toBe(201);
  const made = await admin.post('/api/dijitai-pass/uret', { data: { businessId: br.businessId, count: 1 } });
  expect(made.status(), await made.text()).toBe(201);
  const serial = (await made.json()).serials[0] as string;

  // Merkez: ata → baskı önizlemesi (ön/arka yüz + ayrı etkinleştirme kâğıdı), sonra teslim al
  await page.context().addCookies((await admin.storageState()).cookies);
  await page.goto('/personel/giris-kartlari?g=pass');
  const biz = meta.businesses.find((b: { id: string }) => b.id === br.businessId);
  await page.getByLabel('İşletme').selectOption(br.businessId);
  await page.getByLabel('Envanter no veya kişi ara').fill(serial);
  const row = page.getByRole('row').filter({ hasText: serial });
  await expect(row.getByText('Boşta')).toBeVisible();
  await row.getByRole('button', { name: 'Kişiye ata' }).click();
  await page.getByRole('dialog').getByLabel('Personel').selectOption(emp);
  await page.getByRole('button', { name: 'Kartı ata ve bas' }).click();
  const sheet = page.getByRole('dialog', { name: 'Dijitai Pass baskı önizlemesi' });
  await expect(sheet.getByText(serial).first()).toBeVisible();
  await expect(sheet.getByRole('img', { name: `Dijitai Pass ${serial} QR kodu` })).toBeVisible();
  await expect(sheet.getByLabel(`${biz?.shortName ?? ''} kartı ön yüz`, { exact: false })).toBeVisible();
  // Kartta kişi adı yok (ad yalnız ayrı etkinleştirme kâğıdında)
  await expect(sheet.locator('.dj-pass-face').getByText(`Pass Personel ${run}`)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Önizlemeyi kapat' }).click();
  await expect(row.getByText('Kişide')).toBeVisible();
  await row.getByRole('button', { name: 'Kartı teslim al' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Kartı teslim al' }).click();
  await expect(row.getByText('Boşta')).toBeVisible();
  await noOverflow(page);

  // Beklenen teslimat: 30 süt + 10 kahve; şubede sorumlu 30 + 9 kaydeder
  expect((await admin.post(`/api/personel/mobil/kisi/${emp}/sorumluluklar`, { data: { name: 'Mal kabulü', kind: 'GOODS_RECEIPT' } })).status()).toBe(201);
  const cp = await admin.post('/api/cariler', { data: { name: `E2E Tedarikçi ${run}`, kind: 'SUPPLIER' } });
  expect(cp.status(), await cp.text()).toBe(201);
  const sup = { id: (await cp.json()).id as string };
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
  const del = await admin.post('/api/mal-kabul/beklenen', { data: { businessId: br.businessId, branchId: br.id, counterpartyId: sup.id, waybillNo: `IRS-${run}`, waybillDate: today, expectedDate: today, lines: [{ name: 'Süt 1 L', unit: 'adet', quantity: '30' }, { name: 'Kahve 1 kg', unit: 'paket', quantity: '10' }] } });
  expect(del.status(), await del.text()).toBe(201);
  // 09.30: teslim alma kayıtlı kişisel telefonla imzalanır → önce telefon kaydı ve merkez onayı
  expect((await admin.put(`/api/personel/mobil/ayarlar/${br.id}`, { data: { staffMobileEnabled: true, geoClockEnabled: true, geoLat: BRANCH.latitude, geoLng: BRANCH.longitude, geoRadiusM: 75, geoMaxAccuracyM: 30, geoMaxAgeSec: 60, geoCheckOnEnd: true, tasksEnabled: true } })).status()).toBe(200);
  await page.context().clearCookies();
  expect((await page.request.post('/api/auth/giris', { data: { email, password: PW } })).status()).toBe(200);
  await page.goto('/sube');
  await page.getByRole('button', { name: 'Cihaz talebi oluştur' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Talebi gönder' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Tamam' }).click();
  const ov = await (await admin.get('/api/personel/mobil')).json();
  const pending = ov.people.find((p: { employeeId: string }) => p.employeeId === emp).pending;
  expect((await admin.post(`/api/personel/mobil/cihazlar/${pending.id}/onayla`, { data: {} })).status()).toBe(200);
  await page.goto('/sube/teslimat');
  await page.getByRole('listitem').filter({ hasText: `IRS-${run}` }).getByRole('link', { name: 'Aç' }).click();
  await expect(page.getByText('Alıcı şube')).toBeVisible();
  await page.getByRole('button', { name: /^Fark var/ }).click();
  await page.getByLabel(/Kahve 1 kg · gelen/).fill('9');
  await page.getByRole('button', { name: 'Farkla teslim al' }).click();
  await expect(page.getByText('Fark merkeze incelemeye gönderildi: Kahve 1 kg: 1 eksik')).toBeVisible();
  // Özet güncellenir: kahve 9 geldi, 1 kalan (sevkiyat kapandı, eksik incelemede)
  await expect(page.getByRole('row').filter({ hasText: 'Kahve 1 kg' }).getByRole('cell', { name: '9', exact: true })).toBeVisible();
  await noOverflow(page);
  await admin.dispose();
});
