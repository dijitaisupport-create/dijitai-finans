# RPO ve RTO iyileştirme önerisi (Paket 10.1)

Durum: **öneri.** Canlı yedekleme zamanlaması ve PostgreSQL ayarları değiştirilmedi. Karar kullanıcıdadır.

## Mevcut durum

| Ölçü | Değer | Kaynak |
|---|---|---|
| Yedek | Her gece 03:30 (İstanbul) tam mantıksal döküm (`pg_dump -Fc`), `age` ile şifreli, R2'ye kopya ve bayt bayt doğrulama | `deploy/systemd/dijitai-finans-backup.timer`, `backup.sh` |
| Saklama | Sunucuda 7 gün, R2'de 35 gün | `backup.env.example` |
| Geri yükleme doğrulaması | Her gece 04:30, R2'deki son kopyadan geçici veritabanına | `restore-test.timer` |
| RPO | En kötü durumda yaklaşık 24 saat (03:30'dan hemen önceki arıza) | Hesap |
| RTO | Hedef 2 saat, **ölçülmedi** | FELAKET-KURTARMA.md |
| Ölçülen yerel geri yükleme | 2,9 MB şifreli döküm: 1,2–1,5 sn (sentetik 12 ay, 14.858 yevmiye, 4 belge) | Paket 10.1 tatbikatı |

Önemli: müşteri dosyaları (fiş, fatura, Z raporu, POS belgesi, izin eki, logo) **veritabanının içinde** tutulur. Bu,
dosyaların veritabanıyla birlikte yedeklenmesini sağlar, ama veritabanının büyümesini belgeler belirler.

Büyüme tahmini (varsayım, ölçüm değil): 10 şubede günde şube başına 5 belge, ortalama 0,5 MB → günde ~25 MB, ayda ~0,75 GB,
yılda ~9 GB. Gerçek değer Sistem durumu › Dosya alanı kartından izlenmeli.

## Alternatifler

Fiyat: Cloudflare R2 standart depolama GB-ay başına 0,0185 USD (1 Ocak 2027 öncesi başlayan hesaplarda 15 Mart 2027'ye kadar
0,015 USD), aylık 10 GB ücretsiz, veri çıkışı ücretsiz, A sınıfı işlem milyon başına 4,50 USD
([R2 fiyatları](https://developers.cloudflare.com/r2/pricing/), 2026-12-18 itibarıyla). Tutarlar yaklaşık, KDV hariç.

| | A. Mevcut (günlük) | B. Saatlik şifreli tam döküm | C. Artımlı yedek | D. WAL arşivleme + belirli ana dönüş (PITR) |
|---|---|---|---|---|
| Nasıl | Gece bir kez `pg_dump` | Aynı betik saatte bir (ör. 07:00–24:00) | pgBackRest ile tam + artımlı/fark yedek. PostgreSQL 16'da yerleşik artımlı yedek yok (PG 17 ile geldi) | pgBackRest (veya WAL-G) ile haftalık temel yedek + sürekli WAL kopyası, şifreli depo R2'de |
| Veri kaybı penceresi (RPO) | ≤ 24 saat | ≤ 1 saat (gece saatlerinde ≤ 7 saat, işlem yok) | Yedek sıklığı kadar (ör. saatlik artımlı → ≤ 1 saat) | ≤ `archive_timeout` (öneri 300 sn → ≤ 5 dk) |
| Kurtarma süresi (RTO, yalnız veri) | Döküm boyutuna bağlı; bugün saniyeler | Aynı | Tam + artımlıların açılması; dökümden hızlı | Temel yedek + WAL yeniden oynatma; düşük yazma hacminde dakikalar |
| Sunucu yükü | Gecede bir tam okuma | Saatte bir tam okuma + sıkıştırma + şifreleme. 1 GB'ta önemsiz, 10 GB'ta saat başı birkaç dakika CPU/IO | Yalnız değişen dosyalar; düşük | Sürekli ama küçük (yalnız değişiklikler). Haftalık temel yedekte tam okuma |
| Depolama (1 GB veritabanı) | 35 × 1 GB ≈ 35 GB → ~0,5 USD/ay | 48 saatlik + 35 günlük ≈ 83 GB → ~1,5 USD/ay | ~10–20 GB → ücretsiz katman–0,2 USD/ay | 2 temel yedek + 14 gün WAL ≈ 5–15 GB → ücretsiz katman–0,1 USD/ay |
| Depolama (10 GB veritabanı) | ~350 GB → ~6 USD/ay | ~830 GB → ~15 USD/ay | ~60–100 GB → ~1–2 USD/ay | ~30–60 GB → ~0,5–1 USD/ay |
| Uygulama karmaşıklığı | Düşük (çalışıyor) | Düşük: yalnız zamanlayıcı ve saklama kuralı | Orta: yeni araç, depo yapılandırması | Orta–yüksek: yeni araç, `postgresql.conf` değişikliği, izleme, PITR tatbikatı |
| Güvenlik | age, iki alıcı; sahip anahtarı sunucu dışında | Aynı | pgBackRest depo şifrelemesi (simetrik parola sunucuda durur) | Aynı (simetrik parola sunucuda). Sunucu ele geçirilirse depo parolası da ele geçer; age'deki "özel anahtar sunucuda yok" özelliği korunmaz |
| İşletim riski | Bilinen | R2 işlem sayısı ve saklama silme kuralı doğru kurulmalı | Yedek zinciri: tam yedek bozulursa artımlılar işe yaramaz | `archive_mode=on` **PostgreSQL yeniden başlatma** ister. Aynı sunucudaki diğer uygulamalar (Holy Cup) aynı PostgreSQL kümesini kullanıyorsa onları da etkiler; bu doğrulanmadı. WAL arşivi takılırsa disk dolabilir (izleme şart) |

## Öneri

1. **Mevcut günlük `age` yedekleri korunur** (bağımsız ikinci hat; sahip anahtarı sunucuda değil).
2. **Kısa vadede (1 Ocak 2027 öncesi):** B seçeneği. Saatlik şifreli döküm, 07:00–24:00 arası, saatlikler 48 saat
   saklanır, gece dökümü 35 gün. Mevcut betik aynen kullanılır, yalnız yeni bir zamanlayıcı ve saatlik dosyalar için ayrı
   önek ve saklama kuralı eklenir. RPO iş saatlerinde ≤ 1 saate iner. Veritabanı küçükken yük ve maliyet önemsizdir.
3. **Veritabanı ~2 GB'ı geçtiğinde veya 2027'nin ilk çeyreğinde:** D seçeneği (pgBackRest + WAL arşivi, 14 gün PITR,
   `archive_timeout=300`). Öncesinde: aynı sunucuda Holy Cup'ın aynı PostgreSQL kümesini kullanıp kullanmadığı salt
   okunur olarak doğrulanmalı, yeniden başlatma için bakım penceresi seçilmeli, geçici sunucuda PITR tatbikatı yapılmalı.
4. **RTO ölçümü:** geçici bir sunucuda (veya yerel sanal makinede) sıfırdan kurulum + R2'den kurtarma zamanlı olarak
   yapılmadan 2 saatlik hedef doğrulanmış sayılmaz. Tahmini bileşenler: yeni sunucu teslimi (sağlayıcıya bağlı,
   bilinmiyor), `bootstrap-server.sh` + `install-app.sh` 30–45 dk, indirme + geri yükleme dakikalar, DNS geçişi (TTL'ye bağlı).

Bu öneri onaylanırsa yapılacak değişiklikler (yayın onayıyla birlikte): yeni `dijitai-finans-backup-hourly.timer`,
`backup.sh` için önek ve saklama parametresi, Sistem durumu ekranında saatlik yedeğin de gösterilmesi, DEPLOYMENT.md güncellemesi.
