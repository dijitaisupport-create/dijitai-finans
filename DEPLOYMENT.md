# Dijitai Finans — Yayın ve işletim planı

> Durum: **hazırlık**. Bu depodan canlı sunucuya bağlanılmadı, yayın yapılmadı. Aşağıdaki adımlar sunucu erişimi
> verildiğinde yetkili kişi tarafından, kapasite ölçümünden sonra uygulanır. Diğer Dijitai ürünlerinin servis, port,
> veritabanı, Nginx sitesi ve yedeklerine dokunulmaz.

## 1. Hedef ortam

| Bileşen | Hedef |
|---|---|
| Alan adı | `finans.dijitai.tr` |
| Sunucu IPv4 | `212.21.100.124` (kullanıcı bildirdi, 2026-12-12; SSH erişimi henüz yok) |
| İşletim sistemi | Ubuntu 24.04 LTS, panelsiz kurulum |
| Ters vekil / TLS | Nginx + Let's Encrypt (certbot, otomatik yenileme) |
| API | NestJS, `dijitai-finans-api.service`, yalnız `127.0.0.1:4100` |
| Web | Next.js standalone, `dijitai-finans-web.service`, yalnız `127.0.0.1:3100` |
| Veritabanı | PostgreSQL 16, ayrı veritabanı `finans_prod` |
| Yedek | Günlük, `age` ile şifreli, `rclone` ile sunucu dışına; haftalık otomatik geri yükleme testi |
| Saat dilimi | Sunucu UTC, uygulama `Europe/Istanbul` |

Portlar 4100/3100 diğer ürünlerle çakışmasın diye seçildi; kapasite ölçümünde `ss -ltnp` çıktısıyla teyit edilir.

## 2. Depodaki dosyalar

| Dosya | Amaç |
|---|---|
| `deploy/sql/01-roles.sql` | Veritabanı, sahip/uygulama/yedek rolleri, bağlantı sınırları, zaman aşımları |
| `deploy/systemd/dijitai-finans-api.service` | API servisi; bellek/CPU/görev sınırı, sertleştirme |
| `deploy/systemd/dijitai-finans-web.service` | Web servisi |
| `deploy/systemd/dijitai-finans-backup.{service,timer}` | Günlük şifreli yedek |
| `deploy/systemd/dijitai-finans-restore-test.{service,timer}` | Haftalık geri yükleme testi |
| `deploy/nginx/finans.dijitai.tr.conf` | Yalnız bu alan adı için site; HTTPS yönlendirme, HSTS, hız sınırı |
| `deploy/env/*.env.example` | Ortam şablonları (gerçek sırlar depoya yazılmaz) |
| `deploy/scripts/backup.sh` | pg_dump → age → sha256 → rclone → saklama süresi |
| `deploy/scripts/restore.sh` | Şifreli yedekten geri yükleme (dolu hedefe yazmayı varsayılan olarak reddeder) |
| `deploy/scripts/restore-test.sh` | Geçici veritabanına açar, denge ve şube bağı kontrollerini çalıştırır, siler |
| `deploy/scripts/capacity-check.sh` | CPU, RAM, disk gecikmesi, boş alan, mevcut zamanlayıcılar, dinleyen portlar |
| `deploy/scripts/release.sh` | Sunucu üzerinde sürüm geçişi, yayın öncesi yedek, migration, sağlık kontrolü, otomatik kod geri dönüşü |

## 3. Kapasite ölçümü (yayın kapısı)

Ölçülmeden kapasite yeterli kabul edilmez. `sudo deploy/scripts/capacity-check.sh` çıktısı buraya işlenir.

