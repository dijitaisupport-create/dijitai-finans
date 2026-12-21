# Paket 10.2 — Teslim raporu

Tarih: 21.12.2026 (TSİ). Dal: `claude/paket-10-2-lisans-yedekleme` (canlı 3770696 üstüne). **Yayınlanmadı.**
Canlı veritabanına bağlanılmadı; müşteri lisans sınırları değiştirilmedi; OCR kapalı; Holy Cup'a dokunulmadı; Paket 11'e başlanmadı.

## Özet

| Kalem | Durum | Kanıt |
|---|---|---|
| A. Kritik belge kotası | Tamam | `test/paket102-kritik-belge.test.ts` (6 test, 24 ve 20 eşzamanlı yükleme dahil) |
| B. Ayrı lisans sayaçları | Tamam (yalnız bilgi) | Aynı dosyada 2 test; Sistem durumu › Lisans ve kullanım |
| C. Saatlik şifreli yedek | Tamam, **zamanlayıcı kapalı gelir** | Yerel betik sınaması (aşağıda), `test/paket102-saatlik-yedek.test.ts` (3 test) |
| D. Hız sınırı incelemesi | İnceleme + öneri; kod değişmedi | `docs/HIZ-SINIRI-INCELEMESI.md` |
| E. Anahtar kılavuzu | Tamam | `docs/YEDEK-ANAHTARI-KILAVUZU.md` §3 |
| Yayın kayıtları | Tamam | HANDOVER, DEPLOYMENT §3, FELAKET-KURTARMA (Holy Cup ayrı küme 5433), hak denetimi çıktısı sıralı |

Veritabanı: +1 ekleyici migration `20261231030000_paket_10_2_belge_eksigi` (canlı 54 → 55). Yalnız yeni `document_gap`
tablosu (RLS, bileşik yabancı anahtarlar, uygulama rolüne SELECT/INSERT/UPDATE, yedek rolüne SELECT). Mevcut veri değişmez.
`deploy/sql/acl-check.sql` yeni tabloyu içerir; yerel finans_dev ve finans_test üzerinde "HAK DENETİMİ GEÇTİ".

## A. Kritik belge kotası

- **Sınıflandırma sunucuda**, belgenin bağlandığı kayda göre yapılır; istemcinin gönderdiği tür kritik yapmaz:
  - Şube masrafına bağlı veya masraf başlatan belge → gider belgesi.
  - Vardiya / gün sonuna bağlı Z raporu, POS gün sonu (cihaz seçilen veya yemek kartı raporu dahil) ve dekont.
  - Merkezde gider/maliyet hareketine eklenen belge → gider belgesi; ödeme ve personel avansı hareketine → ödeme dekontu.
  - Normal: kira sözleşmesi, e-Fatura eki, satış belgesi, teslimat fotoğrafı, irsaliye, izin eki, kart logosu.
- **Eşikler** (sınır tanımlıysa; bugün canlıda sınır yok, davranış değişmez):
  - %80'e ulaşınca merkez yöneticilerine bir kez bildirim.
  - %100'de normal belge reddedilir ("Belge alanı sınırına ulaşıldı…" — mevcut ileti).
  - Kritik belge toplam alanın %10'u kadar ek alana kaydedilir; %100 bildirimi gider.
  - Ek alan da doluysa: **finansal kayıt korunur**, belge **eksik belge** olarak işaretlenir (`document_gap`), yöneticiye
    "ek alan da doldu" bildirimi gider. Şube masrafı formunda personel "Masraf kaydedildi, belge eklenemedi" uyarısını görür.
  - Bildirim anahtarları sınır değerini içerir (`doc-space:80:<MB>`); sınır değişirse yeniden bildirilir, aynı eşik tekrar etmez.
- **Sonradan yükleme:** alan açılınca belge aynı kayda (Masraflarım › belge ekle, gün sonu belgesi, merkez hareketi) yüklenir;
  eksik belge satırı kendiliğinden kapanır ve hangi belgeyle kapandığı kaydedilir. Merkez › Eksik belgeler ekranında
  "Belge alanı dolduğu için eklenemeyen kritik belgeler" tablosu ayrı görünür.
