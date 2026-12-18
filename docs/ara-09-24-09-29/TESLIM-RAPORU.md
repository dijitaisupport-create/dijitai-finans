# Ara paket 09.24–09.29 — Teslim raporu

- Tarih: 2026-12-18
- Dal: `claude/ara-09-24-09-29`. Başlangıç noktası 255ce85; bu, canlıdaki 41a8b65 ile yayın kaydının birleşimidir. Kod ve rapor commit a009724 ile gönderildi.
- **Yayın durumu: YAYINDA DEĞİL.** Canlıya bağlanılmadı ve canlı veritabanına kayıt yazılmadı. Paket 10'a başlanmadı.
- İstek dosyası: `docs/ara-09-24-09-29/ISTEK.md`.
- Ekran görüntüleri: `/mnt/project-files/ara-09-24-09-29/ekranlar/` (57 dosya, sentetik veriyle).

## 1. Yapılanlar

### 09.24 Mobil personel paneli ve kayıtlı telefon
- Şube paneline personel için yeni bir ana bölüm eklendi. Bu bölümde şunlar yer alır:
  - Selamlama, görev tanımı ve şube.
  - "Bugün" satırı: vardiya saati ve geçici şube bilgisi.
  - Mesai düğmesi.
  - "Bugünkü işlerim x/y".
  - Takvimim, Sorumluluklarım, Beklenen teslimatlar, Mesai kayıtlarım ve Gönderilerim bağlantıları.
- Mevcut kasa vardiyası, masraf ve gün sonu bölümleri aynı yerde kaldı.
- Telefon kaydı iki yolla yapılır:
  - Personel talep oluşturur, merkez onaylar.
  - Merkez 24 saat geçerli, tek kullanımlık bir kod verir.
- Telefon, tarayıcıda üretilen bir anahtarla (WebCrypto) tanınır. Sunucu yalnız açık anahtarı saklar.
- Kişi başına bir etkin telefon olur. Yeni telefon onaylanınca eski telefon ve oturumları kapanır.
- Kişi kendi telefonunu onaylayamaz.
- Yeni sayfalar: `/sube/takvim`, `/sube/sorumluluklar`, `/sube/mesai` (kayıtlar ve "Yardım iste") ve `/sube/teslimat`.

### 09.25 Konum kontrollü mesai
- Konum karar akışı:
  - Konum yalnız düğmeye dokunulduğunda bir kez okunur.
  - Sunucu mesafeyi hesaplar ve geçer/kalır kararını verir.
  - Geçme şartı: mesafe ≤ yarıçap. Konum hata payı yarıçapa eklenmez.
  - Ölçüm doğruluğu ve yaşı sınırı aşarsa ölçüm reddedilir.
- Varsayılan değerler: yarıçap 75 m, doğruluk en fazla 30 m, ölçüm en fazla 60 sn eski.
- **Ham koordinat hiçbir yere yazılmaz.** Veritabanında, günlükte ve denetim kaydında tutulmaz. Saklanan tek bilgi sonuç kodu ve yuvarlanmış mesafedir.
- Mesai başlatma ve bitirme işlemleri:
  - Tek tetiklenir (idempotent): istek anahtarı kullanılır ve veritabanında açık mobil kayıt tektir.
  - Aynı anda gelen iki istek, sayfa yenileme ve ağ tekrarı tek açık kayıt bırakır.
- Durum metinleri istekteki tabloyla birebir aynıdır: şubedesiniz, şube dışında, konum belirsiz, bağlantı yok, izin kapalı.
- Konum izni reddedildiğinde, bağlantı koptuğunda veya telefon değiştiğinde ekranda yardım yolu gösterilir.
- Düzeltme talebi:
  - Talep bir mesaiyi doğrudan başlatmaz veya kapatmaz; şube yöneticisinin ya da merkezin kararını bekler.
  - Kişi kendi talebine karar veremez.
  - Yönetici, personel adına da talep açabilir.