| Ölçü | Değer | Eşik / not |
|---|---|---|
| CPU çekirdek / yük ortalaması | 5 vCPU Xeon Gold 6138 @2.0 GHz (VMware), yük 0,07 | Yeterli |
| Boş RAM | 9,9 GB toplam, ~9,4 GB kullanılabilir; swap 1,9 GB | Yeterli |
| Disk boş alan | / ext4 (LVM) 107 GB, kullanılan 5,2 GB (%6) | Yeterli |
| fsync'li 4K yazma gecikmesi | ~2 ms/fsync (~480 senkron yazma/sn, dd dsync 2000×4K = 4,17 sn) | Pilot için yeterli, hızlı değil; büyümede yeniden ölçülür |
| PostgreSQL `max_connections` / kullanılan | Kurulu değil | Kurulumda 100 varsayılan; finans_app 40 + sahip 5 + yedek 3 sığar |
| Diğer ürünlerin yedek saatleri | Sunucuda başka ürün yok (yalnız Ubuntu standart zamanlayıcıları) | 03:30 yedeği çakışmıyor |

Ölçüm: 2026-12-12, `dijitai-deploy` ile salt okunur. Sunucu boş: dinleyen portlar yalnız 22 ve yerel 53; nginx, postgres, docker, node yok;
/opt, /srv boş. Ubuntu 24.04.1, kernel 6.8.0-41.

**Güvenlik bulgusu:** sunucunun SSH host anahtarı (ED25519 `SHA256:OBEb/6S5XuNtiQVn6sNhJrXMkE7CJkcOdCqUKhvRCNY`, 2025-02-02 tarihli)
başka bir projenin sunucusu (153.56.184.60) ile aynı; sağlayıcı kalıbından kopyalanmış. 2026-12-12'de host anahtarları yeniden üretildi; yeni ED25519 parmak izi `SHA256:sJf2D2TgAc9YAZJT9QLOGnqwoQnlJlJpoI5oHHfvgHQ`
(eski anahtarların yedeği sunucuda `/root/ssh-hostkeys-old-2026-12-12`). machine-id de kalıp kopyası olabilir; diğer sunucuyla karşılaştırılmadı.

### Uygulanan temel kurulum (2026-12-12, kullanıcı onayıyla)

