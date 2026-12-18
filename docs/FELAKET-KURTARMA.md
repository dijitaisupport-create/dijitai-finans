# Felaket kurtarma çalışma kılavuzu — Dijitai Finans

Hazırlayan: Claude, 19.12.2026 (Paket 10). Bu belge canlıda hiçbir şeyi değiştirmez. Aşağıdaki her adım sunucuda yetkili kişinin açık kararıyla uygulanır.

## 1. Hedefler ve dayanaklar

| Konu | Değer | Dayanak |
|---|---|---|
| Veri kaybı penceresi (RPO) | En çok 24 saat; her yayından hemen önce ek yedek alınır | Gece 03:30 şifreli yedek + `preflight.sh`/`release.sh` yedekleri |
| Yeniden çalışır hale gelme (RTO) hedefi | 2 saat (ilk öneri) | DEPLOYMENT.md §7. Sunucu kaybı senaryosu gerçek ortamda **ölçülmedi** |
| Yedek yeri | Sunucuda `/var/backups/dijitai-finans` + Cloudflare R2 `dijitai-finans-yedek` (kopyası indirilerek doğrulanır) | backup.sh |
| Şifreleme | age, iki alıcı: sahip anahtarı (yalnız kullanıcının bilgisayarında, Belgeler\Dijitai-Finans-Yedek) ve sunucudaki `restore-test.key` | setup-offsite-r2.sh |
| Haftalık kanıt | Pazar 05:00: R2'deki son yedek geçici veritabanına açılır, dengesiz kayıt 0 olmalı | restore-test.sh, Ayarlar › Sistem durumu |

**Kritik nokta:** Sunucu tümüyle kaybedilirse `restore-test.key` de kaybolur. O zaman yedeği yalnız kullanıcının bilgisayarındaki **sahip anahtarı** açar. Bu anahtarın ikinci bir güvenli kopyası olmalıdır (ör. şifreli USB, kasada). Anahtar kaybolursa yedekler açılamaz.

## 2. Yerel prova (19.12.2026, geliştirme konteyneri)

Sentetik pilot veritabanı kullanıldı (14.820 yevmiye, 122 tablo, 53 migration). Sırasıyla:

1. `pg_dump -Fc` çıktısı age ile şifrelendi ve sha256 özeti alındı. Yedek 2,5 MB, 0,3 sn sürdü.
2. `KEEP_OWNERSHIP=1 restore.sh` ile yeni bir veritabanına açıldı. Özet doğrulandı, 1,4 sn sürdü.
   - 122 tablonun sahibi `finans_owner`.
   - 120 RLS politikası geldi.
   - Uygulama rolü yevmiyeyi okuyabiliyor; silemiyor ve lisans tablosuna yazamıyor (yedekteki haklar aynen geldi).
3. `snapshot.sql` ve `compare-snapshot.sh`: **KARŞILAŞTIRMA GEÇTİ**, 61 bakiye ve karma satırı aynı.
4. API, geri yüklenen veritabanına kısıtlı rolle bağlandı. Giriş, panel, aylık panel, Kim Nerede ve lisans uçları 200 döndü. Yeni bir gider kaydı yazıldı (201). Hata günlüğü boştu.
5. Varsayılan kip (`KEEP_OWNERSHIP` yok, haftalık testin kullandığı) değişmeden çalıştı.
6. Dolu hedefin üzerine yazma koruması çalıştı: CONFIRM_OVERWRITE verilmeden reddedildi.

Geçici anahtar, yedek ve veritabanları silindi. Bu prova gerçek sunucu kaybını ölçmez; sunucu kurulum süresi tahmin edilmedi.

**Bu pakette düzeltilen eksik:** `restore.sh` daha önce yalnız sahipsiz ve haksız geri yükleme yapıyordu. Bu kip doğrulama için yeterli, ancak uygulama böyle bir veritabanında çalışamaz: kısıtlı rolün hakları ve migration sahipliği eksik kalır. `KEEP_OWNERSHIP=1` kipi eklendi.

## 3. Senaryolar

### 3.1 Hatalı sürüm (en olası)
`sudo /opt/dijitai-finans/current/deploy/scripts/release.sh <önceki commit>`. Migration'lar ekleyici olduğundan veritabanına dokunulmaz. Önceki commit HANDOVER.md ve memory kayıtlarında. Paket 04 öncesine dönülürse `rollback-compat.sh` adımları uygulanır (DEPLOYMENT §9.3).

### 3.2 Tek kayıt veya küçük veri hatası
Geri yükleme **yapılmaz**. Uygulamada ters kayıt ve gerekçeli düzeltme kullanılır. Kesinleşen kayıt silinmez.