- Planlanmamış, geç kalınmış veya erken bitirilmiş mesailer "inceleme" işaretiyle merkezin listesine düşer.
- Puantaj, Paket 09'daki gerçekleşen kayıtları aynen kullanır. Gece yarısını aşan, bölünmüş ve geçici şube vardiyaları test edildi.

### 09.26 Dijitai Pass ve kart devri
- Fiziksel kart envanteri eklendi:
  - Seri numarası işletme sırasıyla verilir (DP-000001…).
  - Kartın ön yüzünde işletme adı ve rengi, arka yüzünde "Dijitai Pass", seri numarası ve QR yer alır.
  - Kartta ad, fotoğraf veya PIN yoktur.
- Atama zaman aralıklıdır:
  - Kişiye atama yapılır ve baskı sayfası açılır.
  - "Teslim al", "Kayıp" ve "Kullanımdan kaldır" seçenekleri vardır.
  - Kart geçmişi tutulur.
- Kart A kişisinden B kişisine devredildiğinde eski QR ve açık oturumlar geçersiz olur. Yeni kişiye yeni bir gizli anahtar ve bağımsız bir PIN verilir. Geçmiş kayıtlar değişmez.
- Hızlı girişteki (09.23) sayaçlar ayrı kalır. Kart okutma, PIN girişi ve vazgeçme işlemleri mesai kaydı oluşturmaz.

### 09.27 Sorumluluk şablonları ve zimmet
- Görev tanımına sorumluluk şablonları bağlanır. Şablonlar yalnız merkezde, "Mobil personel › Sorumluluk şablonları" altında tanımlanır.
- Kişiye özel ekleme ve çıkarma yapılabilir. Şube yöneticisi bunu ekip ekranından, merkez ise personel kartından yapar.
- Zimmet yalnız bir ad listesidir. Yeni bir varlık modülü veya menü eklenmedi.
- Sorumluluk ve şablonlar finans, kullanıcı veya stok yetkisi vermez. Bu durum testle doğrulandı.

### 09.28 Günlük görevler
- Şube yöneticisi tek seferlik veya haftanın belirli günlerinde tekrarlanan görev açar. Görevler kişiye ya da sorumlusu atanmamış olarak açılabilir.
- Personel ekranında "Bugünkü işlerim x/y" görünür. Her görev için Tamamla ve Sorun bildir düğmeleri vardır.
- Yönetici ekranında iki liste vardır:
  - Dikkat isteyen görevler: sorun bildirilmiş, sorumlusu yok, izinli kişiye atanmış.
  - Bugünün görevleri.
- Tekrarlanan görev aynı gün iki kez üretilmez.

### 09.29 Mal kabulü ve sayım görev bağlantısı
- Merkez "beklenen teslimat" kaydını oluşturur: irsaliye ve kalemler. Kayıt şubede hem göreve hem de "Beklenen teslimatlar" sayfasına düşer.
- Şube gelen miktarı girer. Mevcut mal kabulü kodu ortak kullanılır; ikinci bir sistem kurulmadı.
- Örnek senaryo: 30 süt ve 10 kahve beklendi, 30 süt ve 9 kahve geldi.
  - Fark (kahve −1) incelemeye gider.
  - Stok yalnız kabul edilen miktar kadar ve bir kez artar.
  - Finans kaydı oluşmaz.
- Mal kabulü iptal edilirse teslimat yeniden açılır.
- **Sınır:** Projede sayım ve fire için kaynak modül yok. Bu tür sorumluluklar şimdilik yalnız görev metni olarak kalır.

