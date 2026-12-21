# Felaket kurtarma çalışma kılavuzu — Dijitai Finans

Hazırlayan: Claude. Paket 10'da yazıldı, Paket 10.1'de (19.12.2026) düzeltildi ve genişletildi. Bu belge canlıda hiçbir
şeyi değiştirmez. Aşağıdaki her adım sunucuda yetkili kişinin açık kararıyla uygulanır.

> **Paket 10 düzeltmesi:** Paket 10 provası `pg_dump -Fc` ile alınmış bir dökümle yapılmıştı. Canlıdaki `backup.sh` ise
> `--no-privileges` ile döküm alıyor. Bu yüzden gerçek yedekte tablo hakları (GRANT/REVOKE) yok. Bu yedek `KEEP_OWNERSHIP=1`
> ile açılınca uygulama rolü hiçbir tabloyu okuyamıyordu. Paket 10.1 tatbikatı gerçek betikle yapıldı ve sorun düzeltildi
> (§4). Paket 10 raporundaki "uygulama hemen çalışır" ifadesi canlı yedekler için geçerli değildi.

## 1. Hedefler ve dayanaklar

| Konu | Değer | Dayanak |
|---|---|---|
| Veri kaybı penceresi (RPO) | En çok 24 saat; her yayından hemen önce ek yedek | Gece 03:30 şifreli yedek + `preflight.sh`/`release.sh` yedekleri. İyileştirme önerisi: `RPO-RTO-ONERISI.md` |
| Yeniden çalışır hale gelme (RTO) | Hedef 2 saat, **ölçülmedi** | Sunucu kaybı gerçek ortamda denenmedi |
| Yedek yeri | Sunucuda `/var/backups/dijitai-finans` (7 gün) + Cloudflare R2 `dijitai-finans-yedek/prod` (35 gün, indirilerek doğrulanır) | backup.sh, backup.env |
| Şifreleme | age, iki alıcı: sahip anahtarı (yalnız kullanıcının bilgisayarında) ve sunucudaki `restore-test.key` | setup-offsite-r2.sh |
| Düzenli kanıt | Depodaki zamanlayıcıya göre her gece 04:30: R2'deki son yedek geçici veritabanına açılır, dengesiz kayıt 0 olmalı | restore-test.sh, Sistem durumu |

**Kritik nokta:** Sunucu tümüyle kaybedilirse `restore-test.key` de kaybolur. O zaman yedeği yalnız sahip anahtarı açar.
İkinci güvenli kopya için: `YEDEK-ANAHTARI-KILAVUZU.md`.

## 2. Tam sistem envanteri (Paket 10.1)

"Durum" sütunu depodaki betiklere ve belgelere göredir. Canlı sunucuya bu pakette bağlanılmadı; canlıdaki gerçek durum
yayın öncesi kontrol listesindeki salt okunur komutlarla doğrulanmalıdır.

