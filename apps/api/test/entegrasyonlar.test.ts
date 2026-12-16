/**
 * Paket 05: entegrasyon merkezi. Gerçek API erişimi olmayan bağlantı "bağlı" gösterilmez; istatistikler gerçek
 * aktarım kayıtlarından gelir; yetki ve kapsam sunucuda uygulanır. Gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp, secondTenant } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

interface Conn { kind: string; mode: string; status: { label: string; tone: string }; stats: null | { imported: number | null; duplicates: number | null; pending: number | null; lastSuccessAt: string | null; lastError: null | { message: string }; retry: null | { href: string } }; api: { attempts: number; lastError: string | null } }
const conn = (body: { businesses: { id: string; connections: Conn[] }[] }, biz: string, kind: string) => body.businesses.find((b) => b.id === biz)!.connections.find((c) => c.kind === kind)!;

describe('Entegrasyon merkezi', () => {
  it('işletme bazında 7 sistem; istatistikler aktarım kayıtlarından; API doğrulanmadan bağlı gösterilmez', async () => {
    const t = await freshTenant('entegrasyon');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const A = t.businesses.A;
    const r0 = await y.get('/api/entegrasyonlar');
    expect(r0.status).toBe(200);
    expect(r0.body.canEdit).toBe(true);
    const a0 = r0.body.businesses.find((b: { id: string }) => b.id === A);
    expect(a0.connections.map((c: Conn) => c.kind)).toEqual(['NETTEFATURA', 'LUCA', 'GENRESMAN', 'BANK', 'POS', 'MEAL_CARD', 'DEPO_OPERASYON']);
    expect(conn(r0.body, A, 'LUCA')).toMatchObject({ mode: 'FILE', status: { label: 'Henüz aktarım yok' } });
    expect(conn(r0.body, A, 'MEAL_CARD')).toMatchObject({ mode: 'NONE', stats: null });
    expect(JSON.stringify(r0.body)).not.toMatch(/"Bağlı"|Çalışıyor/);

    // Banka ekstresi aktarımları: biri işlendi (5 hareket, 2 mükerrer), biri önizlemede bekliyor, biri hatalı satırlı
    const bank = t.accounts.find((a) => a.businessId === A && a.kind === 'BANK')!;
    const mk = (status: 'COMMITTED' | 'PREVIEW', posted: number, dups: number, errors: number, at: Date) =>
      t.db.importBatch.create({ data: { tenantId: t.tenantId, moneyAccountId: bank.id, businessId: A, fileName: `ekstre-${posted}-${errors}.csv`, fileSha256: createHash('sha256').update(`${posted}${errors}${at.toISOString()}`).digest('hex'), fileKind: 'csv', sourceLabel: 'Banka ekstresi', mapping: {}, headers: [], status, postedCount: posted, duplicateCount: dups, errorCount: errors, createdAt: at, committedAt: status === 'COMMITTED' ? at : null } });
    await mk('COMMITTED', 5, 2, 0, new Date('2026-12-10T10:00:00Z'));
    const err = await mk('COMMITTED', 3, 0, 4, new Date('2026-12-11T10:00:00Z'));
    const pend = await mk('PREVIEW', 0, 0, 0, new Date('2026-12-12T10:00:00Z'));
    const r1 = await y.get(`/api/entegrasyonlar?businessId=${A}`);
    expect(r1.body.businesses).toHaveLength(1);
    const b = conn(r1.body, A, 'BANK');
    expect(b.stats).toMatchObject({ imported: 8, duplicates: 2, pending: 1, lastSuccessAt: '2026-12-11T10:00:00.000Z', lastError: { message: `${err.fileName}: 4 satır aktarılamadı` }, retry: { href: `/aktarim/${pend.id}` } });
    expect(b.status.label).toBe('Dosya ile aktarılıyor');

    // API seçilir: istemci yok → "Doğrulanmadı"; elle deneme dışarı istek göndermez, denemeyi kaydeder
    expect((await y.put(`/api/entegrasyonlar/${A}/nettefatura`).send({ mode: 'API', environment: 'TEST' })).status).toBe(200);
    const n1 = conn((await y.get('/api/entegrasyonlar')).body, A, 'NETTEFATURA');
    expect(n1).toMatchObject({ mode: 'API', status: { label: 'Doğrulanmadı', tone: 'warning' } });
    const tr = await y.post(`/api/entegrasyonlar/${A}/nettefatura/dene`);
    expect(tr.status).toBe(200);
    expect(tr.body).toMatchObject({ ok: false, verified: false });
    expect(tr.body.message).toContain('doğrulanamadı');
    const n2 = conn((await y.get('/api/entegrasyonlar')).body, A, 'NETTEFATURA');
    expect(n2.api.attempts).toBe(1);
    expect(n2.status.label).toBe('Doğrulanmadı');
    // Dosya yolunda "dene" yok (aktarım ekranından)
    expect((await y.post(`/api/entegrasyonlar/${A}/luca/dene`)).body.code).toBe('NOT_API');
    // Veritabanı da doğrulanmamış bağlantıyı "VERIFIED" yazdırmaz
    await expect(t.db.integrationConnection.updateMany({ where: { tenantId: t.tenantId, kind: 'NETTEFATURA' }, data: { apiState: 'VERIFIED' } })).rejects.toThrow();
    // Bilinmeyen tür ve geçersiz mod
    expect((await y.put(`/api/entegrasyonlar/${A}/xyz`).send({ mode: 'FILE' })).status).toBe(404);
    expect((await y.put(`/api/entegrasyonlar/${A}/luca`).send({ mode: 'CONNECTED' })).status).toBe(400);
    // Sır alanı kabul edilmez
    expect((await y.put(`/api/entegrasyonlar/${A}/luca`).send({ mode: 'API', password: 'x' })).status).toBe(400);
  });

  it('yetki ve kapsam: finans çalışanı görür ama değiştiremez, kapsam dışı işletme görünmez, patron ve başka müşteri erişemez', async () => {
    const t = await freshTenant('entegrasyon-yetki');
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const r = await f2.get('/api/entegrasyonlar');
    expect(r.status).toBe(200);
    expect(r.body.canEdit).toBe(false);
    expect(r.body.businesses.map((b: { id: string }) => b.id).sort()).toEqual([t.businesses.B, t.businesses.D].sort());
    expect((await f2.put(`/api/entegrasyonlar/${t.businesses.B}/luca`).send({ mode: 'NONE' })).status).toBe(403);
    expect((await f2.get(`/api/entegrasyonlar?businessId=${t.businesses.A}`)).body.businesses).toEqual([]);
    expect((await f2.post(`/api/entegrasyonlar/${t.businesses.A}/luca/dene`)).status).toBe(404);
    const p = await login(app, `patron@${t.slug}.test`);
    expect((await p.get('/api/entegrasyonlar')).status).toBe(403);
    const s2 = await secondTenant();
    const y2 = await login(app, `yonetici@${s2.slug}.test`);
    expect((await y2.put(`/api/entegrasyonlar/${t.businesses.A}/luca`).send({ mode: 'NONE' })).status).toBe(404);
    expect((await y2.get('/api/entegrasyonlar')).body.businesses.find((b: { id: string }) => b.id === t.businesses.A)).toBeUndefined();
  });
});