### Denetimde bulunup düzeltilenler
- DEVICE_PROOF hatası 401 dönüyordu ve kullanıcıyı giriş sayfasına atıyordu. Artık 409 dönüyor.
- Mesai başladıktan sonra başarı mesajı kayboluyordu. Düzeltildi.
- Tamamlanan görevler "dikkat" listesine düşüyordu; tek seferlik görevler de "tekrarlı" görünüyordu. İkisi de düzeltildi.
- Bir dakikadan kısa mobil kayıt `/sube/ekip` ekranını çökertiyordu. Çekirdeğe `workedMinutes` eklenerek düzeltildi.
- Personel ana ekranında "Bugün: –" görünüyordu; vardiya saati artık gösteriliyor.
- Merkezdeki telefon listesi 70'ten fazla personeli tek seferde listeliyordu. Artık varsayılan olarak yalnız talebi veya telefonu olanlar gösteriliyor; "Tüm personel" seçeneği ve arama korundu.

## 2. Menü yolları
| Kim | Yol |
|---|---|
| Personel | Şube paneli › ana ekran (mesai, işler, bağlantılar), `/sube/takvim`, `/sube/sorumluluklar`, `/sube/mesai`, `/sube/teslimat` |
| Şube yöneticisi | Şube paneli › Ekip › Görevler / Mesai talepleri; Ekip › kişi › "Sorumluluk ve zimmet" |
| Merkez yöneticisi | Personel › Mobil personel (Telefonlar, Mesai talepleri, Şube ayarları, Sorumluluk şablonları) |
| Merkez yöneticisi | Personel › Hızlı giriş › Dijitai Pass (envanter, atama, baskı, iade, renk) |
| Merkez | Mal kabulü › Beklenen teslimatlar |
| Merkez | Personel kartı › Sorumluluklar |

## 3. Veritabanı ve ayarlar
- 1 yeni migration: `20261227010000_ara_0924_0929`. Migration ekleyicidir; canlı migration sayısı 48'den 49'a çıkar.
- Yeni tablolar:
  - `personal_device`, `clock_event`, `work_correction`
  - `pass_card`
  - `responsibility_template`, `employee_responsibility`, `custody_item`
  - `expected_delivery`, `expected_delivery_line`
  - `staff_task_rule`, `staff_task`
  - Tümü müşteri kimliği zorunlu, RLS etkin ve bileşik yabancı anahtarlıdır.
- Değişen tablolar:
  - `branch_setting`: özellik ayarları ve şube koordinatı.
  - `work_record`: `source`, `startKey`/`endKey`, `reviewFlag`.
  - `staff_login_card`: `passCardId` ve `RETURNED` nedeni.
  - `business`: `passColor`.
  - Bildirim türlerine `STAFF` eklendi.
- `wr_one_open` tekil kısıtı yalnız `source='MOBILE'` olan kayıtları kapsar. Böylece canlıdaki eski, yönetici kaynaklı açık kayıtlar migration'ı bozamaz.
- Şube bazında özellik ayarları ve varsayılanları:

| Ayar | Varsayılan |
|---|---|
| `staffMobileEnabled` | **kapalı** |
| `geoClockEnabled` | **kapalı** (şube koordinatı ve mobil panel açıkken açılabilir) |
| `tasksEnabled` | **kapalı** |
| Yarıçap / doğruluk / yaş | 75 m / 30 m / 60 sn |
| Bitişte konum | açık |

- Yeni ortam değişkeni ve yeni bağımlılık yok. Ücretli veya harici hizmet kullanılmadı.