| Bileşen | Nerede | Yedek | Geri yükleme | Durum |
|---|---|---|---|---|
| PostgreSQL veritabanı (`finans_prod`) | Sunucu, PG 16 | Gece şifreli tam döküm, R2 | `restore.sh` (§4) | Var. Yerelde gerçek betikle tatbik edildi |
| Müşteri belgeleri (fiş, fatura PDF/foto, Z raporu, POS belgesi, irsaliye, dekont) | **Veritabanında** (`document_content`) | Veritabanı yedeğiyle birlikte | Veritabanıyla birlikte | Var. Sentetik belgeyle birlikte kurtarma doğrulandı (§4) |
| İzin ve rapor ekleri | Veritabanında (`leave_attachment`) | Veritabanıyla | Veritabanıyla | Var |
| Dijitai Pass logoları | Veritabanında (`business.passLogo`) | Veritabanıyla | Veritabanıyla | Var |
| R2 veya başka nesne deposunda müşteri dosyası | **Yok.** Uygulama nesne deposu kullanmaz; R2'de yalnız şifreli yedekler ve SECRETS_KEY kurtarma kopyası var | — | — | Kodda nesne deposu istemcisi yok (doğrulandı) |
| Sunucu diskinde müşteri belgesi | **Yok.** Uygulama dosya sistemine belge yazmaz | — | — | Kodda doğrulandı |
| Personel özlük belgeleri, zimmet belgeleri | Bu sürümde yükleme yok | — | — | — |
| e-Fatura XML, CSV/XLSX aktarım dosyaları | Dosya saklanmaz; ayrıştırılan alanlar ve dosya özeti veritabanında | Veritabanıyla | Veritabanıyla | Var |
| Uygulama yapılandırması (`/etc/dijitai-finans/*.env`) | Sunucu | **Yedeklenmiyor** | `install-app.sh sirlar` ile yeniden üretilir (yeni parolalar) | Yeniden kurulabilir; parolalar yenilenir |
| `SECRETS_KEY` (kayıtlı SMTP parolası, VAPID anahtarı şifresi) | `api.env` | age ile şifreli kopya R2 `…/anahtar/` | Sahip anahtarıyla açılıp `api.env`'e yazılır | Var (Paket 04). Kaybolursa SMTP parolası ve VAPID anahtarı yeniden girilir |
| `JWT_SECRET`, veritabanı parolaları | `api.env`, `migrate.env` | Yedeklenmiyor | Yeniden üretilir; tüm oturumlar kapanır | Kabul edilebilir |
| R2 erişim anahtarı (`rclone.conf`) | Sunucu | Yedeklenmiyor | Cloudflare panelinden yeni anahtar, `setup-offsite-r2.sh` | Kullanıcı erişimi gerekir |
| Geri yükleme test anahtarı | Sunucu | Yedeklenmiyor (tasarım gereği) | Yeni anahtar üretilir, alıcı listesi güncellenir | — |
| Sahip anahtarı | Kullanıcının bilgisayarı | **Tek kopya** | — | İkinci kopya önerildi |
| Servis tanımları (systemd), Nginx yapılandırması | Depo `deploy/systemd`, `deploy/nginx` | Git | `install-app.sh` | Var |
| TLS sertifikası | Sunucu, Let's Encrypt | Yedeklenmiyor | `install-app.sh tls` ile yeniden alınır (DNS yeni IP'yi gösterdikten sonra) | Yeniden alınabilir |
| DNS kaydı (`finans.dijitai.tr` A) | Alan adı sağlayıcısı | Sağlayıcıda | Panelden IP değişikliği | Kullanıcı erişimi gerekir; TTL değeri bilinmiyor |
| Uygulama kodu ve sürüm | GitHub `dijitaisupport-create/dijitai-finans` | Git | `release.sh <commit>` | Var; canlı commit HANDOVER.md'de |
| Migration geçmişi | Depo `apps/api/prisma/migrations` + veritabanında `_prisma_migrations` | Git + veritabanı yedeği | `prisma migrate deploy` | Var |
| Durum dosyaları (yedek/kaynak geçmişi) | `/var/lib/dijitai-finans/ops` | Yedeklenmiyor | Yeniden oluşur | Kabul edilebilir |
| Holy Cup (aynı sunucuda) | Aynı sunucu | **Bu ürünün yedeği kapsamaz** | — | Dokunulmadı. Kendi yedeği ayrıca doğrulanmalı |

Sonuç: müşteri belgeleri R2'de değil veritabanında olduğundan, **veritabanı yedeği + kod + yeniden üretilen yapılandırma**
tam kurtarma için yeterlidir. Sahip anahtarı ve (kayıtlı SMTP/VAPID için) SECRETS_KEY kurtarma kopyası şarttır.

## 3. Sunucu ortamı (belgelerden doğrulama)