- **Onay kuralları atlanmaz:** belge eklenemeyen masraf "belge yok" sayılır; belge zorunluluk sınırının üstündeyse
  kendiliğinden onay verilmez (testte: kendiliğinden onay açık + limit 5.000 TL + belge sınırı 100 TL → 450 TL masraf
  merkez onayına düştü).
- **Hiçbir belge silinmez veya kapatılmaz;** sınır dolu iken mevcut belge indirildi (200).
- **Eşzamanlılık:** Paket 10.1'deki müşteri + belge alanı danışma kilidi kritik yüklemeyi de kapsar. 24 eşzamanlı 100 KB
  yüklemede toplam bayt ≤ 1 MB + %10 kaldı, ek alan gerçekten kullanıldı, sığmayan her kayıt için tek eksik belge açıldı.
  Aynı kayda 20 eşzamanlı yüklemede tek eksik belge satırı oluştu (tekil açık satır dizini + `ON CONFLICT DO NOTHING`).
- Eksik belge kaydı dosyanın kendisini, adını veya içeriğini saklamaz; yalnız tür ve boyut.

## B. Ayrı lisans sayaçları (yalnız bilgi)

Sistem durumu › Lisans ve kullanım kartında ayrı tablo. **Hiçbir sayaç kayıt açmayı, girişi veya erişimi engellemez;
ücret hesaplanmaz.** Mevcut "Etkin kullanıcı" kotası (tüm etkin hesaplar) geriye uyumlu olarak aynen kalır.

| Sayaç | Tanım |
|---|---|
| Merkez kullanıcısı | Etkin merkez yöneticisi + finans çalışanı |
| Patron hesabı | Etkin patron hesapları |
| Etkin personel | Etkin personel kaydı + personel kaydına bağlı olmayan etkin şube hesabı. Şube yöneticisi, kasa sorumlusu veya Dijitai Pass kullanıcısı aynı personel kaydında olduğundan bir kez sayılır |
| Etkin şube | Etkin şubeler; kapalı şubeler geçmişleriyle korunur ve ayrıca not edilir |
| Şirket (işletme) | Etkin, firmaya bağlı işletmeler. Firmasız kasa/nakit birimleri sayılmaz. Hukuki kişi eşlemesi doğrulanmadığı için doğrulanmış hukuki kişi sayısı ayrıca bilgi olarak verilir |
| Belge alanı | Gerçek dosya alanı (aynı içerik bir kez) |

Test: personel kaydına bağlı şube yöneticisi hesabı eklenince "Etkin personel" değişmedi, genel kullanıcı kotası 1 arttı;
firmasız kasa birimi şirket sayısını değiştirmedi; kapatılan şube sayılmadı ve kaydı duruyor. Finans çalışanı ve patron
lisans ekranını göremez (403).

## C. Saatlik şifreli yedek

