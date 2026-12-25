# Dijitai Finans — Yayın ve işletim planı

> Durum (2026-12-12): **pilot kurulum yayında** — https://finans.dijitai.tr, sürüm `95ebd8b` (2026-12-12 13:50, `install-app.sh surum` ile; önceki `4142f6b`; yayın öncesi elle yedekler sunucuda) (`claude/ilk-surum`), kullanıcı onayıyla
> §4 adımları 1–5 ve 7 uygulandı. Let's Encrypt sertifikası e-postasız, bitiş 2027-03-12, `certbot renew --dry-run` başarılı.
> İlk yönetici hesabı kullanıcı tarafından açıldı (adım 6, 2026-12-12). Sunucu dışı yedek (adım 7b + 8) 2026-12-12'de açıldı: Cloudflare R2 kovası `dijitai-finans-yedek`, ilk yedek gönderildi, elle geri yükleme testi geçti, günlük 03:30 yedek ve pazar 05:00 geri yükleme testi zamanlayıcıları etkin. Sahip anahtarı yalnız kullanıcının bilgisayarında (sunucudaki kopya silindi). Diğer Dijitai ürünlerinin servis, port,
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
| Diğer ürünlerin yedek saatleri | 2026-12-12 ölçümünde başka ürün yoktu. 2026-12-21 itibarıyla Holy Cup servisleri aynı sunucuda ve ayrı PostgreSQL kümesinde (16/master, port 5433) çalışıyor; Finans kümesi 16/main, port 5432 | 03:30 yedeği yalnız Finans kümesini okur |

Ölçüm: 2026-12-12, `dijitai-deploy` ile salt okunur. Sunucu boş: dinleyen portlar yalnız 22 ve yerel 53; nginx, postgres, docker, node yok;
/opt, /srv boş. Ubuntu 24.04.1, kernel 6.8.0-41 (2026-12-12 ölçümü). 2026-12-21 durumu: Ubuntu 24.04.5, kernel 6.8.0-155, PostgreSQL 16.16, nginx 1.24.0, Node 22.24.0, 5 çekirdek, 9,9 GB RAM, disk %13.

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

## 4. İlk kurulum sırası

Sunucu hazırlığı (SSH, paketler, güvenlik duvarı, servis kullanıcıları) 2026-12-12'de yapıldı (§3). Uygulama kurulumu
`deploy/scripts/install-app.sh` adımlarıyla, `dijitai-deploy` kullanıcısıyla `sudo` altında yapılır. Her adım tekrar çalıştırılabilir.

