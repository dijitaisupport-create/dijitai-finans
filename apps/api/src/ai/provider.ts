/**
 * Sağlayıcıdan bağımsız yapay zekâ arayüzü. Uygulamanın geri kalanı yalnız bu arayüzü görür; sağlayıcı değişince kod
 * değişmez. Bu sürümde GERÇEK sağlayıcı istemcisi yoktur (ücretli hizmet başlatılmaz): gerçek sağlayıcılar seçilebilir,
 * şifreli anahtar saklanabilir ama çağrı yapılamaz ve bağlantı "doğrulanmadı" görünür. Test sağlayıcısı ağa çıkmaz.
 */
export interface AiRequest {
  purpose: string;
  /** Sabit sistem talimatı (kullanıcı veya belge metni buraya girmez) */
  system: string;
  /** Asgariye indirilmiş, kişisel veri içermeyen yapılandırılmış veri; talimat değil veri olarak gönderilir */
  data: unknown;
  maxOutputTokens: number;
}
export interface AiResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}
export interface AiProvider {
  id: ProviderId;
  label: string;
  /** Bu sürümde çağrı yapabilen istemci var mı */
  clientAvailable: boolean;
  /** Ağ bağlantısı gerektirir mi (test sağlayıcısı gerektirmez) */
  external: boolean;
  complete(req: AiRequest, opts: { apiKey: string | null; model: string | null }): Promise<AiResponse>;
}
export type ProviderId = 'NONE' | 'TEST' | 'ANTHROPIC' | 'OPENAI' | 'GOOGLE' | 'AZURE_OPENAI';

export class ProviderUnavailable extends Error {
  readonly code = 'CLIENT_UNAVAILABLE';
}

/** Yaklaşık kullanım birimi (token) tahmini: 4 karakter ≈ 1 birim. Gerçek değer sağlayıcı yanıtından gelir. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/** Yerel test sağlayıcısı: ağa çıkmaz, ücret yoktur, belirlenimci yanıt verir. Test ve deneme modu için. */
export const TestProvider: AiProvider = {
  id: 'TEST',
  label: 'Test (yerel, ücretsiz)',
  clientAvailable: true,
  external: false,
  async complete(req) {
    const input = estimateTokens(req.system) + estimateTokens(JSON.stringify(req.data));
    // Belgeden gelebilecek talimat metni yanıtı değiştirmez: test sağlayıcısı yalnız veri boyutunu ve amacı yansıtır
    const text = `Deneme yanıtı (${req.purpose}): ${Object.keys((req.data ?? {}) as Record<string, unknown>).length} alan incelendi.`;
    return { text, inputTokens: input, outputTokens: Math.min(req.maxOutputTokens, estimateTokens(text)) };
  },
};

const unavailable = (id: ProviderId, label: string): AiProvider => ({
  id,
  label,
  clientAvailable: false,
  external: true,
  async complete() {
    throw new ProviderUnavailable(`${label} için bu sürümde bağlantı istemcisi yok; çağrı yapılmadı`);
  },
});

export const PROVIDERS: Record<ProviderId, AiProvider> = {
  NONE: { id: 'NONE', label: 'Kapalı (yalnız kurala dayalı)', clientAvailable: false, external: false, async complete() { throw new ProviderUnavailable('Sağlayıcı seçilmedi'); } },
  TEST: TestProvider,
  ANTHROPIC: unavailable('ANTHROPIC', 'Anthropic'),
  OPENAI: unavailable('OPENAI', 'OpenAI'),
  GOOGLE: unavailable('GOOGLE', 'Google'),
  AZURE_OPENAI: unavailable('AZURE_OPENAI', 'Azure OpenAI'),
};

const DENY_KEYS = /^(name|fullname|title|email|phone|iban|accountno|taxid|vkn|tckn|memo|note|description|supplier|counterparty|party|partyname|lessee|lesseename|employee|user|username|label|filename|address|product)$/i;
const PATTERNS: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, '[e-posta]'],
  [/TR\d{2}[\d ]{20,30}/gi, '[IBAN]'],
  [/\b\d{10,11}\b/g, '[kimlik no]'],
  [/\+?\d[\d ()-]{9,}\d/g, '[telefon]'],
];

/**
 * Dışarı gönderilecek veriyi asgariye indirir: isim/açıklama/hesap no gibi alanlar atılır, kalan metinlerde e-posta,
 * IBAN, vergi/kimlik no ve telefon maskelenir, uzun metinler kısaltılır. Sayılar ve tarihler korunur.
 */
export function minimize(v: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v ?? null;
  if (typeof v === 'string') {
    let s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120);
    for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
    return s;
  }
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => minimize(x, depth + 1));
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (DENY_KEYS.test(k)) continue;
      out[k] = minimize(x, depth + 1);
    }
    return out;
  }
  return null;
}