## 4. Kabul testleri (01–16)
| No | Sonuç | Kanıt |
|---|---|---|
| 01 | Geçti | API `ara-0924-mobil` 01+06, e2e `ara-mobil-personel` |
| 02 | Geçti | API 02 (kayıtsız, bekleyen, iptal edilmiş telefon ve yanlış anahtar) |
| 03 | Geçti | API 03, e2e (şube dışında düğme pasif, takvim açık) |
| 04 | Geçti | API 04, çekirdek `staff-mobile` (iç, tam sınır, dış; eski, gelecek tarihli ve belirsiz ölçüm) |
| 05 | Geçti (simülasyon) | API 05, ekran 09-yardim-iste. Gerçek telefonda izin reddi denenmedi |
| 06 | Geçti | API 01+06 (eşzamanlı istek, yenileme, tekrar) |
| 07 | Geçti | API 07 |
| 08 | Geçti | API 08 |
| 09 | Geçti | API 09 (başka müşteri, yetkisiz rol, Patron Özeti yalnız toplam) |
| 10 | Geçti | API `ara-0926-pass` 10 |
| 11 | Geçti | API `ara-0926-pass` 11 |
| 12 | Geçti | API 12 |
| 13 | Geçti | API 13 |
| 14 | Geçti | API 14, e2e (30+9, "Kahve 1 kg: 1 eksik") |
| 15 | Geçti | API 15. Ayrıca eski e2e paketi ve eski kodun API testleri yeni şemada geçti |
| 16 | Geçti | API 16. Servis çalışanı hiçbir yanıtı önbelleğe almaz (`public/sw.js` fetch dinlemez). Yeni biyometrik istem yok |

## 5. Test sonuçları (bu paketin kendi sayıları; önceki raporlarla toplanmadı)
| Kontrol | Sonuç |
|---|---|
| Çekirdek (vitest) | 226/226 |
| API (izole PostgreSQL, vitest) | 61 dosya, 264/264. Bunların 15'i yeni |
| Uçtan uca (Playwright, masaüstü 1440 + mobil) | 150/150 tam koşu. Son düzeltmelerden sonra yeni spec ve vardiya spec'i 6/6 |
| Lint (API tsc + web eslint), tip kontrolü, derleme | Temiz |
| Eski kod uyumu | 41a8b65 API testleri yeni şemada 249/249 |
| Migration provası | Eski kodla doldurulmuş ayrı bir veritabanında 48→49 sorunsuz uygulandı. Yeni özellikler kapalı kaldı, yeni tablolar boştu, personel koordinat sütunu yok (yalnız şube koordinatı var) |
| Genişlikler | 360/390/768/1024/1440. Taşma kontrolü e2e'de ve ekran betiğinde yapıldı |

## 6. Ekran görüntüleri
Her biri 360, 390, 768, 1024 ve 1440 genişliklerde alındı:
- 01 personel ana ekranı
- 02 şube dışında pasif düğme
- 03 aktif mesai
- 04 haftalık plan
- 05 sorumluluk ve zimmet
- 06 kart devri
- 07 yönetici istisnaları
- 07b mesai talepleri
- 08 beklenen teslimat
- 09 yardım iste
- 10 merkez telefonlar

11 merkez şube ayarı yalnız 390 ve 1440 genişliklerde alındı.

## 7. Saha senaryosu (tek pilot şube: 1 yönetici, 2–3 personel)
**Simülasyon (yapıldı, Chromium ile sanal konum kullanıldı):**
- Telefon talebi ve merkez onayı.
- Şube dışında düğmenin pasif kalması.
- Şubede mesaiye başlama.
- Görevi tamamlama ve sorun bildirme.
- Mesaiyi bitirme.
- Düzeltme talebi.
- Kart atama, baskı ve teslim alma.
- Beklenen teslimatta eksik kabul.

**Gerçek cihaz (YAPILMADI, pilotta ayrı ayrı denenmeli):**
1. iPhone Safari ve Android Chrome'da ana ekrana eklenmiş PWA ile telefon kaydı.
2. Konum izni reddi ve izni sonradan açma.
3. İç mekânda konum doğruluğu: şube içinde 30 m sınırına takılma oranı ölçülmeli; gerekirse sınır merkezden ayarlanır.
4. Şube dışından başlatma denemesi.
5. Telefon değişimi ve kayıp telefonun iptali.
6. Gerçek kart baskısı ve kart okunabilirliği; şube cihazının kamerasıyla QR okutma.

Gerçek kullanıcı testi yapılmadı. Başarı oranı ölçülmedi.