| # | Komut | Ne yapar | Önkoşul |
|---|---|---|---|
| 1 | `install-app.sh sirlar` | `/etc/dijitai-finans/*.env` rastgele parolalarla (ekrana yazılmaz); dizin 0751, api/web 0640, migrate 0600 | — |
| 2 | `install-app.sh veritabani` | `finans_prod`, roller (`01-roles.sql`, parolalar psql'e stdin ile), `finans_backup` için peer eşlemesi (`pg_hba`/`pg_ident`, yedekli) | 1 |
| 3 | `install-app.sh depo-anahtari` | Sunucuda salt okunur GitHub dağıtım anahtarı; açık anahtar GitHub'a **Deploy key (yazma kapalı)** olarak eklenir | — |
| 4 | `install-app.sh kod` | github.com host anahtarı yayımlanan parmak iziyle doğrulanır, depo klonlanır | 3 |
| 5 | `install-app.sh surum <ref>` | systemd birimleri, `release.sh`: derleme (pnpm, standalone web), migration, servis başlatma, sağlık kontrolü, başarısızsa geri dönüş | 2, 4 |
| 6 | `sudo provision-admin.sh` (kişi kendi terminalinde, `ssh -t`) | İlk müşteri + merkez yöneticisi; parola etkileşimli, ekrana/günlüğe yazılmaz. Test/sentetik kimlik ve geliştirme parolası reddedilir | 5 |
| 7 | `install-app.sh nginx-http` → `tls` → `nginx` | ACME için geçici HTTP sitesi, Let's Encrypt (DNS kontrolü), tam HTTPS sitesi | DNS A kaydı = 212.21.100.124 |
| 7b | `setup-offsite-r2.sh` (etkileşimli) | Cloudflare R2 erişimini klavyeden alır, `rclone.conf` yazar, yazma/silme dener, age sahip + test anahtarlarını üretir. Sahip özel anahtarı sunucudan alınıp silinir | R2 kovası ve kovaya sınırlı API token |
| 8 | `install-app.sh yedek` | İlk yedeği alır, günlük yedek ve haftalık geri yükleme testi zamanlayıcılarını açar | `backup-recipients.txt`, `rclone.conf` |

Sentetik veri üretimde **yüklenmez**. Üretimde `ALLOW_TEST_LOGIN=true`, `COOKIE_SECURE!=true` veya sahip/postgres rolüyle API başlamaz.
Kurulum bitince `dijitai-deploy` sudo yetkisi servis yönetimi ve `release.sh` ile sınırlanır.

### Yerel prova (2026-12-12, geliştirme konteyneri)

Ayrı PostgreSQL 16 kümesinde (port 5433) ve gerçek servis kullanıcılarıyla adımlar 1, 2, 5, 6, 7 (kendinden imzalı sertifika) ve yedek/geri yükleme
çalıştırıldı. systemd yerine birim dosyalarını okuyan bir taklit kullanıldı; GitHub yerine yerel ayna depo.

- Sırlar ve veritabanı adımları iki kez çalıştırıldı (tekrar güvenli); uygulama `finans_app`, yedek `finans_backup` (peer) ile bağlandı.
- İlk sürüm, yükseltme ve **bilerek bozuk sürümde otomatik geri dönüş** doğrulandı.
- İlk yönetici girişi, oturum çerezi `HttpOnly; Secure; SameSite=Lax`; sentetik geliştirme hesabıyla giriş reddedildi.
- Nginx: HTTP→HTTPS 301, HTTP/2, HSTS, giriş ucunda hız sınırı (429), statik dosyalar; iç portlar yalnız 127.0.0.1.
- Yedek → age → özet → geri yükleme testi geçti; `migrate.env` uygulama kullanıcısına, `api.env` yedek kullanıcısına kapalı.
- Provada bulunan ve düzeltilen hatalar: nginx 1.24'te `http2 on;` yok; birimlerde node yolu (`/usr/local/bin`); `/etc/dijitai-finans`
  izinleri yedek kullanıcısını engelliyordu; `sudo` PGPORT'u düşürüyordu (betik artık portu açıkça verir); boş müşteride göstergeler 0 yerine "eksik".
- Provada yapılamayan: gerçek Let's Encrypt, GitHub SSH çekimi, systemd'nin kendisi, IPv6 dinleme, sunucu dışı rclone kopyası.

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
- Şifresiz döküm diske yazılmaz. Ana özel anahtar sunucu dışında, en az iki ayrı güvenli yerde saklanır.
- Haftalık otomatik geri yükleme testi için sunucuda ayrı bir test anahtarı (`restore-test.key`, yedek kullanıcısına açık) tutulur ve yedekler iki alıcıya şifrelenir. Şifrelemenin amacı sunucu dışı depolamayı korumaktır; sunucunun kendisi ele geçirilirse canlı veritabanı zaten açıktır.
- Saklama: yerelde 7 gün, sunucu dışında 35 gün (sağlayıcıda nesne kilidi/sürümleme önerilir).
- Her yayından önce ek yedek alınır (`release.sh`).
- Sunucu dışı hedef ve sağlayıcı seçimi **beklemede** (satın alma/dış hizmet kararı kullanıcıya aittir).

### 7.1 Saatlik yedek (Paket 10.2)

- Aynı `backup.sh`, `BACKUP_KIND=hourly`. Dosyalar `/var/backups/dijitai-finans/saatlik/` ve R2'de `…/prod/saatlik/`;
  saklama 48 saat (`HOURLY_KEEP_HOURS`). Günlük yedek (03:30, R2 35 gün, yerel 7 gün) aynen sürer. Günlük temizlik yalnız
  kök klasöre (`--max-depth 1`), saatlik temizlik yalnız `saatlik/` klasörüne bakar; birbirinin dosyasını silmez.
- Günlük ve saatlik iş aynı kilidi (`/var/backups/dijitai-finans/.yedek.lock`, `flock`) kullanır. Saatlik iş başarısız
  olsa da günlük zamanlayıcı ve servis bağımsızdır; günlük yedek çalışmaya devam eder.
- Kurtarma noktası veri anına (`dataAt`, pg_dump başlangıcı) göre ölçülür; hedef 60 dk (uyarı), kritik 120 dk.
- WAL arşivleme yok; PostgreSQL ayarı ve servisi değişmez.

**Açma** (yayından sonra, yazılı onayla): `sudo /opt/dijitai-finans/current/deploy/scripts/install-app.sh saatlik-yedek`
— birimleri kurar, bir saatlik yedeği elle çalıştırır, `backup-hourly.json` "ok" ise zamanlayıcıyı açar.

**Güvenli kapatma (geri dönüş):**
```bash
sudo systemctl disable --now dijitai-finans-backup-hourly.timer   # yeni çalışma başlamaz
sudo systemctl status dijitai-finans-backup-hourly.service --no-pager   # çalışan iş varsa bitmesini bekleyin (öldürmeyin)
systemctl list-timers 'dijitai-finans-backup*' --no-pager          # günlük zamanlayıcı listede kalmalı
```
- Var olan saatlik dosyalar silinmez; R2'de 48 saat sonra kendiliğinden temizlenmez (temizliği saatlik iş yapar). Elle
  silmek gerekmez; istenirse yalnız `saatlik/` klasörü `rclone delete --min-age 48h` ile temizlenir.
- Uygulama, saatlik iş kapatıldığında `backup-hourly.json` dosyası durdukça kurtarma noktasını 60/120 dk eşiğiyle izlemeye
  devam eder ve uyarı üretir. Saatlik yedeği kalıcı bırakmak için dosyayı arşive taşıyın:
  `sudo mv /var/lib/dijitai-finans/ops/backup-hourly.json /var/lib/dijitai-finans/ops/backup-hourly.json.kapali` —
  uygulama günlük yedek eşiğine (26 saat) döner.
- Kapatma uygulamayı, veritabanını veya günlük yedeği yeniden başlatmayı gerektirmez.

## 8. Geri yükleme testi

- Haftalık otomatik: `restore-test.sh` en son yedeği geçici veritabanına açar; yevmiye sayısı, dengesiz kayıt (0 olmalı), çakışan şube bağı (0 olmalı) kontrol eder ve geçici veritabanını siler. Süre (RTO göstergesi) günlüğe yazılır.
- Üç ayda bir elle tam tatbikat: ayrı makinede sıfırdan kurulum + geri yükleme + giriş ve Grup Finans Paneli toplamlarının yedek anıyla karşılaştırılması.
- Hedefler (ilk öneri, ölçümden sonra kesinleşir): RPO 24 saat, RTO 2 saat.
- Geliştirmede doğrulandı: yedek → şifre → özet → geri yükleme → kontroller geçti (bkz. PROGRESS.md).

## 9. Geri dönüş planı

1. **Kod hatası:** `release.sh` sağlık kontrolü başarısızsa `current` bağlantısını önceki sürüme çevirip servisleri yeniden başlatır. Elle: `ln -sfn /opt/dijitai-finans/releases/<önceki> /opt/dijitai-finans/current && systemctl restart dijitai-finans-api dijitai-finans-web`.
2. **Migration hatası:** migration'lar genişlet-sonra-daralt düzeninde yazılır (önce yeni sütun/tablo, kod geçişi, sonraki sürümde eski alanın kaldırılması), böylece önceki kod yeni şemayla çalışır. Kalıcı bozulmada servisler durdurulur, yayın öncesi yedek `restore.sh` ile **yeni** bir veritabanına açılır, doğrulanır, `DATABASE_URL` yeni veritabanına çevrilir. Üretim veritabanının üzerine yazma yalnız `CONFIRM_OVERWRITE` ile ve ikinci kişi onayıyla yapılır.
3. **Veri hatası:** kesinleşmiş kayıt silinmez; ters kayıt + gerekçeli düzeltme uygulanır. Dönem kilitliyse yetkili kilidi açar, düzeltme yapılır, kilit yeniden kapatılır (denetim kaydı tutulur).

### 9.1 Yayın öncesi kontrol betiği (`deploy/scripts/preflight.sh`)

Migration içeren her sürümden önce sunucuda root ile çalıştırılır; canlı veritabanına yazmaz:

1. Canlı sağlık ve yayındaki sürüm, uygulanmış migration sayısı.
2. Canlı veri özeti (`snapshot.sql`, salt okunur): tablo satır sayıları, hesap/cari/tür bazında tutar toplamları, yevmiye/satır/cari/personel/hesap karmaları, dengesiz kayıt sayısı.
3. Yeni şifreli yedek (yedek servisi) ve sunucu dışı kopyanın doğrulanması.
4. Yedeğin `restore-test.key` ile geçici veritabanına açılması (sahip rolüyle, canlıdaki gibi).
5. Geri yüklenen kopyanın canlı özetle karşılaştırılması (geri yüklenebilirlik kanıtı).
6. Yeni sürümün migration'larının geçici kopyada uygulanması (prova).
7. `compare-snapshot.sh`: tutar ve karma satırları birebir aynı, var olan tabloların satır sayısı azalmamış, ana finans tablolarında sayı değişmemiş olmalı.
8. Geçici veritabanı silinir. Sonuçlar `/root/dijitai-finans-preflight/<zaman>/sonuc.txt` dosyasında kalır (tutarlar ekrana yazılmaz).

"ÖN KONTROL GEÇTİ" yazmadan `release.sh` çalıştırılmaz.

### 9.2 Sürüm 2bd07df (Paket 03) geri dönüş planı

- 11 migration'ın tamamı ekleyicidir (yeni tablo, sütun, dizin; iki CHECK kısıtının gevşetilmesi). Var olan satır silinmez veya değiştirilmez; yalnız `expense_category` yeni varsayılan başlıklar ve `employee_pay_history` geçmiş doldurma ile artar.
- Önceki sürüm (0e8750f) yeni şemayla çalışır: yerelde 0e8750f API'si migration sonrası veritabanında giriş, panel, kasa defteri, cari, e-Fatura, personel ve yeni gider kaydı (idempotent) ile denendi, hata yok.
- **Kod sorunu:** `sudo /opt/dijitai-finans/current/deploy/scripts/release.sh 0e8750f` (veya §9 madde 1'deki elle bağlantı çevirme). Veritabanına dokunulmaz.
- **Veri sorunu (beklenmiyor):** servisler durdurulur, yayın öncesi yedek `restore.sh` ile yeni bir veritabanına açılır, doğrulanır, sonra karar verilir. Üretim veritabanının üzerine yazma yalnız `CONFIRM_OVERWRITE` ve sahibin yazılı onayıyla.
- Yayın sonrası `snapshot.sql` tekrar alınır; yevmiye sayısı yalnız yeni girişler kadar artabilir, `unbalanced` 0 kalmalıdır.

### 9.3 Paket 04 (şube paneli) yayını ve geri dönüş

- Migration'lar (sırayla, hepsi ekleyici): `20261218010000_integration_setting`, `20261218030000_branch_staff_role` (yalnız `UserRole` enum'a `BRANCH_STAFF` ekler), `20261218050000_branch_ops` (yeni tablolar; `document` yeni sütunlar ve `doc_one_target` kısıtının gevşetilmesi). Var olan satır değişmez.
- Yayından önce `sudo deploy/scripts/secrets-key.sh` (dalın kitinden): `SECRETS_KEY` sunucuda üretilir, ekrana yazılmaz; `OCR_ENABLED=off` eklenir.
- **SECRETS_KEY kurtarma:** şifreli kopya R2'de `…/anahtar/anahtar-secrets_key-<zaman>.age` (yedek temizliğinin dışında, değiştirilemez) ve sunucuda `BACKUP_DIR` altında. Sunucu kaybında sahibin bilgisayarındaki age özel anahtarıyla açılır: `age -d -i <sahip-anahtarı> anahtar-secrets_key-….age` → çıkan tek satır yeni sunucunun `api.env` dosyasına eklenir. Anahtar kaybolursa yalnız ekrandan girilen SMTP parolası ve VAPID anahtarı yeniden girilir; finansal veri bu anahtara bağlı değildir.
- **Belge okuma (OCR):** `OCR_ENABLED=off` iken kuyruk çalışmaz ve ekrandan açılamaz. Yerel ölçüm: tek fiş okumasında API süreci yaklaşık 220 → 270 MB, okuma ~0,85 sn. Sunucuda boş bellek ve swap ölçülmeden `on` yapılmaz. Açıkken de sonuç yalnız öneridir; belge türü, Şube belgeleri ekranında yetkili kullanıcı onaylayınca uygulanır.
- **Geri dönüş (güvenli prosedür):**
  1. `sudo deploy/scripts/rollback-compat.sh durum` — şube personeli sayısı.
  2. Şube personeli varsa: `sudo deploy/scripts/rollback-compat.sh hazirla` — bu hesaplar geçici olarak kapalı, kapsamsız, izinsiz finans çalışanına çevrilir; özgün rol/durum/izin/kapsam `ops_rollback_role_hold` tablosunda saklanır, oturumları düşer. Finansal kayıtlara dokunulmaz.
  3. `sudo /opt/dijitai-finans/current/deploy/scripts/release.sh 2bd07df` (yalnız kod; şema geri alınmaz, migration'lar ekleyici olduğu için eski kod yeni şemayla çalışır).
  4. Yeniden Paket 04+ sürüme geçince: `release.sh <yeni sürüm>` sonra `sudo deploy/scripts/rollback-compat.sh geri-al` (BRANCH_STAFF enum değeri yoksa reddeder).
- **İzole prova (2026-12-16, Paket 05):** geliştirme verisinin kopyası `finans_rb` (4 şube personeli). 2bd07df API: hazırlıktan önce Kullanıcılar 500 ve şube girişi 500; `hazirla` sonrası Kullanıcılar 200, panel 200, şube girişi 401 (hesap kapalı); `geri-al` sonrası güncel API'de şube girişi QR bağlantısıyla 200, 4 hesap özgün rolüyle geri geldi.
- Eski sürümde yönetici bu hesapları yeniden açsa bile kapsamsız oldukları için giriş kapalı kalır (kapsamsız hesap kapalıdır).

### 9.9 Paket 09 — şube operasyonu, OCR iyileştirme, personel ve vardiya (yayında değil)
- Migration'lar (ekleyici, sırayla): `20261223010000_ocr_reading`, `20261223030000_ocr_test_run`, `20261223050000_ocr_control`, `20261224010000_expense_lines` (branch_expense_line; branch_expense.recurringExpenseId/recurringPeriod + kart-ay tekilliği), `20261224030000_staff_schedule` (job_role, employee_assignment, shift_template, schedule_week, work_shift, work_record; employee'ye görev/departman/yönetici/hedef/izin tercihi/kullanıcı bağlantısı; çakışma için `btree_gist` EXCLUDE kısıtları; bildirim türüne SCHEDULE; RLS ve yedek okuma izni).
- Çakışma kısıtları `btree_gist` uzantısını kullanır; uzantı 20261211230000_security migrationından beri canlıda var, yeni uzantı gerekmez.
- Yeni yerel bağımlılıklar (API): `sharp`, `pdfjs-dist`, `@napi-rs/canvas`, `heic-convert` (önceden derlenmiş ikili; Ubuntu 24.04 x64 için ek paket gerekmez, yayında `pnpm install --frozen-lockfile` doğrulanmalı).
- Yeni ortam değişkenleri (hepsi güvenli varsayılanlı): `OCR_LAB_ENABLED=off` (Test Merkezi yükleme), `OCR_MODE=inline`, `OCR_MAX_PDF_PAGES=5`. `OCR_ENABLED` canlıda `off` kalır.
- İsteğe bağlı ayrı okuma servisi: `deploy/systemd/dijitai-finans-ocr.service` (kurulmaz; bkz. `docs/paket-09/OCR-KAYNAK.md`).
- Son tamamlamalar (09.16–09.21) migrationı: `20261225010000_paket09_son` (ekleyici: counterparty.partyClass varsayılan TRADE, staffing_need, work_shift.breakStart, user_invite + SECURITY DEFINER `user_invite_lookup`, ocr_test_run.sampleOrigin varsayılan UNKNOWN; RLS ve finans_app/finans_backup izinleri). Paket 09 toplam 6 migration, canlı 41 → 47.
- Davet bağlantısı `https://finans.dijitai.tr/davet/<anahtar>`; Nginx'te ek kural gerekmez (Next sayfası). OCR Test Merkezi açılış listesi: `docs/paket-09/OCR-TEST-MERKEZI-CANLI-KONTROL.md`.
- Geri dönüş: şema ekleyici; 5f3fbf4 yeni tabloları kullanmaz. Çok kategorili masraf (birden çok OPEX satırı) eski sürümde tek masraf olarak görünür, tutar doğrudur. Vardiya/puantaj verisi eski sürümde görünmez ama korunur.
- 09.23 kişisel QR kart ve hızlı giriş migrationı: `20261226010000_quick_login` (ekleyici: branch_device (açık anahtar), staff_login_card (durumlar), passkey_credential, login_session, quick_login_request, login_event; branch_setting'e quickLoginEnabled varsayılan KAPALI, cardShiftOnly kapalı, terminalLockMinutes 2, terminalCloseMinutes 15; SECURITY DEFINER `branch_device_lookup`, `branch_device_pair_lookup`, `staff_card_lookup`, `passkey_lookup`; RLS ve finans_app/finans_backup izinleri; login_event için uygulama rolü yalnız SELECT/INSERT). Paket 09 toplam 7 migration, canlı 47 → 48. Geri dönüş: kod release.sh ffba06f ile döner; yeni tablolar kalır ve eski kod onları okumaz. 2026-12-18 yerel kanıt: ffba06f API'si 48 migration'lı şemada 235/235 test geçti. Yayından önce açılmış oturumlar (oturum kimliksiz çerez) yeni kodda geçerli kalır (API testi).
- Yeni yerel bağımlılıklar: API `@simplewebauthn/server` (MIT), web `@simplewebauthn/browser` (MIT) ve `jsqr` (Apache-2.0). Ücretli veya harici hizmet yok.
- Yeni ortam değişkenleri (güvenli varsayılanlı): `QUICK_LOGIN=on`, `CARD_SESSION_HOURS=12`, `QUICK_LOGIN_IP_PER_MIN=120`, isteğe bağlı `WEBAUTHN_RP_ID`/`WEBAUTHN_ORIGIN`. Canlıda `PUBLIC_URL=https://finans.dijitai.tr` tanımlı olduğundan geçiş anahtarı ek ayar istemez. Hız sınırı ve geçiş anahtarı sınamaları bellekte tutulur: API tek süreç olarak çalışmalıdır (mevcut kurulum böyle).
- Kamera ile QR okuma HTTPS ister (canlıda var). Kart bağlantısı `https://finans.dijitai.tr/sube/kart#k=…`, cihaz eşleştirme `…/sube/cihaz#e=…`; anahtar adres parçasında (#) olduğundan Nginx günlüğüne yazılmaz. Nginx'te ek kural gerekmez.
- Geri dönüş: şema ekleyici; ffba06f yeni tabloları kullanmaz. Eski sürüme dönülürse kart ve geçiş anahtarı girişleri çalışmaz, parola ve QR bağlantılı giriş çalışmaya devam eder; kayıtlar korunur.

### 9.10 Ara paket 09.24–09.29 — mobil personel, konumlu mesai, Dijitai Pass, görevler (71c4f20 ile yayında)
- Migration (ekleyici): `20261227010000_ara_0924_0929` (canlı 48→49). Yeni tablolar personal_device, clock_event, work_correction, pass_card, responsibility_template, employee_responsibility, custody_item, expected_delivery(+_line), staff_task_rule, staff_task; branch_setting'e özellik ve konum sütunları, work_record'a source/startKey/endKey/reviewFlag, staff_login_card'a passCardId, business'a passColor. `wr_one_open` yalnız MOBILE kayıtlar için tekil.
- Yeni ortam değişkeni ve bağımlılık yok. Özellikler tüm şubelerde varsayılan kapalı; yayın sonrası `staffMobileEnabled/geoClockEnabled/tasksEnabled` hepsi false doğrulanmalı.
- Konum için HTTPS gerekir (canlıda var). Ham koordinat saklanmaz; Nginx erişim günlüğüne gövde yazılmaz (POST gövdesiyle gönderilir).
- Geri dönüş: şema ekleyici; 41a8b65 yeni tabloları kullanmaz (eski kod yeni şemada 249/249). Mobil kaynaklı açık mesai varsa önce kapatılmalı.

### 9.11 Paket 09.30 — kasa izni, NFC Dijitai Pass, sevkiyat QR ve terminal (71c4f20 ile yayında)
- Migration (ekleyici): `20261228010000_paket_0930` (9.10 ile birlikte canlı 48→50). Mevcut BRANCH_STAFF hesaplarına `branch_cash` eklenir. Yeni: `wr_open_guard` tetikleyicisi (çakışan çalışma aralığı reddi), pass_card tür/çip sütunları, business logo/yazı rengi, branch_device NFC okuyucu, nfc_read, expected_delivery sevkiyat no/kaynak/stok sahibi, delivery_receipt(+_line), delivery_event.
- Ortam: `NFC_SIMULATOR` canlıda tanımlanmaz veya `off` olur (üretimde `on` başlatmayı durdurur). Yeni bağımlılık: `decimal.js` (api).
- Yayın öncesi: mevcut yanlış çakışan açık çalışma kaydı yoksa sorun yok; tetikleyici yalnız yeni yazımları denetler.
- Geri dönüş: şema ekleyici. Eski Kullanıcılar ekranı kaydederken `branch_cash` iznini düşürür; dönüşte kullanıcı kaydı yapılmamalı veya izin yeniden verilmeli.

### 9.12 Birleşik yayın 09.24–09.33 (2026-12-18 23:37 TSİ yayında, 71c4f20)
- 09.32 migration `20261229010000_paket_0932` (department kataloğu, metin departmandan otomatik bağlama, lateGraceMinutes varsayılan 10) ve 09.33 migration `20261230010000_paket_0933` (work_break, leave_attachment, izin türleri/durumları, vardiya grubu, maxConcurrentBreaks boş). Dördü birlikte canlı 48→52; hepsi ekleyici.
- Yerel prova, yayın sırası, yayın sonrası salt okunur kontroller, pilot açılış listesi ve geri dönüş: `docs/yayin-09.24-09.33/YAYIN-HAZIRLIGI.md`. Prova: `compare-snapshot.sh` GEÇTİ, eski tabloların satır sayıları ve finans karmaları aynı.
- Geri dönüş `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0`; eski kod 52 migration'lı şemada 249/249.

### 9.13 Paket 10 — lisans/kota, uç taraması, felaket kurtarma (3770696 ile yayında)
- Migration `20261231010000_paket_10_plan` (ekleyici, 52→53): `tenant_plan` (RLS; finans_app yalnız SELECT). Satır yoksa sınırsız.
- Sınır yönetimi yalnız sunucuda: `set -a; . /etc/dijitai-finans/migrate.env; set +a; node /opt/dijitai-finans/current/apps/api/dist/admin/plan-cli.js --slug <kısa-ad> [--isletme N --sube N --kullanici N --personel N --belge-mb N --bitis YYYY-AA-GG]` ("yok" sınırı kaldırır).
- `restore.sh` yeni `KEEP_OWNERSHIP=1` kipi (felaket kurtarma; sahiplik ve haklar korunur). Haftalık geri yükleme testi varsayılan kipte kalır. Kılavuz: `docs/FELAKET-KURTARMA.md`.
- Geri dönüş `release.sh 71c4f20fba170becfe1a5ebccb0915b3028da45b`; eski kod tenant_plan'ı kullanmaz.

### 9.14 Paket 10.1 — dayanıklılık, güvenlik ve yayın kabul kontrolleri (2026-12-21 14:14 TSİ yayında, 3770696)
- Migration `20261231020000_paket_10_1_haklar` (yalnız hak; 53→54): `01-roles.sql`'in eski varsayılanı nedeniyle uygulama rolünde kalan fazladan hakları (81 tablo, çoğu DELETE) kaldırır ve finans_app için varsayılan tablo/dizi hakkını siler. Test ortamıyla aynı asgari küme. Yayından önce ve sonra salt okunur: `sudo -u postgres psql -d finans_prod -f deploy/sql/acl-check.sql` (yayından sonra "HAK DENETİMİ GEÇTİ" beklenir).
- `backup.sh`: döküm artık sahiplik ve tablo haklarını içerir (`--no-owner --no-privileges` kaldırıldı). Zamanlama ve saklama değişmedi. Haftalık/gecelik geri yükleme testi hakları yine yüklemez.
- `restore.sh`: `KEEP_OWNERSHIP=1` hak içermeyen yedeği algılayıp durur (çıkış 6); eski yedekler için `DATA_ONLY=1` kipi (`docs/FELAKET-KURTARMA.md` §5–6).
- `deploy/sql/01-roles.sql`: yeni kurulumda finans_app'e varsayılan hak verilmez.
- Kota kontrolü eşzamanlı isteklerde atomik (müşteri + tür anahtarlı danışma kilidi; sınırsız müşteride kilit yok). Başarısız dosya yüklemeleri `document.upload_failed` denetim kaydına yazılır. Yeni uç `GET /api/kurulum/depolama` (merkez yöneticisi; yalnız sayı/bayt).
- Geri dönüş `release.sh 71c4f20fba170becfe1a5ebccb0915b3028da45b` (yalnız kod; 71c4f20 kodu 54 migration'lı şemada 299/299 test geçti).
- Not (§3 güncellemesi): aynı sunucuda Holy Cup servisleri de çalışıyor; §3 kapasite tablosundaki "sunucuda başka ürün yok" 2026-12-12 ölçümüdür.

### 9.15 Paket 10.2 — kritik belge kotası, saatlik yedek (2026-12-21 16:51 TSİ yayında, 9b1d961)
- 54→55 migration (yalnız `document_gap` tablosu, ekleyici). Ön kontrol /root/dijitai-finans-preflight/20261221T131742Z GEÇTİ.
- Saatlik yedek §7.1 ile açıldı (16:52). Geri dönüş `release.sh 37706969618ed4e726b9cbb88782eb808ef6ee30` (yalnız kod).

### 9.16 Parola sayacı ve izin kuralı (2026-12-21 17:44 TSİ yayında, 44250b1)
- Migration yok, yeni ortam değişkeni zorunlu değil (`PASSWORD_FAIL_LIMIT=10`, `PASSWORD_FAIL_WINDOW_MIN=15` varsayılan).
- Nginx ve PostgreSQL ayarı değişmez. Geri dönüş: `release.sh 9b1d9614a4f6c6655f0d4d76d6a2538df2d1aaa6` (yalnız kod).

### 9.17 A7b — Holy Cup Master gün cirosu alıcısı (yayında: 01c3910, 25.12.2026)
- Taban: canlı 8d1b208 (24.12; F3/F10/F4/F9 ve Adisyon Pass dahil, canlı sürüm 25.12'de sunucuda `readlink` ile görüldü). Yalnız A7b eklenir. e3d57d2 tabanlı ilk hazırlık (32b5c0f, `claude/a7b-canli`) yayınlanmadı; yayınlanmamalı, 8d1b208 kodunu geri alır.
- 60→61 migration `20261231100000_external_day_revenue`: yalnız dört yeni tablo (external_source_key, external_branch_map, external_payment_map, external_day_revenue) ve bunların satır güvenliği. Var olan tabloya dokunmaz; 8d1b208 kodu yeni şemayla çalışır.
- Yeni ortam değişkeni yok. Master tarafında gönderim kapalıdır (FINANS_SYNC=off); anahtar üretilip Master'a girilene kadar uca istek gelmez.
- Sıra: `preflight.sh <sha>` → "ÖN KONTROL GEÇTİ" → `release.sh <sha>`.
- Geri dönüş: `release.sh 8d1b208eeb3399385d8a759cfd606a9c311845d3` (yalnız kod; yeni tablolar kalır, eski kod kullanmaz).

## 10. Yayın kapısı (her sürüm)

- Birim, gerçek PostgreSQL entegrasyon, Playwright (masaüstü + mobil), tip kontrolü, lint ve derleme geçti.
- §7 kabul testleri ve yetki/izolasyon olumsuz testleri geçti.
- Kapasite ölçümü bu dosyaya işlendi; yedek ve geri yükleme testi canlı ortamda en az bir kez başarıyla çalıştı.
- Dijitai UX kabul listesinde kritik kriter "Kaldı" veya "Test edilmedi" değil.

### 9.4 Paket 05 yayını (kullanıcı kontrollü yayın isteği 2026-12-16 20:27 TSİ)
- Migration'lar (ekleyici): 20261219010000_expense_draft, 20261219030000_integration_connection, 20261219050000_branch_sales_remittance, 20261219070000_notification_preference, 20261219090000_cash_count_control (fiziksel sayım tablosu + değiştirilemezlik tetikleyicileri, `cash_count.diffStatus` varsayılan LEGACY, `control_setting.branchAutoApprove` varsayılan kapalı).
- Geri dönüş uyumluluğu sınandı: 6fc1bc2 API test paketi (113 test) bu beş migration uygulanmış şemada geçti. Dönmeden önce `rollback-compat.sh durum` çıktısında onay bekleyen gün sonu, teslim alınmamış nakit ve onay bekleyen sayım farkı 0 olmalı; eski sürüm ana ayarı bilmez ve şube limitlerini uygular (dönüşte şube limitleri 0'a çekilmeli).
- 2026-12-16 ilk yayın denemesi: `rollback-compat.sh durum` canlıda postgres sahipli `ops_rollback_role_hold` tablosu oluşturdu; finans_backup okuyamadığı için release.sh yedek adımında durdu (migration uygulanmadı, canlı değişmedi). Boş tablo kaldırıldı. Düzeltme: `durum` artık hiçbir şey yazmaz; tablo yalnız `hazirla` ile oluşturulur, finans_backup'a SELECT verilir ve `geri-al` sonunda kaldırılır. Önce `deploy/scripts/preflight.sh` ile yedek + geri yükleme + migration provası.
- Yeni ortam değişkenleri isteğe bağlı: OCR_CONCURRENCY, OCR_TIMEOUT_MS, OCR_MAX_RSS_MB, OCR_MIN_FREE_MB, OCR_MAX_PIXELS (deploy/env/api.env.example). OCR_ENABLED=off kalır.
- Geri dönüş (6fc1bc2): şema ekleyici olduğu için kod geri alınabilir. Önce onay bekleyen gün sonu satışları ve teslim alınmamış nakit gönderimleri sonuçlandırılmalı (eski sürüm bunları göstermez; bekletilen kasa sayımları kaydedilmez).

### 9.5 Paket 06 — yedek güvencesi ve sistem izleme (2026-12-16 yayında)
- `backup.sh`: sunucu dışı kopya `OFFSITE_ATTEMPTS` (varsayılan 4) kez, artan bekleme ile (0/30/90/270 sn, `RETRY_BASE_SEC`) denenir. Her denemeden sonra dosya ve `.sha256` karşı taraftan indirilerek bayt bayt karşılaştırılır (`rclone check --one-way --download`). Sonuç `OPS_STATUS_DIR/backup.json` ve `backup-history.jsonl` (son 90) dosyalarına yazılır. Sunucu dışı kopya doğrulanamazsa iş başarısız sayılır, HEALTHCHECK_URL/fail çağrılır.
- `restore-test.sh`: varsayılan kaynak artık sunucu dışındaki son yedek (`RESTORE_SOURCE=offsite`). İndirilen dosyanın sha256 özeti, şifre çözme, geçici veritabanına açma ve denge/çakışma kontrolleri yapılır; sonuç `restore-test.json`. Zamanlayıcı günlük 04:30.
- 2026-12-22: `restore-test.sh` açılan kopyayı canlıyla da karşılaştırır. Uygulanmış migration listesi: kopyada canlıda olmayan migration varsa hata (çıkış 5); canlı daha yeniyse (yedekten sonra yayın) yalnız uyarı ve `migrationsBehind`. Tablo listesi farklıysa hata (çıkış 6; canlı daha yeniyse uyarı). Her tablonun kesin satır sayısı toplanır; yedekten sonra veri değişebildiği için fark yalnız raporlanır (`rows`, `prodRows`, `tablesDiffering`). `journal` ve `journal_line` silinmediği için kopyada canlıdan fazla satır varsa hata (çıkış 7). Yalnız sayı okunur, satır içeriği okunmaz. Yerel olumsuz testler: canlı yeni migration (uyarı, geçti), yedekte fazla migration (5), tablo farkı (6), canlıda eksik yevmiye satırı (7), canlıda artan veri (geçti).
- `resource-sample.sh` (salt okunur, 5 dakikada bir): işlemci, yük, bellek, takas, disk ve yalnız bu ürünün hizmetleri (api, web, postgresql@16-main, nginx). Holy Cup veya başka uygulamaların ayrıntısı toplanmaz; hiçbir ayar değişmez. `resources.jsonl` son 8640 satır (30 gün).
- Uygulama yalnız okur: Ayarlar › Sistem ve kabul testi › Sistem durumu (yalnız merkez yöneticisi). Yedek başarısız/gecikmiş, sunucu dışı kopya doğrulanmamış, geri yükleme başarısız/gecikmiş, disk ≥ %85, kullanılabilir bellek < 500 MB veya hizmet durmuşsa merkez yöneticilerine "Sistem uyarısı" bildirimi gider; sorun bitince bildirim kapanır.
- Kurulum (yayın sırasında, kullanıcı onayıyla): `sudo deploy/scripts/install-app.sh izleme`. `/var/lib/dijitai-finans/ops` (sahip dijitai-finans-backup, grup dijitai-finans, 2750) oluşturur, backup.env ve api.env'e yoksa `OPS_STATUS_DIR` ekler, birimleri kurar, kaynak zamanlayıcısını açar. Şifreleme alıcıları, `restore-test.key`, R2 ayarı ve SECRETS_KEY değişmez.
- İlk deneme 501 hatası incelemesi: `docs/YEDEKLEME-INCELEME.md`.
- Migration: `20261220010000_ops_uat` (ekleyici: bildirim türü SYSTEM, `uat_run`, `uat_step_result`).

### 9.6 Paket 06 — Dijitai AI (2026-12-16 yayında)
- Migration `20261220030000_dijitai_ai` (ekleyici: ai_setting, ai_finding, ai_finding_event, ai_analysis_run, ai_question, ai_usage, ai_error, ai_cache; RLS ve finans_backup okuma izni).
- `AI_SCHEDULE` (varsayılan `on`): günlük özet saatinde denetçiler bir kez çalışır. Kapatmak için `AI_SCHEDULE=off`.
- Harici yapay zekâ çağrısı varsayılan kapalıdır ve bu sürümde gerçek sağlayıcı istemcisi yoktur; sunucudan dışarı istek çıkmaz. Anahtar girilirse SECRETS_KEY ile şifrelenir (SECRETS_KEY değiştirilmez).
- Geri dönüş: şema ekleyici; 766a816 bu tabloları kullanmaz.

### 9.6.1 Yedek rclone sürümü (2026-12-16)
- Sistem rclone'u (1.60.1) R2'de yüklemeden sonra `HEAD ?versionId=` isteğine 501 alıyordu. Resmî rclone v1.76.1 SHA256SUMS ile doğrulanıp `/opt/rclone-v1.76.1/rclone` olarak kuruldu; yalnız `/etc/dijitai-finans/backup.env` sonundaki `PATH=/opt/rclone-v1.76.1:...` satırıyla finans yedek, geri yükleme ve kaynak birimleri kullanır. `/usr/bin/rclone` değişmedi.
- Geri dönüş: backup.env'den o PATH satırını ve yorumunu silmek (yedek: backup.env.bak-20261216T195504Z).

### 9.7 Paket 07 — finansal planlama (yayında değil)
- Migration'lar (ekleyici): `20261221010000_partner_kinds` (LedgerKind'e EQUITY, PARTNER), `20261221030000_planning` (partner, journal.partnerId + tür denetimi, şube bütçesi için ayrı `budget_branch_line` tablosu — `budget_line` şeması değişmez —, cost_behavior, plan_scenario; RLS ve yedek okuma izni).
- `AI_PROVIDER_CLIENTS` (varsayılan kapalı): gerçek sağlayıcı istemcisini kaydeder. Canlıda açılmaz; açmak ayrı onay ister.
- Geri dönüş: şema ekleyici; 5fbb530 yeni tabloları kullanmaz. Prova: 5fbb530 API testleri yeni şemada 145/145 geçti (ilk taslakta budget_line anahtarı değiştiği için eski sürümün bütçe kaydı 500 veriyordu; şube bütçesi ayrı tabloya alınarak giderildi). EQUITY/PARTNER türlü satırlar eski sürümde tanınmayan hesap türü olur; canlıda ortak hareketi girildiyse geri dönüş öncesi değerlendirilmeli.

### 9.8 Paket 08 — şube gün sonu, POS ve OCR (yayında değil)
- Migration'lar (ekleyici): `20261222010000_day_end_pos` (pos_terminal, day_end_report, day_end_pos_line, day_end_revision, document.posTerminalId; RLS ve yedek okuma izni), `20261222030000_expense_paid_from` (branch_expense paidFrom denetimine COMPANY_CARD ve CREDIT eklenir).
- Yeni ortam değişkeni yok. `OCR_ENABLED` canlıda `off` kalır.
- Geri dönüş: şema ekleyici; 9f01fe6 yeni tabloları kullanmaz. COMPANY_CARD/CREDIT kaynaklı masraf girildiyse eski sürüm bunları "kasa dışı" olarak tanımaz; geri dönüş öncesi değerlendirilmeli.
