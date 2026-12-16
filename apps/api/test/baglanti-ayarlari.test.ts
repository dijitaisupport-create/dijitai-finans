/**
 * Paket 04: e-posta (SMTP), telefon bildirimi (VAPID) ve belge okuma bağlantı ayarları.
 * Gizli değerler şifreli saklanır, hiçbir yanıtta dönmez; yetkisiz roller erişemez; başka müşteride açılamaz.
 * Test ortamında hiçbir mesaj dışarı gönderilmez (capture).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp, secondTenant } from './helpers';
import { SecretBox } from '../src/common/secrets';
import { NotificationsService } from '../src/notifications/notifications.service';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

describe('Şifreli değer kutusu', () => {
  it('müşteriye bağlıdır, anahtar değişince açılmaz', () => {
    const box = new SecretBox({ JWT_SECRET: 'x'.repeat(40) });
    expect(box.derived).toBe(true);
    const s = box.seal('t1', 'gizli-parola');
    expect(s.startsWith('v1:')).toBe(true);
    expect(s).not.toContain('gizli');
    expect(box.open('t1', s)).toBe('gizli-parola');
    expect(() => box.open('t2', s)).toThrow();
    const other = new SecretBox({ JWT_SECRET: 'x'.repeat(40), SECRETS_KEY: Buffer.alloc(32, 7).toString('base64') });
    expect(other.derived).toBe(false);
    expect(() => other.open('t1', s)).toThrow();
  });
});

describe('Bağlantı ayarları', () => {
  it('kaydeder, gizli değeri döndürmez, yetkisiz rolü reddeder, müşteri ayrımını korur', async () => {
    const t = await freshTenant('baglanti');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f = await login(app, `finans1@${t.slug}.test`);
    const p = await login(app, `patron@${t.slug}.test`);

    const empty = await y.get('/api/baglanti-ayarlari');
    expect(empty.status).toBe(200);
    expect(empty.body.email.ready).toBe(true); // test ortamı: capture, kanallar açık görünür ama dışarı gitmez
    expect(empty.body.delivery.transport).toBe('capture');
    expect(empty.body.email.hasPassword).toBe(false);

    for (const a of [f, p]) {
      expect((await a.get('/api/baglanti-ayarlari')).status).toBe(403);
      expect((await a.put('/api/baglanti-ayarlari').send({ smtpHost: 'x.test' })).status).toBe(403);
      expect((await a.post('/api/baglanti-ayarlari/vapid-uret')).status).toBe(403);
    }

    const bad = await y.put('/api/baglanti-ayarlari').send({ smtpHost: 'kötü host', mailFrom: 'adres-değil', vapidSubject: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.body.details.map((d: { field: string }) => d.field).sort()).toEqual(['mailFrom', 'smtpHost', 'vapidSubject']);
    expect((await y.put('/api/baglanti-ayarlari').send({ bilinmeyen: 1 })).status).toBe(400);

    // Belge okuma özellik bayrağı kapalı (varsayılan): ekrandan açılamaz
    const off = await y.put('/api/baglanti-ayarlari').send({ ocrProvider: 'local' });
    expect(off.status).toBe(409);
    expect(off.body.code).toBe('OCR_DISABLED');
    expect((await y.get('/api/baglanti-ayarlari')).body.ocr).toMatchObject({ serverEnabled: false, provider: 'none' });

    const ok = await y.put('/api/baglanti-ayarlari').send({ smtpHost: 'smtp.ornek.test', smtpPort: 465, smtpUser: 'bildirim', smtpPassword: 'Cok-Gizli-123', mailFrom: 'Dijitai Finans <bildirim@ornek.test>', ocrProvider: 'none', ocrUnitCost: 0.25, ocrMonthlyLimit: 500 });
    expect(ok.status).toBe(200);
    const g = await y.get('/api/baglanti-ayarlari');
    expect(g.body.email).toMatchObject({ host: 'smtp.ornek.test', port: 465, user: 'bildirim', hasPassword: true, source: 'settings' });
    expect(g.body.ocr).toMatchObject({ provider: 'none', unitCost: '0.25', monthlyLimit: 500 });
    expect(JSON.stringify(g.body)).not.toContain('Cok-Gizli');

    // Veritabanında düz metin yok
    const row = await t.db.integrationSetting.findUnique({ where: { tenantId: t.tenantId } });
    expect(row!.smtpPasswordEnc!.startsWith('v1:')).toBe(true);
    expect(row!.smtpPasswordEnc).not.toContain('Cok-Gizli');
    // Denetim kaydında yalnız alan adları
    const audit = await t.db.auditLog.findFirst({ where: { tenantId: t.tenantId, action: 'integration.update' }, orderBy: { createdAt: 'desc' } });
    expect(JSON.stringify(audit!.data)).not.toContain('Cok-Gizli');
    expect(JSON.stringify(audit!.data)).toContain('smtpPassword');

    // Parola verilmezse korunur, boş metinle silinir
    await y.put('/api/baglanti-ayarlari').send({ smtpPort: 587, smtpSecure: false });
    expect((await y.get('/api/baglanti-ayarlari')).body.email.hasPassword).toBe(true);
    await y.put('/api/baglanti-ayarlari').send({ smtpPassword: '' });
    expect((await y.get('/api/baglanti-ayarlari')).body.email.hasPassword).toBe(false);

    // VAPID üretimi: açık anahtar döner, özel anahtar şifreli; kanal durumu ve abonelik ekranı aynı açık anahtarı görür
    const v = await y.post('/api/baglanti-ayarlari/vapid-uret');
    expect(v.status).toBe(200);
    expect(v.body.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(JSON.stringify(v.body)).not.toMatch(/private/i);
    const ch = await y.get('/api/bildirimler/kanallar');
    expect(ch.body.vapidPublicKey).toBe(v.body.publicKey);

    // Deneme e-postası yalnız yöneticinin kendi adresine (capture)
    const svc = app.get(NotificationsService);
    const before = svc.captured.length;
    const te = await y.post('/api/baglanti-ayarlari/eposta-dene');
    expect(te.status).toBe(200);
    expect(svc.captured.slice(before).map((m) => m.to)).toEqual([`yonetici@${t.slug}.test`]);

    // İkinci müşteri bu ayarları görmez
    const s2 = await secondTenant();
    const y2 = await login(app, `yonetici@${s2.slug}.test`);
    const g2 = await y2.get('/api/baglanti-ayarlari');
    expect(g2.status).toBe(200);
    expect(g2.body.email.host).toBeNull();
    expect(g2.body.push.publicKey).toBeNull();
  });
});