| Konu | Belgelerdeki değer | Kaynak | Doğrulama |
|---|---|---|---|
| İşletim sistemi | Ubuntu 24.04.1 LTS, çekirdek 6.8.0-155 (yeniden başlatma sonrası) | DEPLOYMENT.md §3, 2026-12-12 salt okunur ölçüm | Belgeye göre. Bu pakette canlıya bağlanılmadı |
| Panel | Yok (panelsiz) | DEPLOYMENT.md | Belgeye göre |
| Web sunucusu | Nginx 1.24.0 | DEPLOYMENT.md §3 | Belgeye göre |
| Veritabanı | PostgreSQL 16.16, yalnız localhost | DEPLOYMENT.md §3 | Belgeye göre |
| Node.js | v22.24.0 (resmî tarball, `/usr/local`) | DEPLOYMENT.md §3 | Belgeye göre |
| Diğer | certbot 2.9.0, age, rclone (yedek resmî 1.76.1, `/opt`), git, fail2ban, unattended-upgrades, sysstat, ufw (22/80/443) | DEPLOYMENT.md §3, Paket 06 notu | Belgeye göre |
| AlmaLinux / Plesk | **Bu ürünün belgelerinde ve betiklerinde geçmiyor.** Başka Dijitai ürünlerine ait olabilir (ör. 153.56.184.60 başka projenin sunucusu) | Depo taraması | Bu ürünle ilişkisi yok; doğrulanamaz, tahmin edilmedi |
| Aynı sunucudaki diğer uygulama | Holy Cup servisleri (holycup-master-web/worker) | Yayın sonrası kontrol notları | DEPLOYMENT.md §3 kapasite tablosu "sunucuda başka ürün yok" diyor (2026-12-12); bu artık güncel değil. 2026-12-21 kontrolü: Holy Cup ayrı PostgreSQL kümesi kullanıyor (16/master, port 5433); Finans 16/main, port 5432. Finans geri yüklemesi Holy Cup kümesine dokunmaz |

Yeni sunucu kurulumunda gerekli bağımlılıklar (depodaki betiklere göre): Ubuntu 24.04 LTS x64; `nginx`, `postgresql-16`
(+ `btree_gist` uzantısı, paketle gelir), Node.js 22 LTS ve `corepack` (pnpm 10.28), `certbot`, `age`, `rclone` (resmî ikili),
`git`, `ufw`, `fail2ban`, `unattended-upgrades`, `curl`. API'nin yerel modülleri (`sharp`, `pdfjs-dist`,
`@napi-rs/canvas`, `heic-convert`) önceden derlenmiş gelir; ek sistem paketi gerekmez. OCR kapalıdır; açılırsa
`dijitai-finans-ocr.service` ayrıca değerlendirilir. Roller ve veritabanı: `deploy/sql/01-roles.sql`.

## 4. Yerel tatbikat (Paket 10.1, 19.12.2026, geliştirme konteyneri)