## 8. Bilinen sınırlar ve notlar
- Sayım ve fire için kaynak modül yok; bu sorumluluklar yalnız görev olarak izlenir.
- Dijitai Pass'te logo yükleme yok. Kartta işletme adı ve rengi kullanılır.
- Personel ana ekranında 09.23'ten kalan "Bu telefonda hızlı giriş ayarla" (geçiş anahtarı) bilgi kutusu görünmeye devam ediyor. Bu yeni bir istem değil; bkz. karar 2.
- Kasa vardiyası ("Vardiyayı aç") ile mesai ("Mesaiye başla") istek gereği ayrı olaylardır ve ikisi de ana ekranda görünür.
- Erişilebilirlik notu: başlığında boşluk olan bazı ortak kart bölgelerinin erişilebilir adı oluşmuyor. Ortak düzeltme eski testleri etkilediği için yeni ekranlarda açık kimlik verildi. Genel düzeltme ayrı bir işte yapılmalı.

## 9. Yayın öncesi gereksinimler (yayın ayrı yazılı onayla)
1. Ön kontrol (preflight): şifreli yedek, R2 doğrulaması ve geçici veritabanında migration provası.
2. Yayından sonra tüm şubelerde üç özelliğin kapalı olduğu doğrulanmalı.
3. Pilot şube için yapılacaklar:
   - Şube koordinatı girilir (haritadan "enlem, boylam" olarak).
   - Yarıçap ve doğruluk sınırı kararlaştırılır.
   - Personel ve yönetici telefonları onaylanır.
   - Görev şablonları tanımlanır.
4. KVKK: personele aydınlatma metni verilmeli. Metin şunları kapsamalı:
   - Konumun yalnız dokunuş anında, şube içinde olup olmadığını doğrulamak için kullanıldığı.
   - Ham koordinatın saklanmadığı.
   - Hangi bilgilerin ne kadar süre tutulduğu (sonuç kodu ve mesafe).
   - Telefonu olmayan personel için seçenek: yönetici kaydı veya düzeltme talebi.
5. Geri dönüş: `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0`. Şema ekleyici olduğu için 41a8b65 yeni tabloları kullanmaz. Mobil kaynaklı açık mesai varsa geri dönüşten önce kapatılmalı.

## 10. Bekleyen kararlar
1. Pilot şube ve koordinatı: hangi şube, hangi tarihte?
2. 09.23'ten kalan geçiş anahtarı (parmak izi/yüz) bilgi kutusu, mobil panel açık olan şubelerde gizlensin mi?
3. Sayım ve fire için ayrı modül istenip istenmediği. Paket 10 kapsamına bağlıdır.

## 11. Paket 10 bağımlılık notu
Paket 10 kapsamı projede yok. Başlamadan önce şunlar kesinleşmeli:
- Bu ara paketin yayınlanıp yayınlanmayacağı. Migration sayısı 49 olur.
- Pilot saha sonuçları.
- Sayım ve fire kararı.

Yeni iş, `staff_task`, `expected_delivery` ve `work_record.source` yapılarını yeniden kullanmalıdır.

## 12. UX kabul listesi (değişen kapsam)
| Kriter | Durum |
|---|---|
| Ana görev ve sonraki adım anlaşılır | Geçti |
| Gereksiz tekrar ve alan azaltıldı | Geçti |
| Öneri ve ön doldurma uydurmuyor | Geçti (beklenen miktar ön dolu ve düzenlenebilir) |
| Normal, boş, yükleme, hata ve izin durumları | Geçti |
| Mükerrer işlem, çakışma ve onay kuralları | Geçti |
| Veri, güvenlik ve yetki sınırları | Geçti |
| Klavye, odak, etiket, kontrast ve ekran boyutları | Kısmen: genişlikler ve etiketler kontrol edildi; kontrast ölçümü ve koyu tema görsel kontrolü yapılmadı |
| Testler ve kalan riskler bildirildi | Geçti |

Gerçek kullanıcı testi yapılmadı.

Yayın durumu: **değerlendirilmedi / yayın yok.** Gerçek cihaz ve saha denemesi yayından önce önerilir.
