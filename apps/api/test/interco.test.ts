/**
 * Grup içi eşleştirme — gerçek PostgreSQL + HTTP API, sentetik veri.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, key, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

type T = Awaited<ReturnType<typeof freshTenant>>;
const bankOf = (t: T, businessId: string) => t.accounts.find((a) => a.businessId === businessId && a.kind === 'BANK')!.id;
type Cand = { out: { journalId: string; date: string; businessId: string }; in: { journalId: string; businessId: string }; reasons: string[]; confidence: string; ambiguous: boolean };
type Pair = { aId: string; bId: string; aBalance: string | null; bBalance: string | null; difference: string | null };
const balance = async (agent: Awaited<ReturnType<typeof login>>, accountId: string, asOf: string) =>
  ((await agent.get(`/api/hesaplar?asOf=${asOf}`)).body.accounts as { id: string; balance: string }[]).find((a) => a.id === accountId)!.balance;

describe('Grup içi eşleştirme', () => {
  it('iki işletmenin bankasında ayrı görünen virman eşleşir: gelir ve gider kalkar, banka bakiyeleri aynı kalır, grup içi cari sıfırlanır', async () => {
    const t = await freshTenant('grupici');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const [A, B] = [t.businesses.A, t.businesses.B];
    const bName = (await t.db.business.findUniqueOrThrow({ where: { id: B } })).shortName;
    const post = (b: object) => admin.post('/api/hareketler').send({ idempotencyKey: key(), ...b });
    // Banka aktarımında yanlış sınıflanmış iki taraf: A'da gider, B'de satış
    const out = await post({ type: 'EXPENSE_PAID', businessId: A, date: '2025-04-10', amount: '20000', accountId: bankOf(t, A), category: 'Temizlik', memo: `Virman ${bName}` });
    expect(out.status).toBe(201);
    const inn = await post({ type: 'CASH_SALE', businessId: B, activityId: t.activities.find((a) => a.code === 'PARKING')!.id, date: '2025-04-11', amount: '20000', accountId: bankOf(t, B) });
    expect(inn.status).toBe(201);
    const bankA0 = await balance(admin, bankOf(t, A), '2025-04-30');
    const bankB0 = await balance(admin, bankOf(t, B), '2025-04-30');
    const p0 = (await admin.get(`/api/panel?compare=custom&from=2025-04-01&to=2025-04-30`)).body;

    const v = (await admin.get('/api/grup-ici?from=2025-04-01&to=2025-04-30')).body;
    const c = (v.candidates as Cand[]).find((x) => x.out.journalId === out.body.id && x.in.journalId === inn.body.id)!;
    expect(c).toBeTruthy();
    expect(c.confidence).toBe('HIGH');
    expect(c.reasons).toContain('1 gün arayla');
    expect(v.canMatch).toBe(true);

    // Eksik açıklama reddedilir, tekrar deneme ikinci kayıt üretmez
    expect((await admin.post('/api/grup-ici/eslestir').send({ outJournalId: out.body.id, inJournalId: inn.body.id, purpose: '' })).status).toBe(400);
    const m = await admin.post('/api/grup-ici/eslestir').send({ outJournalId: out.body.id, inJournalId: inn.body.id, purpose: 'Nisan fon aktarımı' });
    expect(m.status).toBe(201);
    expect(m.body.created).toBe(true);
    const again = await admin.post('/api/grup-ici/eslestir').send({ outJournalId: out.body.id, inJournalId: inn.body.id, purpose: 'Nisan fon aktarımı' });
    expect(again.body.created).toBe(false);

    expect(await balance(admin, bankOf(t, A), '2025-04-30')).toBe(bankA0);
    expect(await balance(admin, bankOf(t, B), '2025-04-30')).toBe(bankB0);
    // Ara günde (10 Nisan sonu) A'nın B'den alacağı görünür; 11 Nisan'dan sonra iki taraf kapanır
    const mid = ((await admin.get('/api/grup-ici?from=2025-04-01&to=2025-04-10')).body.pairs as Pair[]).find((p) => [p.aId, p.bId].includes(A) && [p.aId, p.bId].includes(B))!;
    expect(mid.difference).toBe('20000.00');
    const v2 = (await admin.get('/api/grup-ici?from=2025-04-01&to=2025-04-30')).body;
    expect((v2.pairs as Pair[]).find((p) => [p.aId, p.bId].includes(A) && [p.aId, p.bId].includes(B))?.difference ?? '0.00').toBe('0.00');
    expect((v2.candidates as Cand[]).some((x) => x.out.journalId === out.body.id)).toBe(false);

    const p1 = (await admin.get(`/api/panel?compare=custom&from=2025-04-01&to=2025-04-30`)).body;
    expect(Number(p0.kpis.netRevenue.current) - Number(p1.kpis.netRevenue.current)).toBe(20000);
    expect(Number(p0.kpis.opex.current) - Number(p1.kpis.opex.current)).toBe(20000);
    const tr = ((await admin.get('/api/transferler')).body as { id: string; verificationStatus: string; kind: string }[]).find((x) => x.id === m.body.transferId)!;
    expect(tr).toMatchObject({ kind: 'INTERCO', verificationStatus: 'VERIFIED' });
  });

  it('eşleşme değil denen çift tekrar önerilmez; tutarı farklı çift eşleştirilemez; onay izni olmayan eşleştiremez; kapsam dışı işletme görünmez; patron erişemez', async () => {
    const t = await freshTenant('grupici2');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const f2 = await login(app, `finans2@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const [A, B, D] = [t.businesses.A, t.businesses.B, t.businesses.D];
    const post = (b: object) => admin.post('/api/hareketler').send({ idempotencyKey: key(), ...b });
    const park = t.activities.find((a) => a.code === 'PARKING')!.id;
    const o1 = (await post({ type: 'EXPENSE_PAID', businessId: B, date: '2025-05-05', amount: '7000', accountId: bankOf(t, B), category: 'Temizlik' })).body.id;
    const i1 = (await post({ type: 'CASH_SALE', businessId: D, activityId: park, date: '2025-05-05', amount: '7000', accountId: bankOf(t, D) })).body.id;
    const i2 = (await post({ type: 'CASH_SALE', businessId: A, activityId: t.activities.find((a) => a.code === 'CAFE')!.id, date: '2025-05-06', amount: '7000', accountId: bankOf(t, A) })).body.id;
    const i3 = (await post({ type: 'CASH_SALE', businessId: D, activityId: park, date: '2025-05-05', amount: '6999', accountId: bankOf(t, D) })).body.id;

    const v = (await admin.get('/api/grup-ici?from=2025-05-01&to=2025-05-31')).body;
    const mine = (v.candidates as Cand[]).filter((c) => c.out.journalId === o1);
    expect(mine.map((c) => c.in.journalId).sort()).toEqual([i1, i2].sort());
    expect(mine.every((c) => c.ambiguous && c.confidence === 'REVIEW')).toBe(true);

    expect((await admin.post('/api/grup-ici/eslestir').send({ outJournalId: o1, inJournalId: i3, purpose: 'Deneme' })).status).toBe(422);
    // finans2 yalnız B ve D'yi görür, onay izni yok: aday görür (A tarafı hariç) ama eşleştiremez
    const fv = (await f2.get('/api/grup-ici?from=2025-05-01&to=2025-05-31')).body;
    expect(fv.canMatch).toBe(false);
    expect((fv.candidates as Cand[]).some((c) => c.in.businessId === A || c.out.businessId === A)).toBe(false);
    expect((fv.pairs as Pair[]).every((p) => p.difference === null || ([p.aId, p.bId].every((x) => x !== A)))).toBe(true);
    expect((await f2.post('/api/grup-ici/eslestir').send({ outJournalId: o1, inJournalId: i1, purpose: 'Deneme' })).status).toBe(403);
    expect((await f2.post('/api/grup-ici/ayir').send({ outJournalId: o1, inJournalId: i2 })).status).toBe(403);

    expect((await admin.post('/api/grup-ici/ayir').send({ outJournalId: o1, inJournalId: i2 })).status).toBe(201);
    const after = ((await admin.get('/api/grup-ici?from=2025-05-01&to=2025-05-31')).body.candidates as Cand[]).filter((c) => c.out.journalId === o1);
    expect(after.map((c) => c.in.journalId)).toEqual([i1]);
    expect(after[0].ambiguous).toBe(false);

    const o = await owner.get('/api/grup-ici');
    expect(o.status).toBe(403);
    expect(JSON.stringify(o.body)).not.toContain('7000');
  });
});