Yalnız `*_test` veritabanları ve sentetik veri. Betik: canlıdaki `backup.sh` ve `restore.sh`. Kaynak: geliştirme
veritabanı (122 tablo, 54 migration, 4 belge; biri bu tatbikat için API'den yüklenmiş 205 KB sentetik PDF).

| Adım | Sonuç |
|---|---|
| 1. Eski biçimli yedek (canlıdaki `backup.sh`, `--no-privileges`) | 2,9 MB şifreli dosya. İçinde 155 sahiplik satırı, **0 hak satırı** (tam dökümde 232) |
| 2. Eski yedek + `KEEP_OWNERSHIP=1` | Düzeltme öncesi: açıldı ama uygulama rolü hiçbir tabloyu okuyamadı. Düzeltme sonrası: betik bunu algılayıp duruyor (çıkış 6) ve DATA_ONLY yöntemini gösteriyor |
| 3. Eski yedek + `DATA_ONLY=1` (canlı kurulum varsayılanlarıyla yeni veritabanı → `prisma migrate deploy` → yalnız veri) | 1,2 sn. Politika (120), fonksiyon (206), tetikleyici (9) aynı; tüm 122 tabloda satır sayıları aynı; **KARŞILAŞTIRMA GEÇTİ**; 4 belgenin içerik özetleri ve kayıt bağları aynı |
| 4. API bu veritabanına kısıtlı rolle bağlandı | Giriş 200; sentetik belge indirildi, 204.887 bayt, **sha256 aynı**; belge kendi yevmiye kaydına bağlı listelendi; panel, hareketler, cariler 200; yeni gider yazıldı 201 |
| 5. Migration listesi farklıyken DATA_ONLY | Durdu (çıkış 8), farkı listeledi |
| 6. Yeni biçimli yedek (haklar dahil) + `KEEP_OWNERSHIP=1` | 1,5 sn. Haklar, politikalar, fonksiyonlar, tetikleyiciler, varsayılan haklar kaynakla aynı; KARŞILAŞTIRMA GEÇTİ; belge özeti aynı; API giriş/indirme/yazma geçti |
| 7. Haftalık test kipi (varsayılan) yeni yedekle | Çalıştı (sahipsiz, haksız açılış) |
| Boyut farkı | Eski 2.924.460 bayt, yeni 2.959.267 bayt (+%1,2) |

Tatbikatta bulunan ikinci sorun: `01-roles.sql`, uygulama rolüne her yeni tablo için varsayılan SELECT/INSERT/UPDATE/DELETE
veriyordu. Bu kurulumla açılan veritabanında 81 tabloda uygulama rolünün fazladan hakkı oluyordu (çoğu DELETE; ekleme-yalnız
tasarlanan belge içeriği, giriş hareketleri, teslim kayıtları, maaş geçmişi, izin ekleri ve `tenant_plan` dahil). Test ve
geliştirme veritabanlarında bu varsayılan yoktu, bu yüzden testler fark etmedi. Düzeltme: `20261231020000_paket_10_1_haklar`
migration'ı ve `01-roles.sql` güncellemesi. Canlıdaki gerçek durum `deploy/sql/acl-check.sql` ile salt okunur doğrulanabilir.

## 5. Geri yükleme kipleri (`deploy/scripts/restore.sh`)

| Kip | Ne zaman | Ön koşul |
|---|---|---|
| Varsayılan | Haftalık/gecelik doğrulama | Boş veya yeni hedef |
| `KEEP_OWNERSHIP=1` | Felaket kurtarma, **haklar içeren** yedekle (Paket 10.1 sürümü yayına alındıktan sonraki yedekler) | Roller (`01-roles.sql`) var; hedef boş/yeni |
| `DATA_ONLY=1` | Felaket kurtarma, **hak içermeyen eski yedeklerle** (bugünkü canlı yedekler) | Hedef, yedekle aynı migration listesine kadar `prisma migrate deploy` ile kurulmuş; `tenant` tablosu boş |

## 6. Senaryolar

### 6.1 Hatalı sürüm (en olası)
`sudo /opt/dijitai-finans/current/deploy/scripts/release.sh <önceki commit>`. Migration'lar ekleyici olduğundan veritabanına
dokunulmaz. Paket 10.1 migration'ları eski kodla uyumludur (71c4f20 kodu 54 migration'lı şemada 299/299 test geçti).

### 6.2 Tek kayıt veya küçük veri hatası
Geri yükleme **yapılmaz**. Ters kayıt ve gerekçeli düzeltme kullanılır.

### 6.3 Yanlış toplu işlem veya veritabanı bozulması (sunucu sağlam)
1. `systemctl stop dijitai-finans-api dijitai-finans-web`. Kullanıcılara bakım bildirilir.
2. Bozuk durumun yedeği alınır (`systemctl start dijitai-finans-backup.service`), kanıt olarak saklanır.
3. Uygun yedek seçilir: hatadan önceki son gece yedeği ya da yayın öncesi yedek.
4. Yedek **yeni** bir veritabanına açılır:
   - Haklar içeren yedek: `sudo -u postgres env KEEP_OWNERSHIP=1 restore.sh <dosya> finans_prod_kurtarma /etc/dijitai-finans/restore-test.key`
   - Eski yedek (çıkış 6 verirse):
     1. `sudo -u postgres createdb --template=template0 --encoding=UTF8 --owner=finans_owner finans_prod_kurtarma`
     2. `sudo -u postgres psql -c "REVOKE ALL ON DATABASE finans_prod_kurtarma FROM PUBLIC" -c "GRANT CONNECT ON DATABASE finans_prod_kurtarma TO finans_app, finans_backup"`
     3. `sudo -u postgres psql -d finans_prod_kurtarma -c "CREATE EXTENSION IF NOT EXISTS btree_gist; REVOKE CREATE ON SCHEMA public FROM PUBLIC; ALTER DEFAULT PRIVILEGES FOR ROLE finans_owner IN SCHEMA public GRANT SELECT ON TABLES TO finans_backup; GRANT USAGE ON SCHEMA public TO finans_backup;"`
     4. Yedeğin alındığı sürümün kodu (`/opt/dijitai-finans/releases/<commit>`) içinde, `migrate.env`'deki adres yalnız bu
        komut için `finans_prod_kurtarma`'ya çevrilerek: `corepack pnpm exec prisma migrate deploy`
     5. `sudo -u postgres env DATA_ONLY=1 restore.sh <dosya> finans_prod_kurtarma /etc/dijitai-finans/restore-test.key`
