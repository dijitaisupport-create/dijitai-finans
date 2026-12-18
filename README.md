# Dijitai | Finans Kontrol Merkezi

Grup finans paneli ve Patron Özeti. Yönetim amaçlıdır; Luca ve Genresman kullanımının yerini almaz. Çalışma talimatı `CLAUDE.md`,
gösterge tanımları `FINANCIAL_RULES.md`, yayın planı `DEPLOYMENT.md`, ilerleme `PROGRESS.md`, kararlar `DECISIONS.md`.

## Yapı

```
packages/core   Saf TypeScript finans motoru (decimal.js): dönemler, kayıt şablonları, göstergeler, içe aktarım ayrıştırma
apps/api        NestJS 11 + Prisma 7 + PostgreSQL 16 (RLS, kısıtlı uygulama rolü)
apps/web        Next.js 16 + React 19, Dijitai tasarım tokenları ve ortak bileşenler
deploy/         systemd, Nginx, ortam şablonları, yedek/geri yükleme/kapasite betikleri (yayın yapılmadı)
docs/           Sentetik örnek aktarım dosyaları (CSV/XLSX, e-Fatura UBL-TR XML: docs/ornek-dosyalar/e-fatura)
```

## Gereksinimler

Node.js 22, pnpm 10 (`corepack enable`), PostgreSQL 16 (`btree_gist` eklentisi), uçtan uca testler için Chrome/Chromium.

## Yerel kurulum

```bash
pnpm install
# 1) Yerel roller (yalnız geliştirme makinesinde, örnek parolalar)
sudo -u postgres psql <<'SQL'
CREATE ROLE finans_owner LOGIN PASSWORD 'dev_owner_pw' CREATEDB;
CREATE ROLE finans_app   LOGIN PASSWORD 'dev_app_pw' NOBYPASSRLS CONNECTION LIMIT 40;
SQL
sudo -u postgres psql -d template1 -c 'CREATE EXTENSION IF NOT EXISTS btree_gist'
# 2) Ortam dosyası
cp apps/api/.env.example apps/api/.env
# 3) Geliştirme veritabanını sıfırdan kur + 12 aylık sentetik veri (yalnız localhost *_dev / *_test hedefinde çalışır)
pnpm --filter @dijitai-finans/core build
pnpm --filter @dijitai-finans/api db:reset-dev
```

### Ortam değişkenleri (`apps/api/.env.example`)

| Değişken | Açıklama |
|---|---|
| `DATABASE_URL` | Uygulamanın kısıtlı rolü (`finans_app`); RLS uygulanır |
| `DATABASE_OWNER_URL` | Yalnız migration ve sentetik veri için sahip rolü |
| `DB_POOL_MAX` | Bağlantı havuzu üst sınırı |
| `JWT_SECRET` | En az 32 karakter; gerçek değer depoya yazılmaz |
| `SESSION_HOURS`, `COOKIE_SECURE` | Oturum süresi; üretimde `COOKIE_SECURE=true` zorunlu |
| `ALLOW_TEST_LOGIN` | Üretimde `true` ise uygulama başlamaz |
| `APP_TIMEZONE` | `Europe/Istanbul` |
| `SECRETS_KEY` | Yönetim ekranından girilen SMTP parolası / VAPID özel anahtarı için 32 baytlık base64 anahtar (`openssl rand -base64 32`); boşsa `JWT_SECRET`'tan türetilir |
| `NOTIFY_SCHEDULER`, `NOTIFY_TRANSPORT` | Zamanlayıcı (bildirim kuyruğu ve belge okuma) `on`; dışarı gönderim `capture` (kapalı) / `live` |
| `AI_SCHEDULE` | Dijitai AI denetçilerinin günlük özet saatinde çalışması (`on`/`off`, varsayılan `on`). Harici yapay zekâ çağrısı ekrandan açılır ve varsayılan kapalıdır |
| `AI_PROVIDER_CLIENTS` | Gerçek AI sağlayıcı istemcisini kaydeder (`on`/`off`, varsayılan kapalı). Kapalıyken dışarı istek çıkmaz; açmak ayrı onay ister |
| `OPS_STATUS_DIR` | (isteğe bağlı) yedek/geri yükleme/kaynak durum dosyalarının dizini; Sistem durumu ekranı buradan okur |
| `QUICK_LOGIN` | Kişisel QR kart, şube cihazı ve geçiş anahtarıyla hızlı giriş (`on`/`off`, varsayılan `on`) |
| `CARD_SESSION_HOURS` | Kartla açılan şube oturumunun süresi (saat, varsayılan 12) |
| `QUICK_LOGIN_IP_PER_MIN` | Hızlı giriş uçlarında IP başına dakikalık istek sınırı (varsayılan 120) |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN` | (isteğe bağlı) geçiş anahtarı alan adı ve kökeni; boşsa `PUBLIC_URL`'den türetilir. İkisi de yoksa üretimde geçiş anahtarı kapalıdır |
| `SEED_PASSWORD` | (isteğe bağlı) sentetik kullanıcıların parolası |

Web: `API_INTERNAL_URL` (varsayılan `http://127.0.0.1:4000`). Tarayıcı yalnız aynı kökene konuşur.