### 3.3 Yanlış toplu işlem veya veritabanı bozulması (sunucu sağlam)
1. `systemctl stop dijitai-finans-api dijitai-finans-web`. Kullanıcılara bakım bildirilir.
2. Bozuk durumun yedeği alınır: `systemctl start dijitai-finans-backup.service`. Kanıt olarak saklanır, üzerine yazılmaz.
3. Uygun yedek seçilir: hatadan önceki son gece yedeği ya da yayın öncesi yedek.
4. Yedek **yeni** bir veritabanına açılır:
   `sudo -u postgres env KEEP_OWNERSHIP=1 /opt/dijitai-finans/current/deploy/scripts/restore.sh <dosya.dump.age> finans_prod_kurtarma /etc/dijitai-finans/restore-test.key`
5. Doğrulanır:
   - `snapshot.sql` çıktısı alınır.
   - Dengesiz kayıt 0 olmalı.
   - Migration sayısı koddakiyle aynı olmalı.
   - Ana tabloların satır sayıları yedek tarihine uymalı.
6. Karar verilir (kullanıcı onayı). Seçenek A: `/etc/dijitai-finans/{api,migrate}.env` içindeki veritabanı adı yeni veritabanına çevrilir. Seçenek B: veritabanı adları değiştirilir (`ALTER DATABASE … RENAME`). Eski veritabanı silinmez.
7. Servisler başlatılır. Sağlık kontrolü, giriş ve panel denetlenir. Yedek ve geri yükleme testi zamanlayıcıları kontrol edilir.
8. Yedek tarihinden sonra girilen kayıtlar kaynaklarından (banka, Luca, Genresman, şube gün sonu) yeniden girilir. Aktarım mükerrer kayıt üretmez (dosya özeti ve satır kimliği).

### 3.4 Sunucunun tümüyle kaybı
1. Yeni sunucu kurulur: Ubuntu 24.04, `bootstrap-server.sh` ve DEPLOYMENT §4 adımları 1–5 (`sirlar`, `veritabani`, `depo-anahtari`, `kod`, `surum <son canlı commit>`).
   - `surum` adımı boş veritabanına migration uygular. Kurtarmada bundan sonra veritabanı yedekten açılacağı için, `surum` öncesinde `finans_prod` yerine boş bir hedef bırakılır ya da `surum`'dan sonra adım 3 hedef olarak `finans_prod_kurtarma` ile yapılıp adlar değiştirilir.
2. R2 erişimi yeniden kurulur: `setup-offsite-r2.sh`. Son yedek indirilir: `rclone copy finans-yedek:dijitai-finans-yedek/prod/<dosya> .` (aynı adlı `.sha256` dosyasıyla birlikte)
3. Yedek, kullanıcının bilgisayarındaki **sahip anahtarıyla** açılır. Anahtar sunucuya geçici olarak 0600 izinle kopyalanır, iş bitince silinir.
   `sudo -u postgres env KEEP_OWNERSHIP=1 restore.sh <dosya> finans_prod_kurtarma <sahip_anahtarı>`
4. 3.3'teki doğrulama ve yönlendirme adımları uygulanır.
5. DNS A kaydı yeni IP'ye çevrilir. `install-app.sh nginx-http` → `tls` → `nginx` çalıştırılır. Ardından `install-app.sh yedek` ile yeni sunucuda yedek ve test zamanlayıcıları açılır.
6. Yeni `restore-test.key` üretilir ve alıcı listesi güncellenir. Eski sunucunun anahtarları geçersiz sayılır.

### 3.5 Sunucu dışı depoya (R2) erişim kaybı
Gece yedeği sunucuda devam eder; Sistem durumu "Sunucu dışı kopya doğrulanamadı" uyarısı verir. Erişim düzeltilene kadar her gün bir yedek elle başka güvenli yere alınmalıdır. Bu ancak kullanıcı kararıyla ve şifreli dosyayla yapılır.

## 4. Açık riskler
- Sahip anahtarının tek kopyası kullanıcının bilgisayarında. İkinci güvenli kopya kullanıcı kararıdır.
- Sunucu kaybı senaryosu gerçek ortamda denenmedi. Kurulum süresi ölçülmedi, RTO 2 saat yalnız hedeftir.
- Canlı veritabanı bugün küçük (yevmiye 0). Gerçek veri büyüdükçe yedek ve geri yükleme süreleri haftalık testten izlenmeli.
- Yerel provada `finans_backup` rolü geçici oluşturuldu. Sunucuda bu rol 01-roles.sql ile zaten var.
