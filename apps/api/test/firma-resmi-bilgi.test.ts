/** Firma kartı resmî bilgileri: vergi numarası doğrulaması, düzeltme/tarihçe, yetki ve müşteri ayrımı. Sentetik veri. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { freshTenant, login, makeApp } from './helpers';

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

/** Sentetik, sağlama hanesi geçerli numara üretir */
function vkn(base: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const t = (Number(base[i]) + 9 - i) % 10;
    const m = (t * 2 ** (9 - i)) % 9;
    sum += t !== 0 && m === 0 ? 9 : m;
  }
  return base + ((10 - (sum % 10)) % 10);
}
const VKN = vkn('123456789');
const body = (over: Record<string, unknown> = {}) => ({
  legalName: 'Örnek Turizm Ltd. Şti.', taxId: VKN, taxOffice: 'Örnek V.D.', address: 'Örnek Mah. 1', email: 'firma@ornek.test',
  validFrom: '2027-01-01', verificationStatus: 'UNVERIFIED', ...over,
});

describe('Firma resmî bilgileri', () => {
  it('kaydeder, aynı tarihte düzeltir, ileri tarihte tarihçe açar; geçersiz numarayı ve erken tarihi reddeder', async () => {
    const t = await freshTenant('resmibilgi');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const created = await admin.post('/api/isletmeler').send({ name: 'Resmî Bilgi Denemesi', shortName: 'Deneme' });
    const id = created.body.id as string;
    const url = `/api/isletmeler/${id}/hukuki-eslesme`;
    const get = async () => ((await admin.get('/api/isletmeler')).body as { id: string; legal: Record<string, unknown>; legalHistory: unknown[] }[]).find((b) => b.id === id)!;

    const wrong = VKN.slice(0, 9) + ((Number(VKN[9]) + 1) % 10);
    expect((await admin.post(url).send(body({ taxId: wrong }))).status).toBe(400);
    expect((await admin.post(url).send(body({ taxId: '12345' }))).status).toBe(400);
    expect((await admin.post(url).send(body({ taxId: '', verificationStatus: 'VERIFIED' }))).status).toBe(400);
    expect(await t.db.legalEntityMapping.count({ where: { businessId: id } })).toBe(0);

    expect((await admin.post(url).send(body({ taxId: `${VKN.slice(0, 3)} ${VKN.slice(3, 6)} ${VKN.slice(6)}` }))).status).toBe(201);
    expect((await get()).legal).toMatchObject({ taxId: VKN, taxIdLast4: VKN.slice(-4), taxOffice: 'Örnek V.D.', address: 'Örnek Mah. 1', email: 'firma@ornek.test', status: 'UNVERIFIED' });

    // Aynı başlangıç tarihi: yazım düzeltmesi, ikinci kayıt açılmaz, önceki değer denetimde
    expect((await admin.post(url).send(body({ address: 'Örnek Mah. 2', verificationStatus: 'VERIFIED' }))).status).toBe(201);
    expect((await get()).legalHistory).toHaveLength(1);
    const audit = await t.db.auditLog.findFirst({ where: { tenantId: t.tenantId, action: 'business.legal.correct' } });
    expect(audit?.data).toMatchObject({ before: { address: 'Örnek Mah. 1', verificationStatus: 'UNVERIFIED' } });

    expect((await admin.post(url).send(body({ validFrom: '2026-06-01' }))).status).toBeGreaterThanOrEqual(400);
    expect((await admin.post(url).send(body({ legalName: 'Yeni Unvan A.Ş.', validFrom: '2027-03-01' }))).status).toBe(201);
    const after = await get();
    expect(after.legal.legalName).toBe('Yeni Unvan A.Ş.');
    expect(after.legalHistory).toHaveLength(2);
    expect(after.legalHistory[1]).toMatchObject({ legalName: 'Örnek Turizm Ltd. Şti.', validTo: '2027-02-28' });
  });

  it('finans çalışanı ve patron yazamaz; patron okuyamaz; başka müşterinin firmasına yazılamaz', async () => {
    const t = await freshTenant('resmiyetki');
    const other = await freshTenant('resmidiger');
    const url = `/api/isletmeler/${t.businesses.A}/hukuki-eslesme`;
    for (const who of ['finans1', 'patron']) expect((await (await login(app, `${who}@${t.slug}.test`)).post(url).send(body())).status).toBe(403);
    expect((await (await login(app, `patron@${t.slug}.test`)).get('/api/isletmeler')).status).toBe(403);
    expect((await (await login(app, `yonetici@${other.slug}.test`)).post(url).send(body())).status).toBe(404);
    expect(await t.db.legalEntityMapping.count({ where: { businessId: t.businesses.A, taxId: { not: null } } })).toBe(0);
  });

  it('şube kasası yalnız şubenin bağlı olduğu firmada açılır', async () => {
    const t = await freshTenant('subekasa');
    const admin = await login(app, `yonetici@${t.slug}.test`);
    const link = (await t.db.branchAssignment.findFirst({ where: { tenantId: t.tenantId, validTo: null } }))!;
    const wrong = Object.values(t.businesses).find((id) => id !== link.businessId)!;
    const send = (businessId: string) => admin.post('/api/hesaplar').send({ businessId, branchId: link.branchId, kind: 'CASH', name: 'Yeni şube kasası' });
    expect((await send(wrong)).body.code ?? (await send(wrong)).body.error?.code).toBe('BRANCH_BUSINESS_MISMATCH');
    const made = await send(link.businessId);
    expect(made.status).toBe(201);
    expect((await t.db.moneyAccount.findUnique({ where: { id: made.body.id } }))?.branchId).toBe(link.branchId);
  });
});
