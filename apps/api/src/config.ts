import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  HOST: z.string().default('127.0.0.1'),
  /** Kısıtlı uygulama rolü (finans_app) bağlantısı — RLS uygulanır */
  DATABASE_URL: z.string().url(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET en az 32 karakter olmalı'),
  SESSION_HOURS: z.coerce.number().min(1).max(72).default(10),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  /** Yalnız geliştirme/test: sentetik müşteri ve test girişi. Üretimde reddedilir. */
  ALLOW_TEST_LOGIN: z.enum(['true', 'false']).default('false'),
  MAX_UPLOAD_MB: z.coerce.number().default(10),
  APP_TIMEZONE: z.string().default('Europe/Istanbul'),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error('Ortam değişkenleri geçersiz: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  const c = parsed.data;
  if (c.NODE_ENV === 'production') {
    if (c.ALLOW_TEST_LOGIN === 'true') throw new Error('Üretimde test girişi açılamaz (ALLOW_TEST_LOGIN=true reddedildi)');
    if (c.COOKIE_SECURE !== 'true') throw new Error('Üretimde COOKIE_SECURE=true zorunlu');
    if (/finans_owner|postgres:/.test(c.DATABASE_URL)) throw new Error('Uygulama sahip/süper kullanıcı rolüyle bağlanamaz; finans_app kullanın');
  }
  return c;
}
export const CONFIG = 'APP_CONFIG';