5. Doğrulanır: `snapshot.sql` + dengesiz kayıt 0; migration sayısı koddakiyle aynı; `deploy/sql/acl-check.sql` "HAK DENETİMİ GEÇTİ"; ana tabloların satır sayıları yedek tarihine uygun; Sistem durumu › Dosya alanı kartında bütünlük uyarısı yok.
6. Karar verilir (kullanıcı onayı): `api.env`/`migrate.env` veritabanı adı yeni veritabanına çevrilir ya da adlar değiştirilir (`ALTER DATABASE … RENAME`). Eski veritabanı silinmez.
7. Servisler başlatılır; sağlık, giriş, panel ve bir belge indirme denetlenir. Yedek ve test zamanlayıcıları kontrol edilir.
8. Yedek tarihinden sonraki kayıtlar kaynaklarından yeniden girilir (aktarım mükerrer kayıt üretmez).

### 6.4 Sunucunun tümüyle kaybı
1. Yeni sunucu: Ubuntu 24.04, `bootstrap-server.sh`, DEPLOYMENT §4 adımları (`sirlar`, `veritabani`, `depo-anahtari`, `kod`). `surum` adımı yedeğin sürümüyle (son canlı commit) çalıştırılır; bu boş `finans_prod`'a migration uygular.
2. R2 erişimi: `setup-offsite-r2.sh`. Son yedek ve `.sha256` indirilir: `rclone copy finans-yedek:dijitai-finans-yedek/prod/<dosya> .`
3. Sahip anahtarı sunucuya geçici olarak 0600 izinle kopyalanır, iş bitince silinir.
4. Yedek açılır: haklar içeren yedekte `KEEP_OWNERSHIP=1` ile yeni `finans_prod_kurtarma`'ya; eski yedekte 1. adımda migration uygulanmış (boş) `finans_prod`'a `DATA_ONLY=1` ile.
5. 6.3'teki doğrulama adımları.
6. SECRETS_KEY kurtarma kopyası R2 `…/anahtar/` klasöründen sahip anahtarıyla açılıp `api.env`'e yazılır (yoksa SMTP parolası ve VAPID anahtarı yeniden girilir).
7. DNS A kaydı yeni IP'ye; `install-app.sh nginx-http` → `tls` → `nginx`; `install-app.sh yedek`.
8. Yeni `restore-test.key` üretilir, alıcı listesi güncellenir (`YEDEK-ANAHTARI-KILAVUZU.md` "alıcı değişirse").

### 6.5 Sunucu dışı depoya (R2) erişim kaybı
Gece yedeği sunucuda sürer; Sistem durumu "Sunucu dışı kopya doğrulanamadı" uyarısı verir. Erişim düzeltilene kadar
kullanıcı kararıyla, şifreli dosya başka güvenli yere elle alınır.

## 7. Açık riskler
- Bugünkü canlı yedekler hak içermiyor; kurtarma yalnız `DATA_ONLY` yöntemiyle yapılabilir. Paket 10.1 yayına alınınca sonraki yedekler hakları içerir.
- Canlı veritabanında uygulama rolünün fazladan hakları büyük olasılıkla var (kurulum betiğine göre); `acl-check.sql` ile doğrulanmadı. Paket 10.1 migration'ı yayında kaldırır.
- Sahip anahtarının tek kopyası kullanıcının bilgisayarında.
- Sunucu kaybı gerçek ortamda denenmedi; RTO ölçülmedi.
- Holy Cup aynı sunucuda; yedeği bu ürünün kapsamında değil ve ayrı PostgreSQL kümesi (16/master, port 5433) kullanıyor; Finans kurtarma adımları yalnız 16/main (5432) kümesine uygulanır.