- Aynı `backup.sh`, `BACKUP_KIND=hourly` ile. Saatlik yedekler **ayrı klasörde** (`/var/backups/dijitai-finans/saatlik`,
  R2'de `…/prod/saatlik/`) ve **ayrı saklamayla** (48 saat). Günlük yedeklerin adı, yeri, 35 günlük R2 ve 7 günlük yerel
  saklaması değişmedi. Günlük temizlik artık yalnız kök klasöre bakar (`--max-depth 1`); saatlik temizlik yalnız saatlik klasöre.
- **Çakışma yok:** günlük ve saatlik iş aynı `flock` kilidini kullanır. Biri sürerken diğeri bekler (saatlik en çok 25 dk,
  günlük 60 dk); süre dolarsa çalışma başarısız sayılır ve bildirilir. Dosya adı kilit alındıktan sonra belirlenir.
- **Şifreleme ve doğrulama** günlükle aynı: `pg_dump | age` (şifresiz döküm diske yazılmaz), sha256, R2'ye kopya ve
  indirilerek bayt bayt karşılaştırma, artan beklemeyle yeniden deneme.
- **Başarısızlık bildirimi:** saatlik durum `backup-hourly.json` / `backup-hourly-history.jsonl`. Uygulama başarısız saatlik
  yedeği ve kurtarma noktası gecikmesini sistem uyarısı yapar; mevcut bildirim merkezi merkez yöneticisine iletir, sorun
  giderilince kapanır. İsteğe bağlı ayrı sağlık adresi `HEALTHCHECK_URL_HOURLY`.
- **Sistem durumu › Kurtarma noktası** kartı: son başarılı ve sunucu dışında doğrulanmış yedeğin zamanı (saatlik/günlük),
  gecikme ve sınır, son 24 saatte saatlik yedeklerden kaçının doğrulandığı, son saatlik yedeğin süresi ve boyutu.
  **1 saatlik RPO yalnız başarılı ve sunucu dışında doğrulanmış yedeklerle ölçülür;** yerelde kalan veya doğrulanamayan
  yedek sayılmaz. Yayın onayından sonra (2026-12-21) güncellendi: kurtarma noktası yedeğin **veri anına** (`dataAt`,
  pg_dump başlangıcı) göre hesaplanır; yükleme veya doğrulama bitişi kullanılmaz. 60 dakika sonra "Hedef aşıldı"
  (uyarı), 120 dakika sonra "Kritik" gösterilir (`RPO_TARGET_MINUTES`, `RPO_CRITICAL_MINUTES`). Saatlik yedek kapalıyken
  eski 26 saat sınırı geçerlidir. Zamanlayıcı rastgele gecikmesiz (her saat :15). Güvenli kapatma: DEPLOYMENT.md §7.1.
- **Kaynak sınırı:** `Nice=15`, `IOSchedulingClass=idle`, `CPUQuota=50%` (5 çekirdekte en çok yarım çekirdek).
- **WAL arşivleme yok, PostgreSQL ayarı değişmedi, veritabanı yeniden başlatılmaz.**
- **Etkinleştirme ayrı adım:** yayın betiği birimleri kopyalar ama saatlik zamanlayıcıyı açmaz. Açmak için
  `sudo deploy/scripts/install-app.sh saatlik-yedek` — önce bir saatlik yedeği elle çalıştırır, yalnız başarılıysa zamanlayıcıyı açar.

### Yerel sınama (21.12.2026, sahte R2 = yerel klasör)

| Senaryo | Sonuç |
|---|---|
| Günlük ve saatlik aynı anda başlatıldı | Saatlik, günlük bitene kadar bekledi; iki dosya ayrı klasörlerde, ikisi de "verified" |
| Saklama: saatlik klasörde 49 ve 47 saatlik, kökte 36 ve 3 günlük dosya | Saatlik iş yalnız 49 saatliği sildi; günlük iş yalnız 36 günlüğü sildi; 47 saatlik saatlik dosyaya dokunmadı |
| Kilit başka süreçte tutulurken saatlik (bekleme 2 sn) | Çıkış 1, durum `fail`, adım "kilit", hata metni açık |
| Uygulama: başarısız saatlik + doğrulanmamış saatlik + 3 saat önce doğrulanmış | Kurtarma noktası 3 saat önceki doğrulanmış yedek, "Gecikti"; 2 uyarı ve 2 bildirim; düzelince uyarı yok, bildirimler kapandı |

### Etki ölçümü

Yerel (4 çekirdek, finans_dev 37 MB, 15.125 yevmiye): saatlik yedek 0,54–0,60 sn gerçek süre, ~0,5 sn işlemci, şifreli
dosya 3,2 MB. Tahmin (canlı aynı büyüklükteyken): günde 24 × ~1 sn işlemci; yerel disk 48 dosya × birkaç MB; R2'de ek 48
dosya. **Canlı sunucuda ölçülmedi** (canlıya bağlanılmadı). Holy Cup ayrı PostgreSQL kümesinde (5433); saatlik döküm yalnız
Finans kümesini (5432) okur. Önerilen canlı ölçüm (etkinleştirildikten sonraki ilk 24 saat): Sistem durumu kaynak geçmişindeki
5 dakikalık işlemci/bellek/disk örnekleri, `backup-hourly-history.jsonl` süre ve boyutları, `pg_stat_activity` içinde döküm
süresince bekleyen sorgu sayısı ve Holy Cup servislerinin yanıt süresi (yalnız dışarıdan, sağlık adresi).

## D. Hız sınırı

Ayrıntı `docs/HIZ-SINIRI-INCELEMESI.md`. Kısaca: PIN/kart sayaçları zaten veritabanında, yeniden başlatmadan etkilenmez.
Parola girişi sayacı süreç belleğinde; yerel ölçümde yeniden başlatma sayacı sıfırladı (5 yeni deneme), aynı IP'deki başka
kullanıcı engellenmedi. Öneri (yeni altyapı yok): parola hatalarını zaten yazılan `login_event` kaydından hesap bazında saymak
ve Nginx giriş bölgesini şube internetine göre genişletmek. **Uygulanmadı, onay bekliyor.**

## E. Anahtar kılavuzu

§3 artık tüm dosyayı doğrular: önce indirilen dosyanın sha256'sı, sonra `age -d -i ikinci.txt -o NUL <dosya>` çıkış kodu.
age her 64 KB parçanın doğruluk etiketini ve son parçayı denetler; yerelde kesik dosyada `failed to decrypt and authenticate
payload chunk` ile 1 döndüğü, tam dosyada 0 döndüğü görüldü. Eski `Select-Object -First 1` yöntemi yalnız ilk satırı okuduğu
için kaldırıldı. Anahtar görülmedi, istenmedi, taşınmadı; ikinci kopya kullanıcıda hazırlanacak.

## Testler

| Paket | Sonuç |
|---|---|
| Tip denetimi (api, web, core) | Geçti |
| Lint | Geçti (1 kaçış hatası düzeltildi) |
| Core birim | 255/255 |
| API (gerçek PostgreSQL) | 334 geçti, 3 atlandı (performans testleri `PERF_0933=1` ister) — 72 dosya |
| Derleme (core, api, web) | Geçti |
| Uçtan uca (Playwright, masaüstü + mobil) | Bkz. aşağıdaki not |
| Hak denetimi (55 migration) | finans_dev ve finans_test: GEÇTİ |

Uçtan uca: ilk tam koşu 159/160; düşen `gun-sonu.spec.ts` (mobil) geliştirme veritabanında önceki koşulardan birikmiş
sentetik kasa birimlerinden kaynaklandı (seçilen kasada beklenen ≠ sayılan). Geliştirme veritabanı sıfırlanıp yeniden
tohumlandıktan sonra bu dosya 6/6 geçti. Temiz veriyle tek tam koşu: **160/160 geçti (5,7 dk)**.

## Kalan riskler ve kararlar

- Saatlik yedek canlıda ölçülmedi; etkinleştirme ve ilk 24 saatlik ölçüm ayrı onayla.
- Hız sınırı önerileri (parola sayacını veritabanına almak, Nginx giriş bölgesi) onay bekliyor.
- Kritik belge ek alanı yalnız `maxDocumentMb` tanımlı müşteride devreye girer; bugün canlıda tanımlı sınır yok.
- Eksik belge kaydı yalnız belge alanı nedeniyle (`reason = QUOTA`) açılır; diğer eksik belge listesi (hareket bazlı) aynen çalışır.
- Gerçek kullanıcı testi yapılmadı.

## Yayın durumu

**Değerlendirildi, yayınlanmadı.** Yayın için ayrı yazılı onay gerekir. Yayında: 54 → 55 migration (ekleyici), hak
denetimi beklenen listesi bu daldaki `acl-check.sql`. Geri dönüş `release.sh 37706969618ed4e726b9cbb88782eb808ef6ee30`
(yalnız kod; yeni tablo eski kodu etkilemez). Saatlik zamanlayıcı yayınla açılmaz.

## Ekran kontrolü

Sentetik geliştirme verisiyle (belge sınırı geçici 1 MB, sonra kaldırıldı): Sistem durumu (lisans sayaçları, belge alanı ek
alan uyarısı, kurtarma noktası kartı) ve Eksik belgeler (belge alanı nedeniyle eksik kritik belge tablosu) masaüstü 1440,
mobil 360 ve koyu temada açıldı; yatay sayfa taşması 0. Tablolar dar ekranda kendi kutusunda yatay kayar. Görüntüler
`/mnt/project-files/paket-10.2/ekranlar/`. Kontrast ve ekran okuyucu ayrıca ölçülmedi (mevcut ortak bileşenler kullanıldı).