- `apt full-upgrade` (356 paket) + nginx 1.24.0, PostgreSQL 16.16 (`listen_addresses=localhost`), Node v22.24.0 (resmî tarball, SHA256 doğrulandı, `/usr/local`), certbot 2.9.0, age, rclone, git, fail2ban, unattended-upgrades, sysstat.
- Servis kullanıcıları `dijitai-finans`, `dijitai-finans-backup` ve dizinler (§4 madde 3) hazır. Nginx varsayılan sitesi kapalı.
- ufw: gelen yalnız 22, 80, 443. fail2ban sshd (5 deneme, 1 saat).
- `/etc/ssh/sshd_config.d/10-dijitai.conf`: `PermitRootLogin prohibit-password`, `PasswordAuthentication no`, `KbdInteractiveAuthentication no` (50-cloud-init.conf'tan önce okunur). Root yalnız sağlayıcı konsolundan girer.
- Yeniden başlatıldı (11:03 İstanbul): çekirdek 6.8.0-155, başarısız servis yok.
- Yapılmadı: veritabanı/rol, uygulama, TLS sertifikası.

Referans (geliştirme ortamı, sentetik 12 ay, 14.139 yevmiye / ~31 bin satır): şifreli döküm ≈ 2 MB, yedek 0,3 sn,
geri yükleme + kontroller ≈ 1 sn. Bu sayı canlı kapasite kanıtı değildir.

## 4. İlk kurulum sırası (sunucuda, yetkili kişi)

0. **SSH erişimi:** bağlanacak makinede `ssh-keygen -t ed25519 -C dijitai-finans-deploy` ile anahtar üretilir; gizli anahtar o makineden çıkmaz.
   Sunucu konsolunda root olarak `bash deploy/scripts/bootstrap-server.sh "<.pub içeriği>"` çalıştırılır: `dijitai-deploy`
   (yalnız anahtarla giriş, kurulum dönemi sudo), servis kullanıcıları ve dizinler oluşur; sshd ve güvenlik duvarı ayarlarına dokunulmaz.
   İlk bağlantıda betiğin yazdığı sunucu parmak iziyle karşılaştırılır. Kurulum bitince sudo yalnız servis yönetimi ve `release.sh` ile sınırlanır;
   ardından `PasswordAuthentication no` ve `ufw` (yalnız SSH, 80, 443) etkinleştirilir. Bulut geliştirme ortamı doğrudan SSH açamaz (port 22 çıkışı kapalı, 2026-12-12 denendi).

1. Paketler: `nginx postgresql-16 certbot python3-certbot-nginx age rclone git curl` ve Node.js 22 LTS (resmî NodeSource ya da tarball, sürüm sabitlenir), `corepack enable`.
2. İşletim sistemi kullanıcıları (oturum kabuğu yok):
   `useradd --system --home /opt/dijitai-finans --shell /usr/sbin/nologin dijitai-finans`
   `useradd --system --home /var/backups/dijitai-finans --shell /usr/sbin/nologin dijitai-finans-backup`
3. Dizinler: `/opt/dijitai-finans/{repo,releases}`, `/etc/dijitai-finans` (root:dijitai-finans 0750), `/var/log/dijitai-finans`, `/var/backups/dijitai-finans` (dijitai-finans-backup 0700).
4. Sırlar: `openssl rand -base64 48` ile JWT ve veritabanı parolaları üretilir; `deploy/env/*.example` dosyalarından `/etc/dijitai-finans/*.env` oluşturulur (api/web 0640, migrate 0600 yalnız root).
5. Veritabanı: parolalar psql değişkeniyle verilir, kabuk geçmişine yazılmaz → `sudo -u postgres psql -f deploy/sql/01-roles.sql`.
   `pg_hba.conf`: `finans_app` ve `finans_owner` yalnız `127.0.0.1/32 scram-sha-256`; `finans_backup` yalnız `local peer` (OS kullanıcısı eşlemesi `dijitai-finans-backup → finans_backup`). PostgreSQL `listen_addresses = 'localhost'`.
6. Migration: `release.sh` içinde `prisma migrate deploy` (sahip rolü). Uygulama asla sahip rolüyle çalışmaz; yapılandırma bunu reddeder.
7. Sentetik veri **yüklenmez**. Üretimde `ALLOW_TEST_LOGIN=true` veya `COOKIE_SECURE!=true` ile API başlamaz.
8. İlk müşteri ve merkez yöneticisi hesabı: yönetim betiği ile oluşturulur (yapılacak iş, bkz. PROGRESS.md). Patron hesapları kapsam atanana kadar kapalıdır.
9. DNS: `dig +short A finans.dijitai.tr` sonucu `212.21.100.124` olmalı (sertifika alınmadan önce; buradan doğrulanamadı). AAAA kaydı varsa sunucunun IPv6 adresini göstermeli, yoksa kaldırılmalı.
10. Nginx: site dosyası `sites-available`'a kopyalanır, `nginx -t` ile denenir, yalnız bu site etkinleştirilir. `certbot certonly --nginx -d finans.dijitai.tr`.
11. Servisler: unit dosyaları `/etc/systemd/system`'e; `systemctl enable --now dijitai-finans-api dijitai-finans-web dijitai-finans-backup.timer dijitai-finans-restore-test.timer`.

## 5. Ağ ve güvenlik

- Dışarıya yalnız 80/443 (Nginx) ve yönetim SSH portu açıktır (`ufw`). 3100, 4100, 5432 dışarıdan kapalıdır; servisler yalnız 127.0.0.1'e bağlanır.
- Nginx: HSTS, `X-Frame-Options DENY`, giriş ucu için dakikada 10 istek, API için saniyede 20 istek sınırı; gövde sınırı 12 MB (API 10 MB).
- API: helmet, httpOnly + Secure + SameSite oturum çerezi, `trust proxy` yalnız loopback. Kiracı bağlamı işlem kapsamlı, RLS açık, uygulama rolü `NOBYPASSRLS`.
- systemd: `ProtectSystem=strict`, `NoNewPrivileges`, `PrivateTmp`, `MemoryMax`, `CPUQuota`, `TasksMax`.
- Bağlantı sınırları: `finans_app` 40 (API havuzu `DB_POOL_MAX=20`), `finans_owner` 5, `finans_backup` 3. `statement_timeout=30s`, `idle_in_transaction_session_timeout=60s`.
- Günlükler: journald; hassas alanlar (parola, çerez, dosya içeriği) günlüğe yazılmaz. Nginx erişim günlüğü 14 gün tutulur (`logrotate`).

## 6. İzleme

- Sağlık: `GET /api/saglik` (veritabanı sorgusu dahil). Dış izleyici (ör. Uptime Kuma veya sağlayıcı izleme) her dakika `https://finans.dijitai.tr/api/saglik` kontrol eder.
- Yedek: `backup.sh` başarı/başarısızlığı `HEALTHCHECK_URL` ile bildirir (healthchecks.io türü); 26 saat sinyal gelmezse uyarı.
- Sertifika: `certbot renew --dry-run` aylık; bitişe 14 gün kala uyarı.
- Kaynak: `systemctl status`, `journalctl -u dijitai-finans-*`, disk doluluğu %80 uyarısı, PostgreSQL bağlantı sayısı.

## 7. Yedekleme

- Günlük 03:30 (İstanbul), `pg_dump --format=custom` → `age` (yalnız alıcı/public anahtar sunucuda) → `sha256` → `rclone copy --immutable` sunucu dışı hedefe → `rclone check` doğrulaması.
- Şifresiz döküm diske yazılmaz. Özel anahtar sunucu dışında, en az iki ayrı güvenli yerde saklanır.
- Saklama: yerelde 7 gün, sunucu dışında 35 gün (sağlayıcıda nesne kilidi/sürümleme önerilir).
- Her yayından önce ek yedek alınır (`release.sh`).
- Sunucu dışı hedef ve sağlayıcı seçimi **beklemede** (satın alma/dış hizmet kararı kullanıcıya aittir).

## 8. Geri yükleme testi

- Haftalık otomatik: `restore-test.sh` en son yedeği geçici veritabanına açar; yevmiye sayısı, dengesiz kayıt (0 olmalı), çakışan şube bağı (0 olmalı) kontrol eder ve geçici veritabanını siler. Süre (RTO göstergesi) günlüğe yazılır.
- Üç ayda bir elle tam tatbikat: ayrı makinede sıfırdan kurulum + geri yükleme + giriş ve Grup Finans Paneli toplamlarının yedek anıyla karşılaştırılması.
- Hedefler (ilk öneri, ölçümden sonra kesinleşir): RPO 24 saat, RTO 2 saat.
- Geliştirmede doğrulandı: yedek → şifre → özet → geri yükleme → kontroller geçti (bkz. PROGRESS.md).

## 9. Geri dönüş planı

1. **Kod hatası:** `release.sh` sağlık kontrolü başarısızsa `current` bağlantısını önceki sürüme çevirip servisleri yeniden başlatır. Elle: `ln -sfn /opt/dijitai-finans/releases/<önceki> /opt/dijitai-finans/current && systemctl restart dijitai-finans-api dijitai-finans-web`.
2. **Migration hatası:** migration'lar genişlet-sonra-daralt düzeninde yazılır (önce yeni sütun/tablo, kod geçişi, sonraki sürümde eski alanın kaldırılması), böylece önceki kod yeni şemayla çalışır. Kalıcı bozulmada servisler durdurulur, yayın öncesi yedek `restore.sh` ile **yeni** bir veritabanına açılır, doğrulanır, `DATABASE_URL` yeni veritabanına çevrilir. Üretim veritabanının üzerine yazma yalnız `CONFIRM_OVERWRITE` ile ve ikinci kişi onayıyla yapılır.
3. **Veri hatası:** kesinleşmiş kayıt silinmez; ters kayıt + gerekçeli düzeltme uygulanır. Dönem kilitliyse yetkili kilidi açar, düzeltme yapılır, kilit yeniden kapatılır (denetim kaydı tutulur).

## 10. Yayın kapısı (her sürüm)

- Birim, gerçek PostgreSQL entegrasyon, Playwright (masaüstü + mobil), tip kontrolü, lint ve derleme geçti.
- §7 kabul testleri ve yetki/izolasyon olumsuz testleri geçti.
- Kapasite ölçümü bu dosyaya işlendi; yedek ve geri yükleme testi canlı ortamda en az bir kez başarıyla çalıştı.
- Dijitai UX kabul listesinde kritik kriter "Kaldı" veya "Test edilmedi" değil.
