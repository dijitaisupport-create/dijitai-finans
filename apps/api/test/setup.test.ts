import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { provisionTenant } from '../src/admin/provision';
import { activityCode } from '../src/org/org.controller';
import { key, login, makeApp, owner, secondTenant } from './helpers';

const PW = 'Kurulum-Rehberi-Testi-1';

describe('Kurulum rehberi: gerçek veriden adım durumu ve kaynak beyanı', () => {
  let app: NestExpressApplication;
  const db = owner();
  beforeAll(async () => { app = await makeApp(); });
  afterAll(async () => { await app.close(); await db.$disconnect(); });

  async function fresh() {
    const s = randomUUID().slice(0, 8);
    const email = `admin-${s}@rehber.ornek.tr`;
    const r = await provisionTenant(db, { tenantName: 'Rehber', slug: `rehber-${s}`, groupName: 'Rehber Grubu', admin: { email, name: 'Rehber Yönetici', password: PW } });
    return { ...r, a: await login(app, email, PW), s };
  }

  it('boş müşteride zorunlu adımlar bekliyor; tanımlar girildikçe adımlar tamamlanıyor ve panel veri gösteriyor', async () => {
    const { a } = await fresh();
    let d = (await a.get('/api/kurulum/durum')).body;
    const st = (k: string) => d.steps.find((x: { key: string }) => x.key === k).state;
    expect(st('isletmeler')).toBe('todo');
    expect(st('faaliyetler')).toBe('done'); // standart faaliyetler kurulumda açılır
    expect(st('subeler')).toBe('optional');
    expect(d.ready).toBe(false);

    const biz = (await a.post('/api/isletmeler').send({ name: 'Örnek Kafe İşletmesi', shortName: 'Örnek Kafe' })).body.id;
    const acc = (await a.post('/api/hesaplar').send({ businessId: biz, name: 'Ana kasa', kind: 'CASH' }));
    expect(acc.status).toBe(201);
    const op = await a.post('/api/hareketler').send({ type: 'OPENING', idempotencyKey: key(), businessId: biz, date: '2026-11-30', amount: '1500.00', accountId: acc.body.id });
    expect(op.status).toBe(201);
    const act = await a.post('/api/faaliyetler').send({ name: 'Çiçek satışı' });
    expect(act.body.code).toBe('CICEK_SATISI');
    expect((await a.post('/api/faaliyetler').send({ name: 'çiçek SATIŞI' })).status).toBe(409);
    const src = await a.post('/api/veri-kaynaklari').send({ businessId: biz, kind: 'COSTS', name: 'Luca maliyet kayıtları', coveredThrough: '2026-11-30' });
    expect(src.status).toBe(201);

    d = (await a.get('/api/kurulum/durum')).body;
    expect(st('isletmeler')).toBe('done');
    expect(st('hesaplar')).toBe('done');
    expect(st('acilis')).toBe('done');
    expect(st('kaynaklar')).toBe('done');
    expect(st('aktarim')).toBe('todo');

    const p = (await a.get('/api/panel?compare=custom&from=2026-12-01&to=2026-12-12')).body;
    expect(p.coverage.noData).toBeFalsy();
    expect(p.kpis.availableCash.current).toBe('1500.00'); // açılış bakiyesi nakittir
    expect(p.kpis.netRevenue.current).toBe('0.00'); // açılış gelir değildir
    const audit = await db.auditLog.findFirst({ where: { action: 'data_source.declare', entityId: src.body.id } });
    expect(audit?.data).toMatchObject({ kind: 'COSTS', to: '2026-11-30' });
  });

  it('kaynak beyanı: gelecek tarih, finans çalışanı, patron ve başka müşterinin işletmesi reddedilir', async () => {
    const { a, s } = await fresh();
    const biz = (await a.post('/api/isletmeler').send({ name: 'Beyan Testi', shortName: 'Beyan' })).body.id;
    expect((await a.post('/api/veri-kaynaklari').send({ businessId: biz, kind: 'BANK', name: 'Banka', coveredThrough: '2099-01-01' })).status).toBe(422);
    await a.post('/api/kullanicilar').send({ email: `fin-${s}@rehber.ornek.tr`, name: 'Finans', role: 'FINANCE_STAFF', password: PW, scopes: [{ businessId: biz }] });
    await a.post('/api/kullanicilar').send({ email: `pat-${s}@rehber.ornek.tr`, name: 'Patron', role: 'OWNER', password: PW, scopes: [{ businessId: biz }] });
    const f = await login(app, `fin-${s}@rehber.ornek.tr`, PW);
    expect((await f.post('/api/veri-kaynaklari').send({ businessId: biz, kind: 'BANK', name: 'Banka', coveredThrough: '2026-11-30' })).status).toBe(403);
    expect((await f.get('/api/kurulum/durum')).status).toBe(200);
    const o = await login(app, `pat-${s}@rehber.ornek.tr`, PW);
    expect((await o.get('/api/kurulum/durum')).status).toBe(403);
    expect((await o.get('/api/veri-kaynaklari')).status).toBe(403);
    const t2 = await secondTenant();
    const cross = await a.post('/api/veri-kaynaklari').send({ businessId: t2.businessId, kind: 'BANK', name: 'X', coveredThrough: '2026-11-30' });
    expect(cross.status).toBeGreaterThanOrEqual(400);
    expect(cross.status).toBeLessThan(500);
    expect(await db.dataSource.count({ where: { businessId: t2.businessId, name: 'X' } })).toBe(0);
    const d = (await a.get('/api/kurulum/durum')).body;
    expect(d.steps.find((x: { key: string }) => x.key === 'ekip').state).toBe('done');
  });

  it('faaliyet kodu Türkçe adlardan üretilir', () => {
    expect(activityCode('Kira geliri')).toBe('KIRA_GELIRI');
    expect(activityCode('Oto yıkama & bakım')).toBe('OTO_YIKAMA_BAKIM');
    expect(activityCode('ğ')).toBe('FAALIYET');
  });
});