## Çalıştırma

```bash
pnpm --filter @dijitai-finans/api dev      # API  http://127.0.0.1:4000/api/saglik
pnpm --filter @dijitai-finans/web dev      # Web  http://localhost:3000
```

Sentetik kullanıcılar (yalnız geliştirme): `yonetici@pilot-sentetik.test`, `finans1@…`, `finans2@…`, `patron@…`,
`patron3@…` (kapsamsız, giriş reddedilir). Şube personeli (Paket 04) Kullanıcılar ekranından “Şube personeli” rolüyle açılır; giriş şubedeki QR bağlantısıyla `/sube/giris?b=…`. Varsayılan parola seed betiğindedir (`SEED_PASSWORD` ile değiştirilebilir);
üretimde sentetik veri yüklenmez. İzolasyon testi için ikinci müşteri: `@ikinci-sentetik.test`.

## Testler

```bash
pnpm --filter @dijitai-finans/core test    # finans motoru birim testleri
pnpm --filter @dijitai-finans/api test     # gerçek PostgreSQL: §7 kabul + güvenlik/izolasyon (finans_test her çalıştırmada yeniden kurulur)
pnpm typecheck && pnpm lint && pnpm build
# Uçtan uca (API ve web üretim derlemesi çalışırken; masaüstü 1440×900 + mobil 375×812)
CHROME_PATH=/usr/bin/google-chrome pnpm test:e2e
# OCR performans ölçümü (yerel, sentetik görüntülerle; canlıda OCR kapalı)
pnpm --filter @dijitai-finans/api ocr:bench
# Sentetik fiş/Z/POS görüntüleriyle alan doğruluğu ve 3 eşzamanlı belge ölçümü
cd apps/api && pnpm exec tsx src/scripts/ocr-bench.ts --dir test/fixtures/sentetik --runs 3 --parallel 3
# Sentetik görüntüleri yeniden üret: node apps/api/test/fixtures/sentetik/uret.cjs
```

Ekran görüntüleri `artifacts/ekran/` altına yazılır (depoya alınmaz).

## Mobil personel (ara paket 09.24–09.29)

Şube bazında varsayılan kapalıdır. Merkez › Personel › Mobil personel › Şube ayarları altında açılır: mobil panel, konum kontrollü mesai (şube koordinatı "enlem, boylam"; yarıçap 75 m, doğruluk 30 m, ölçüm yaşı 60 sn varsayılan) ve günlük görevler. Yerelde konum denemesi için Chromium'da sanal konum kullanılır (e2e `ara-mobil-personel.spec.ts`). Yeni ortam değişkeni yoktur.

## Dijitai Pass NFC ve sevkiyat terminali (Paket 09.30)

- NFC kartlar geliştirmede yazılım simülatörüyle denenir (`NFC_SIMULATOR`, üretim dışında varsayılan açık; üretimde açılamaz). Kart satırında "Okuyucuda tanımla", okutma içeriği merkezdeki `POST /api/dijitai-pass/:id/nfc-simule` ucundan alınır.
- Şube terminali: eşleştirilmiş ortak cihazda `/sube/terminal` (NFC veya QR kart + PIN → teslimat QR → teslim al). E2E: `e2e/paket0930.spec.ts`.
- Kasa işlemleri kullanıcıda ayrı izindir ("Kasa işlemleri", `branch_cash`).

## Yedek ve yayın

Bkz. `DEPLOYMENT.md` §4. İlk kurulum `deploy/scripts/install-app.sh <adım>`, sonraki sürümler `deploy/scripts/release.sh <ref>` ile sunucuda yapılır.
İlk müşteri ve merkez yöneticisi `deploy/scripts/provision-admin.sh` ile etkileşimli açılır (`apps/api/src/admin/provision.ts`, testi `test/provision.test.ts`).
