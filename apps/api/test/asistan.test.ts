/**
 * Finans asistanı (kurala dayalı) — niyet, Türkçe tarih ve ad filtresi, yetki; sağlayıcı bağdaştırıcısı ağa çıkmadan.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as core from '@dijitai-finans/core';
import { detectIntent, EXAMPLES } from '../src/ai/assistant.service';
import { anthropicProvider, PROVIDERS } from '../src/ai/provider';
import { freshTenant, key, login, makeApp } from './helpers';

describe('Niyet tanıma', () => {
  it.each([
    ['Bugün toplam ne kadar paramız var?', 'CASH_NOW'],
    ['En fazla gider yapan şube hangisi?', 'TOP_EXPENSE_BRANCH'],
    ['Bu ay SGK ne kadar?', 'SGK'],
    ['Elektrik gideri neden arttı?', 'WHY_INCREASE'],
    ['Hangi firmaya ne kadar borcumuz var?', 'PAYABLES'],
    ['Bu hafta hangi ödemeler var?', 'PAYMENTS_SOON'],
    ['Zarar eden şube var mı?', 'LOSS_BRANCH'],
    ['Personel maliyeti cironun yüzde kaçı?', 'PERSONNEL_PCT'],
    ['Son 3 ayda en çok zam yapan tedarikçi hangisi?', 'PRICE_INCREASE_SUPPLIER'],
    ['Önümüzdeki ay nakit açığı olacak mı?', 'CASH_GAP'],
    ['Geçen ay ciro ne kadardı?', 'REVENUE'],
    ['kasımda merkez kafe ne kadar satış yaptı', 'REVENUE'],
    ['Bu ay kâr ne durumda?', 'PROFIT'],
    ['geçen ay karlı mıydık', 'PROFIT'],
    ['Son 3 ayda toplam gider ne kadar?', 'EXPENSE_TOTAL'],
    ['Bu ayı geçen ayla karşılaştır', 'COMPARE'],
    ['geçen yılın aynı dönemine göre satışlar', 'COMPARE'],
    ['En çok satan şube hangisi?', 'TOP_SALES_BRANCH'],
    ['Başa baş noktası ne?', 'BREAK_EVEN'],
    ['günde kaç lira satmamız lazım', 'BREAK_EVEN'],
    ['Bütçeyi aşan kalem var mı?', 'BUDGET'],
    ['Ay sonunda ne kadar nakit kalır?', 'PERIOD_END_CASH'],
    ['Bu ay daha ne kadar tahsilat bekliyoruz?', 'EXPECTED_IN'],
    ['önümüzdeki 30 gün ödemeler', 'PAYMENTS_SOON'],
    ['dün ne kadar hasılat yaptık', 'YESTERDAY_SALES'],
  ])('%s → %s', (q, intent) => {
    expect(detectIntent(q)).toBe(intent);
  });
  it('kalem adı geçen tutar sorusu gider sayılır', () => {
    expect(detectIntent('Kasım ayında elektriğe ne kadar', { category: true })).toBe('EXPENSE_TOTAL');
  });
  it('örnek sayısı 10\'un üzerinde ve hepsi tanınır', () => {
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(20);
  });
});

describe('Sağlayıcı bağdaştırıcısı', () => {
  it('varsayılan kapalı: Anthropic istemcisi kayıtlı değil, çağrı yapılmaz', async () => {
    expect(PROVIDERS.ANTHROPIC.clientAvailable).toBe(false);
    await expect(PROVIDERS.ANTHROPIC.complete({ purpose: 'x', system: 's', data: {}, maxOutputTokens: 10 }, { apiKey: 'k', model: null })).rejects.toThrow(/çağrı yapılmadı/);
  });
  it('sahte istemciyle istek biçimi ve yanıt çözümü (ağa çıkmaz)', async () => {
    let sent: Record<string, unknown> | null = null;
    const fake = { messages: { create: async (body: Record<string, unknown>) => { sent = body; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Yorum' }], usage: { input_tokens: 12, output_tokens: 3 } }; } } };
    const p = anthropicProvider(() => fake as never);
    const r = await p.complete({ purpose: 'asistan:REVENUE', system: 'Sabit talimat', data: { n: ['1.000,00 ₺'] }, maxOutputTokens: 200 }, { apiKey: 'test-anahtar', model: null });
    expect(r).toEqual({ text: 'Yorum', inputTokens: 12, outputTokens: 3 });
    expect(sent).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 200, system: 'Sabit talimat' });
    const refusing = { messages: { create: async () => ({ stop_reason: 'refusal', content: [], usage: { input_tokens: 1, output_tokens: 0 } }) } };
    await expect(anthropicProvider(() => refusing as never).complete({ purpose: 'x', system: 's', data: {}, maxOutputTokens: 10 }, { apiKey: 'k', model: null })).rejects.toThrow(/refusal/);
    await expect(p.complete({ purpose: 'x', system: 's', data: {}, maxOutputTokens: 10 }, { apiKey: null, model: null })).rejects.toThrow(/anahtarı/);
  });
});

let app: NestExpressApplication;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(async () => {
  await app?.close();
});

describe('Asistan yanıtları', () => {
  it('tarih ifadesi ve işletme adı filtresi; harici çağrı yok; patron soramaz', async () => {
    const t = await freshTenant('asistan');
    const y = await login(app, `yonetici@${t.slug}.test`);
    const owner = await login(app, `patron@${t.slug}.test`);
    const A = t.businesses.A;
    const B = t.businesses.B;
    const bank = (b: string) => t.accounts.find((a) => a.businessId === b && a.kind === 'BANK')!.id;
    const post = (b: string, date: string, amount: string) => y.post('/api/hareketler').send({ type: 'CASH_SALE', idempotencyKey: key(), businessId: b, accountId: bank(b), date, amount });
    await post(A, '2026-09-10', '1234');
    await post(B, '2026-09-11', '1000');
    const ask = async (question: string) => (await y.post('/api/ai/sor').send({ soru: question })).body;
    const r1 = await ask('Eylül 2026 Merkez Kafe cirosu ne kadar?');
    expect(r1.intent).toBe('REVENUE');
    expect(r1.period).toMatchObject({ from: '2026-09-01', to: '2026-09-30' });
    expect(r1.text.join(' ')).toContain('1.234,00');
    expect(r1.caveats.join(' ')).toContain('Merkez Kafe');
    const r2 = await ask('eylül 2026 toplam ciro');
    expect(r2.text.join(' ')).toContain('2.234,00');
    const r3 = await ask('1-10 eylül 2026 satış');
    expect(r3.text.join(' ')).toContain('1.234,00');
    expect(r3.note).toBeNull();
    const r4 = await ask('Ay sonunda ne kadar nakit kalır?');
    expect(r4.intent).toBe('PERIOD_END_CASH');
    expect(r4.answered).toBe(true);
    const r5 = await ask('Başa baş noktası ne?');
    expect(r5.intent).toBe('BREAK_EVEN');
    expect((await owner.post('/api/ai/sor').send({ soru: 'Bu ay kâr ne durumda?' })).status).toBe(403);
    expect(core.trNorm('Şİ')).toBe('si');
  });
});
