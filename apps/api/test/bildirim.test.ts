/**
 * Bildirim merkezi: vade hatırlatması, gecikme, yöneticiye bildirim, kısmi ödemede kalan, kapanınca sonlanma,
 * mükerrer engeli, kanal kuyruğu ve yeniden deneme. Gerçek PostgreSQL + HTTP API, sentetik veri.
 * Hiçbir mesaj dışarı gönderilmez: test ortamında taşıyıcı "capture" (yalnız bellek).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp } from './helpers';
import { NotificationsService } from '../src/notifications/notifications.service';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const acc = (t: T, businessId: string, kind: 'BANK' | 'CASH') => t.accounts.find((a) => a.businessId === businessId && a.kind === kind)!.id;
const branchOf = (t: T, code: string) => t.branches.find((b) => b.code === code)!.id;
const iso = (d: Date) => d.toISOString().slice(0, 10);
// İstanbul günü ile UTC günü gece yarısı farklı olabilir; vade hesapları sunucunun "bugün"üne göre yapılır
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
const plus = (n: number) => iso(new Date(Date.parse(`${today()}T12:00:00Z`) + n * 86400000));
interface N { id: string; kind: string; title: string; body: string; resolved: boolean; read: boolean }

describe('Bildirim merkezi', () => {
  it('hatırlatma, gecikme, yönetici bildirimi, kısmi ödeme, kapanınca sonlanma ve mükerrer engeli', async () => {
    const t = await freshTenant('bildirim');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f = await login(app, `finans1@${t.slug}.test`);
    const A = t.businesses.A;
    const cp = (await y.post('/api/cariler').send({ name: 'Bildirim Tedarik (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const cp2 = (await y.post('/api/cariler').send({ name: 'Kısmi Ödeme Tedarik (sentetik)', kind: 'SUPPLIER' })).body.id as string;
    const accrue = (counterpartyId: string, dueDate: string, amount: string) =>
      y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'EXPENSE_ACCRUED', businessId: A, branchId: branchOf(t, 'KF-01'), date: plus(-20), dueDate, amount, category: 'Diğer gider', counterpartyId });
    const pay = (counterpartyId: string, amount: string) => y.post('/api/hareketler').send({ idempotencyKey: key(), type: 'PAYABLE_PAYMENT', businessId: A, date: today(), amount, accountId: acc(t, A, 'BANK'), counterpartyId });
    expect((await accrue(cp, plus(-5), '2000')).status).toBe(201); // 5 gün gecikmiş → yöneticiye
    expect((await accrue(cp, plus(3), '5000')).status).toBe(201); // 3 gün kaldı → hatırlatma
    expect((await accrue(cp2, today(), '3000')).status).toBe(201); // bugün vade
    expect((await pay(cp2, '1000')).status).toBe(201); // kısmi ödeme

    const run = await y.post('/api/bildirimler/calistir').send({ digest: true });
    expect(run.status).toBe(201);
    expect(run.body.digest).toBe(true);

    const mine = async (a: typeof y, all = false) => (await a.get(`/api/bildirimler${all ? '?durum=tumu' : ''}`)).body.items as N[];
    const yItems = await mine(y);
    expect(yItems.find((n) => n.kind === 'DUE_REMINDER' && n.title.includes('3 gün sonra') && n.title.includes('Bildirim Tedarik'))?.body).toContain('5.000,00 ₺');
    const partial = yItems.find((n) => n.kind === 'DUE_REMINDER' && n.title.startsWith('Bugün') && n.title.includes('Kısmi Ödeme'));
    expect(partial?.body).toContain('2.000,00 ₺ (kalan; toplam 3.000,00 ₺)');
    const esc = yItems.find((n) => n.kind === 'ESCALATION' && n.title.includes('Bildirim Tedarik'));
    expect(esc?.title).toContain('5 gündür ödenmemiş');
    expect(yItems.some((n) => n.kind === 'OVERDUE')).toBe(true);
    expect(yItems.some((n) => n.kind === 'DIGEST')).toBe(true);

    // Finans çalışanı hatırlatmayı alır, yönetici bildirimi ve özet almaz
    const fItems = await mine(f);
    expect(fItems.some((n) => n.kind === 'DUE_REMINDER' && n.title.includes('Bildirim Tedarik'))).toBe(true);
    expect(fItems.some((n) => n.kind === 'ESCALATION' || n.kind === 'DIGEST')).toBe(false);

    // İkinci çalışma mükerrer bildirim üretmez
    const again = await y.post('/api/bildirimler/calistir').send({ digest: true });
    expect(again.body.created).toBe(0);
    expect((await mine(y)).length).toBe(yItems.length);

    // Okundu: sayaç düşer; başkasının bildirimi okunamaz
    const before = (await y.get('/api/bildirimler/sayac')).body.unread as number;
    expect((await y.post(`/api/bildirimler/${esc!.id}/okundu`)).status).toBe(200);
    expect((await y.get('/api/bildirimler/sayac')).body.unread).toBe(before - 1);
    expect((await f.post(`/api/bildirimler/${esc!.id}/okundu`)).status).toBe(404);

    // Gecikmiş borç ödenince yönetici bildirimi sonlanır (FIFO: önce eski borç kapanır)
    expect((await pay(cp, '2000')).status).toBe(201);
    const r3 = await y.post('/api/bildirimler/calistir').send({});
    expect(r3.body.resolved).toBeGreaterThanOrEqual(1);
    expect((await mine(y)).some((n) => n.id === esc!.id)).toBe(false);
    expect((await mine(y, true)).find((n) => n.id === esc!.id)?.resolved).toBe(true);
    // 3 gün kalan hatırlatma açık kalır
    expect((await mine(y)).some((n) => n.kind === 'DUE_REMINDER' && n.title.includes('Bildirim Tedarik'))).toBe(true);
  });

  it('kanal kuyruğu: dışarı giden mesaj tutar ve ad içermez; hata artan aralıkla en çok 5 kez denenir, yönetici yeniden dener', async () => {
    const t = await freshTenant('kanal');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f = await login(app, `finans1@${t.slug}.test`);
    const svc = app.get(NotificationsService);
    const settings = { unitPricePct: 15, totalPct: 30, estimatePct: 20, minEffect: 100, digestHour: 9, reminderDays: [7, 3, 1, 0], escalateDays: 3, emailEnabled: true, pushEnabled: true };
    expect((await y.put('/api/kontrol-ayarlari').send(settings)).status).toBe(200);
    // Kanal durumu: test ortamında capture; gizli anahtar dönmez
    const ch = (await y.get('/api/bildirimler/kanallar')).body;
    expect(ch.transport).toBe('capture');
    expect(JSON.stringify(ch)).not.toMatch(/PRIVATE/i);

    // Yöneticinin telefonu çalışır, finans çalışanınınki geçici hata verir
    expect((await y.post('/api/bildirimler/telefon-abonelik').send({ endpoint: `https://push.example.test/${key()}`, keys: { p256dh: 'BPk1234567890abcdef', auth: 'auth123456' } })).status).toBe(201);
    expect((await f.post('/api/bildirimler/telefon-abonelik').send({ endpoint: `https://fail.example.test/${key()}`, keys: { p256dh: 'BPk1234567890abcdef', auth: 'auth123456' } })).status).toBe(201);
    expect((await f.post('/api/bildirimler/telefon-abonelik').send({ endpoint: 'http://insecure.test/x', keys: { p256dh: 'BPk1234567890abcdef', auth: 'auth123456' } })).status).toBe(400);

    const capturedBefore = svc.captured.length;
    const yd = await y.post('/api/bildirimler/deneme');
    expect(yd.body.sent).toBe(2); // e-posta + telefon
    const out = svc.captured.slice(capturedBefore);
    expect(out.map((m) => m.channel).sort()).toEqual(['EMAIL', 'PUSH']);
    for (const m of out) expect(`${m.subject} ${m.text}`).not.toMatch(/₺|\d+[.,]\d{2}/);

    const fd = await f.post('/api/bildirimler/deneme');
    expect(fd.body.retry).toBe(1); // telefon geçici hata; e-posta TEST türünde gönderildi
    // Zamanı ileri alarak kalan denemeler: 5. denemede kalıcı hata
    let now = Date.now();
    for (let i = 0; i < 4; i++) {
      now += 60 * 60_000;
      await svc.dispatch(t.tenantId, new Date(now));
    }
    const log = (await y.get('/api/bildirimler/teslimler')).body.items as { id: string; channel: string; status: string; attempts: number; lastError: string; user: string }[];
    const failed = log.find((d) => d.channel === 'PUSH' && d.status === 'FAILED');
    expect(failed?.attempts).toBe(5);
    expect(failed?.lastError).toContain('ulaşılamaz');
    expect(log.filter((d) => d.status === 'SENT').length).toBeGreaterThanOrEqual(2);

    // Yeniden deneme yalnız yöneticide ve yalnız başarısız teslimde
    expect((await f.post(`/api/bildirimler/teslimler/${failed!.id}/yeniden`)).status).toBe(403);
    const rt = await y.post(`/api/bildirimler/teslimler/${failed!.id}/yeniden`);
    expect(rt.status).toBe(200);
    expect(rt.body.retry).toBe(1);
    expect((await y.post(`/api/bildirimler/teslimler/${failed!.id}/yeniden`)).status).toBe(409);
  });

  it('yetki ve izolasyon: patron kapalı, finans çalışanı çalıştıramaz, başka müşteri görmez', async () => {
    const t = await freshTenant('bildirim-yetki');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const f = await login(app, `finans1@${t.slug}.test`);
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.get('/api/bildirimler')).status).toBe(403);
    // Finansal yanıtlar önbelleğe alınmaz
    expect((await y.get('/api/bildirimler')).headers['cache-control']).toBe('private, no-store');
    expect((await p.get('/api/bildirimler/sayac')).status).toBe(403);
    expect((await f.post('/api/bildirimler/calistir').send({})).status).toBe(403);
    expect((await f.get('/api/bildirimler/teslimler')).status).toBe(403);
    await y.post('/api/bildirimler/deneme');
    const id = ((await y.get('/api/bildirimler')).body.items as N[])[0].id;
    const t2 = await freshTenant('bildirim-yetki2');
    const o = await login(app, `yonetici@${t2.slug}.test`);
    expect(((await o.get('/api/bildirimler?durum=tumu')).body.items as N[]).some((n) => n.id === id)).toBe(false);
    expect((await o.post(`/api/bildirimler/${id}/okundu`)).status).toBe(404);
  });

  it('kullanıcı tercihleri: kapalı kanal ve tür dışarı gönderilmez (uygulama içi kalır), deneme etkilenmez; geçmiş ve teslim filtresi', async () => {
    const t = await freshTenant('bildirim-tercih');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const p = await login(app, `patron@${t.slug}.test`);
    const svc = app.get(NotificationsService);
    const settings = { unitPricePct: 15, totalPct: 30, estimatePct: 20, minEffect: 100, digestHour: 9, reminderDays: [7, 3, 1, 0], escalateDays: 3, emailEnabled: true, pushEnabled: true };
    expect((await y.put('/api/kontrol-ayarlari').send(settings)).status).toBe(200);
    expect((await y.post('/api/bildirimler/telefon-abonelik').send({ endpoint: `https://push.example.test/${key()}`, keys: { p256dh: 'BPk1234567890abcdef', auth: 'auth123456' } })).status).toBe(201);
    expect((await y.get('/api/bildirimler/tercihler')).body).toMatchObject({ email: true, push: true, mutedKinds: [] });
    expect((await y.put('/api/bildirimler/tercihler').send({ email: false, push: true, mutedKinds: ['TEST'] })).status).toBe(400);
    expect((await y.put('/api/bildirimler/tercihler').send({ email: false, push: true, mutedKinds: ['DIGEST'] })).status).toBe(200);
    expect((await p.get('/api/bildirimler/tercihler')).status).toBe(403);

    const before = svc.captured.length;
    await y.post('/api/bildirimler/calistir').send({ digest: true });
    const hist = (await y.get('/api/bildirimler/gecmis')).body as { kind: string; deliveries: { channel: string; status: string; lastError: string | null }[] }[];
    const digest = hist.find((n) => n.kind === 'DIGEST');
    expect(digest).toBeTruthy();
    // Özet uygulama içinde var; e-posta kanal tercihiyle, telefon tür tercihiyle gönderilmedi
    expect(digest!.deliveries.find((d) => d.channel === 'EMAIL')).toMatchObject({ status: 'SKIPPED', lastError: 'Kullanıcı tercihi: e-posta kapalı' });
    expect(digest!.deliveries.find((d) => d.channel === 'PUSH')).toMatchObject({ status: 'SKIPPED', lastError: 'Kullanıcı tercihi: bu bildirim türü dış kanallarda kapalı' });
    // Yöneticiye dış kanaldan hiçbir şey gitmedi (patronların toplu özeti kendi tercihleriyle ayrıca gider)
    expect(svc.captured.slice(before).filter((m) => !m.to.startsWith('patron')).length).toBe(0);
    // Deneme bildirimi tercihten etkilenmez ve yalnız çağırana gider
    const beforeTest = svc.captured.length;
    const d = await y.post('/api/bildirimler/deneme');
    expect(d.body.sent).toBe(2);
    const sent = svc.captured.slice(beforeTest);
    expect(sent.every((m) => m.to.includes('push.example.test') || m.to === `yonetici@${t.slug}.test`)).toBe(true);
    const log = (await y.get('/api/bildirimler/teslimler?durum=SKIPPED')).body;
    expect(log.items.every((x: { status: string }) => x.status === 'SKIPPED')).toBe(true);
    expect(log.counts.SKIPPED).toBeGreaterThanOrEqual(2);
    expect(log.counts.SENT).toBeGreaterThanOrEqual(2);
    expect((await y.get('/api/bildirimler/teslimler?durum=YANLIS')).status).toBe(400);
  });
});
