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
  /** Kalıcı parola deneme sınırı (hesap bazında, login_event): pencere içinde bu kadar hatadan sonra geçici kilit */
  PASSWORD_FAIL_LIMIT: z.coerce.number().int().min(3).max(50).default(10),
  PASSWORD_FAIL_WINDOW_MIN: z.coerce.number().int().min(1).max(240).default(15),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  /** Yalnız geliştirme/test: sentetik müşteri ve test girişi. Üretimde reddedilir. */
  ALLOW_TEST_LOGIN: z.enum(['true', 'false']).default('false'),
  MAX_UPLOAD_MB: z.coerce.number().default(10),
  APP_TIMEZONE: z.string().default('Europe/Istanbul'),
  /** Bildirim zamanlayıcısı (günlük kontrol, yönetici özeti, teslim kuyruğu). Testte kapalı. */
  NOTIFY_SCHEDULER: z.enum(['on', 'off']).default('off'),
  /** Belge okuma (OCR) özellik bayrağı. Kapalıyken okuma kuyruğa alınmaz, ekrandan da açılamaz. Sunucu belleği ölçülmeden açılmaz. */
  OCR_ENABLED: z.enum(['on', 'off']).default('off'),
  /** Kontrollü okuma (Paket 05 ölçümü: tek belge ~90–185 MB ek, 3 eşzamanlı ~480 MB). Ayrı süreçte, sırayla. */
  OCR_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  OCR_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(60000),
  OCR_MAX_RSS_MB: z.coerce.number().int().min(128).max(4096).default(400),
  OCR_MIN_FREE_MB: z.coerce.number().int().min(0).max(65536).default(700),
  OCR_MAX_PIXELS: z.coerce.number().int().min(100000).max(100000000).default(16000000),
  /** Paket 09.4: taranmış PDF'te okunacak en çok sayfa */
  OCR_MAX_PDF_PAGES: z.coerce.number().int().min(1).max(20).default(5),
  /** Paket 09.5: OCR test merkezi (kayıt oluşturmaz). Üretimde ayrıca açılmalıdır. */
  OCR_LAB_ENABLED: z.enum(['on', 'off']).default('off'),
  /** Paket 09.14: inline = okuma işleri API sürecinde; worker = ayrı okuma servisi (dist/ocr-worker.js) işler, API işlemez */
  OCR_MODE: z.enum(['inline', 'worker']).default('inline'),
  NOTIFY_INTERVAL_MIN: z.coerce.number().int().min(1).max(120).default(15),
  /** capture: hiçbir şey dışarı gönderilmez (geliştirme/test). live: yalnız üretimde, tanımlı kanallar gönderilir. */
  NOTIFY_TRANSPORT: z.enum(['capture', 'live']).default('capture'),
  /** E-posta (SMTP) — boşsa e-posta kanalı kapalı */
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  /** Telefon bildirimi (Web Push, VAPID) — boşsa telefon bildirimi kapalı */
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  /** Bağlantı ayarlarındaki gizli değerlerin şifreleme anahtarı (32 bayt, base64). Boşsa JWT_SECRET'tan türetilir. */
  SECRETS_KEY: z.string().optional(),
  /** Paket 06: yedek, geri yükleme ve kaynak durum dosyalarının dizini (sunucuda /var/lib/dijitai-finans/ops). Boşsa izleme kurulmadı sayılır. */
  OPS_STATUS_DIR: z.string().optional(),
  /** Dijitai AI: günlük özet saatinde kurala dayalı denetçileri çalıştır (harici çağrı yapmaz) */
  AI_SCHEDULE: z.enum(['on', 'off']).default('on'),
  /** Sistem uyarılarının gideceği müşteriler (virgülle kimlik). Boşsa ve tek müşteri varsa o müşterinin yöneticileri. */
  OPS_ALERT_TENANT_IDS: z.string().optional(),
  BACKUP_MAX_AGE_HOURS: z.coerce.number().min(1).max(240).default(26),
  /** Paket 10.2: saatlik yedek etkinse kurtarma noktası hedefi (dk; aşılınca uyarı) ve kritik sınır (dk). Veri anına göre ölçülür. */
  RPO_TARGET_MINUTES: z.coerce.number().int().min(15).max(1440).default(60),
  RPO_CRITICAL_MINUTES: z.coerce.number().int().min(30).max(2880).default(120),
  /** Hedef aşımı bildirimi için pay (dk): zamanında çalışan saatlik yedeğin yükleme süresi her saat bildirim üretmesin. Ekranda pay uygulanmaz. */
  RPO_NOTIFY_GRACE_MINUTES: z.coerce.number().int().min(0).max(60).default(5),
  RESTORE_TEST_MAX_AGE_HOURS: z.coerce.number().min(1).max(720).default(50),
  DISK_WARN_PCT: z.coerce.number().min(50).max(99).default(85),
  MEM_WARN_AVAIL_MB: z.coerce.number().min(0).max(65536).default(500),
  /** Bildirim bağlantılarında kullanılacak adres (ör. https://finans.dijitai.tr) */
  PUBLIC_URL: z.string().optional(),
  /** Paket 09.23: kişisel kartla açılan oturumun en uzun süresi (saat). Ortak cihazda ayrıca 10 dk hareketsizlikte çıkış yapılır. */
  CARD_SESSION_HOURS: z.coerce.number().min(1).max(24).default(12),
  /** Paket 09.23: geçiş anahtarı (WebAuthn) alan adı ve kökeni. Boşsa PUBLIC_URL'den, o da yoksa localhost:3000'den türetilir. */
  WEBAUTHN_RP_ID: z.string().optional(),
  WEBAUTHN_ORIGIN: z.string().optional(),
  /** Paket 09.23: hızlı giriş (kart, yetkili cihaz, geçiş anahtarı). off iken bu uçlar kapalıdır; parola girişi etkilenmez. */
  QUICK_LOGIN: z.enum(['on', 'off']).default('on'),
  /** Paket 09.23: hızlı giriş uçlarında IP başına dakikalık üst sınır (şubeler ortak çıkış IP'si kullanabilir) */
  QUICK_LOGIN_IP_PER_MIN: z.coerce.number().int().min(10).max(100000).default(120),
  /** Paket 09.30: NFC kart simülatörü (yalnız geliştirme/test; üretimde açılamaz). Boşsa üretim dışında açık. */
  NFC_SIMULATOR: z.enum(['on', 'off']).optional(),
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
    if (c.NOTIFY_TRANSPORT === 'live' && c.VAPID_PUBLIC_KEY && !c.VAPID_PRIVATE_KEY) throw new Error('VAPID_PRIVATE_KEY eksik');
    if (c.SECRETS_KEY && Buffer.from(c.SECRETS_KEY, 'base64').length !== 32) throw new Error('SECRETS_KEY 32 baytlık base64 olmalı (openssl rand -base64 32)');
    if (c.NFC_SIMULATOR === 'on') throw new Error('Üretimde NFC simülatörü açılamaz (NFC_SIMULATOR=on reddedildi)');
    if (/finans_owner|postgres:/.test(c.DATABASE_URL)) throw new Error('Uygulama sahip/süper kullanıcı rolüyle bağlanamaz; finans_app kullanın');
  }
  c.NFC_SIMULATOR ??= c.NODE_ENV === 'production' ? 'off' : 'on';
  // Test ve geliştirmede gerçek gönderim yapılmaz
  if (c.NODE_ENV !== 'production') c.NOTIFY_TRANSPORT = 'capture';
  return c;
}
export const CONFIG = 'APP_CONFIG';
