# Paket 09.30 — Ara paket revizyonu ve Dijitai Pass: teslim raporu

- Tarih: 2026-12-18
- Dal: `claude/ara-09-24-09-29` (09.24–09.29 üstüne). Commit numarası en altta.
- **Yayın durumu: YAYINDA DEĞİL.** Canlıya ve canlı veritabanına bağlanılmadı. Diğer uygulamalara (Holy Cup Master dahil) dokunulmadı. Paket 10'a başlanmadı.
- Ekran görüntüleri: `/mnt/project-files/paket-09.30/ekranlar/` (sentetik veri; 360, 390, 768, 1024, 1440 açık tema; 390 ve 1440 koyu tema).
- Belgeler: `HOLY-CUP-MASTER-SEVKIYAT-SOZLESMESI.md`, `SAYIM-FIRE-BAGLANTI.md`, `NFC-MIMARI.md` (bu klasörde).

## 0. Önceki rapordaki düzeltme

09.24–09.29 raporu "yuvarlanmış mesafe saklanır" diyordu. **Bu yanlıştı.** Mesai kontrol kaydı (`clock_event`) yalnız sonuç kodunu (şubede, şube dışında, düşük doğruluk, eski ölçüm…) saklar; mesafe sütunu yoktur. Değerlendirme: yuvarlanmış mesafeyi saklamak gerekli değil. Sonuç kodu itiraz ve inceleme için yeterli; mesafe yalnız o anki yanıtta personele gösterilir.

## 1. Yapılanlar

### 1. Personel mobil paneli
- Ana eylem **Mesaiye başla / Mesaiyi bitir**. Tüm yetkili personel görür.
- Kasa işlemleri ayrı bir izne bağlandı: **"Kasa işlemleri"** (`branch_cash`). Kullanıcılar ekranında ve personel kartından hesap açarken işaretlenir.
  - İzni olmayan kişi kasa vardiyası, kasa devri, nakit teslimi, gün sonu sayımı ve kasadan masraf ödemesini görmez. Sunucu da reddeder (403 `NO_CASH_PERMISSION`).
  - Mevcut şube personelinin tamamına migration ile bu izin verildi; bugünkü davranış değişmez. Yeni personelde varsayılan **kapalı**.
- Buton adı **"Kasa vardiyasını aç"**; rozet "Kasa vardiyası kapalı / Kasa sizde"; "Vardiyayı devret" → "Kasayı devret".
- Mobil panel açık şubede masraf, düzeltme ve kasa işlemleri "Diğer işlemler" altında kapalı başlar; ana ekranda yalnız mesai, bugünkü işler ve kısa bağlantılar kalır.

### 2. Biyometrik doğrulama
- Personel panelinden "Bu telefonda hızlı giriş ayarla" önerisi, geçiş anahtarı yöneticisi ve kart + geçiş anahtarı girişi kaldırıldı.
- Sunucu şube personelinin geçiş anahtarı kaydını ve girişini reddeder (`STAFF_NO_PASSKEY`).
- Merkez ve yönetici hesaplarının geçiş anahtarı akışı aynen korunur (test edildi). Şube yöneticisinin ek doğrulaması parolayla sürer.

### 3. Konum kontrollü mesai
- Mesai ekranı açılınca **bir kez** cihaz ve konum kontrol edilir. Sürekli izleme ve arka plan takibi yoktur.
- Uygunsa "Mesaiye başla" etkin; şube dışında, kayıtsız telefonda, onay bekleyen telefonda, konum izni kapalıyken ve ölçüm belirsizken pasif. Hata durumunda "Tekrar kontrol et".
- Mesai işleminde önce sunucudan tek kullanımlık sınama alınır, **sonra** taze konum okunur. Sınamadan önce alınmış ölçüm reddedilir (eski ölçüm kullanılamaz). Kararı yine sunucu verir.
- Ham koordinat saklanmaz (yukarıdaki düzeltmeye bakın).

### 4. Çift mesai kontrolü
- Yeni veritabanı kuralı (`wr_open_guard`): kaynak (yönetici, telefon, düzeltme) ve şube fark etmeksizin bir kişinin zaman aralıkları çakışamaz. Açık kayıt, bitişi girilene kadar başlangıçtan itibaren 20 saat dolu sayılır.
- Test edilen durumlar (hepsi geçti):
  - Yönetici açık mesai girmişken telefonla başlatma yeni kayıt açmaz; bitirince aynı kayıt kapanır.
  - Telefonla açık mesai varken yöneticinin çakışan elle kaydı reddedilir.
  - Aynı kişinin iki farklı şubede açık mesaisi olamaz.
  - Düzeltme talebi onayı mevcut kayıtla çakışırsa reddedilir.
  - Gece yarısını geçen vardiya: ertesi sabahla çakışan kayıt reddedilir, bitişten sonrası kabul edilir.
  - Başka telefonla devam edilirse açık mesai korunur ve aynı kayıt kapanır.
- Puantajda aynı süre iki kez hesaplanmaz (test, `workedMinutes`).

### 5. Dijitai Pass kart tasarımı
- İki kart türü: **QR kart** (09.23, aynen korunur, envanter DP-…) ve **NFC kart** (yeni, envanter DN-…).
- NFC kart:
  - Ön yüz: işletmenin logosu ve renkleri.
  - Arka yüz: Dijitai Pass kurumsal tasarımı ve NFC simgesi.
  - Kartta seri no, ad, görev, şube, fotoğraf ve QR **yok** (uçtan uca testte doğrulandı).
  - Benzersiz kart kimliği ve envanter numarası yalnız sistemde.
- İşletme bazında:
  - Logo yükleme: PNG, JPEG veya WEBP, en çok 256 KB. SVG reddedilir; içerik baytlardan doğrulanır.
  - Kart rengi ve yazı rengi. Okunabilirlik oranı 4,5'in altındaysa kaydedilmez (WCAG).
  - Ön ve arka yüz önizlemesi.
- İlk işletme Kutsal Holding'in logosu henüz yüklenmedi. Ekran görüntülerinde "ÖRNEK HOLDİNG" yer tutucusu kullanıldı.

### 6. NFC altyapısı (yalnız simülasyon)
- Desteklenen işlemler:
  - Kart tanımlama.
  - Okuyucu cihaz tanımlama: şube cihazına "NFC okuyucu yap".
  - Kişiye atama, geri alma ve başka kişiye devir.
  - Kayıp kart iptali.
  - Okuma geçmişi: sonuç, cihaz, şube ve kişi.
  - Şube ve cihaz yetkisi.
- Sabit UID kanıt sayılmaz. Her okutmada imzalı ve sayaçlı içerik doğrulanır, tekrar oynatma reddedilir, ardından PIN istenir.
- Testlerde reddedilenler:
  - Yalnız UID.
  - Sahte imza.
  - Aynı okutmanın tekrarı.
  - Yetkisiz cihaz.
  - Kayıp kart.
  - Yanlış PIN.
- Hedef güvenli kart NTAG 424 DNA (SUN). Doğrulayıcısı **yazılmadı**; bu yol kapalıdır (`NOT_READY`). Üretimde simülatör açılamaz.
- **NFC canlı kullanıma hazır değildir.** Gerçek kart ve okuyucu ile doğrulanmadı.

### 7–9. Sevkiyat QR ve teslim doğrulaması
- Her sevkiyata numara (SV-000001…) ve benzersiz teslimat QR'ı verilir. QR müşteriye özel imzalıdır; sahte veya başka müşterinin QR'ı açılmaz.
- QR basılı belgeden veya ekrandan okutulabilir. Açılınca şunlar görünür (fiyat yok):
  - Sevkiyat no.
  - Gönderen (depo veya tedarikçi).
  - Alıcı şube.
  - Ürünler ve beklenen miktarlar.
  - Durum.
- Teslim alan kişiyi doğrulamanın üç yolu var:
  1. **Şube terminali** (`/sube/terminal`, eşleştirilmiş ortak cihaz): NFC kart + PIN veya QR personel kartı + PIN. Ad, görev, şube ve teslim alma yetkisi **PIN'den sonra** görünür. Doğrulama 5 dakika geçerlidir ve tek kullanımlıktır.
  2. **Kayıtlı kişisel telefon** (`/sube/teslimat`): işlem telefonun anahtarıyla imzalanır.
  3. Merkez kullanıcısı (istisna, yöntemi ayrıca kaydedilir).
- Kart veya QR okutmak tek başına teslimat ya da stok hareketi oluşturmaz (testte doğrulandı).
- Teslim seçenekleri:
  - **Eksiksiz teslim al:** tek dokunuş.
  - "Fark var" seçilince açılanlar: eksik, fazla veya hasarlı ürün; kısmi teslim (kalanı sonra gelir); teslimatı reddet (açıklama zorunlu); fotoğraf ve açıklama.
- Stok yalnız Finans'ın kendi (tedarikçi) teslimatında ve **bir kez** işlenir. Hasarlı ve fazla miktar stoğa girmez. Fark inceleme kuyruğuna düşer.
- Teslimat geçmişinde şunlar izlenir:
  - Hazırlayan, depodan çıkaran ve taşıyan (isteğe bağlı aşamalar).
  - Teslim alan, tarih ve saat.
  - Doğrulama yöntemi.
  - Teslim edilen, eksik ve hasarlı miktar.
  - Farkın inceleme sonucu.

### 10–12. Holy Cup Master, sayım ve fire, zimmet
- Sevkiyat ve teslimat veri sözleşmesi yazıldı. Her sevkiyatın tek stok sahibi vardır (FINANS veya EXTERNAL). Dış kimlik bir kez kaydedilir; aynı kimlik farklı içerikle gelirse reddedilir. Böylece iki sistemde çift stok veya finans hareketi oluşmaz. Holy Cup Master'a dokunulmadı.
- Sayım ve fire için ikinci bir motor yazılmadı. Bağlantı noktaları ve eksik veri kaynakları belgelendi.
- Zimmet yalnız isim listesi olarak kaldı; yeni modül eklenmedi.

## 2. Testler

| Paket | Komut | Sonuç |
|---|---|---|
| Core | `pnpm --filter @dijitai-finans/core test` | 233/233 geçti |
| API (gerçek izole PostgreSQL) | `apps/api: pnpm exec vitest run` | 278/278 geçti (62 dosya; yeni `paket0930.test.ts` 14 test) |
| Uçtan uca (Playwright, masaüstü + mobil) | `apps/web: pnpm exec playwright test` | 152/152 geçti (yeni `paket0930.spec.ts` dahil) |
| Lint, tip, derleme | api `pnpm lint`, web `tsc --noEmit` + `pnpm lint` + `next build` | Temiz |
| Yetki ve müşteri ayrımı | API testleri | Geçti: başka müşterinin QR'ı ve terminali, patron sevkiyat uçları, kasa yetkisi sunucuda, şube yöneticisi yetki yükseltemez |
| Finansal tutarlılık ve stokta mükerrer hareket | API testleri | Geçti: teslimde finans kaydı yok, stok bir kez, eşzamanlı iki "eksiksiz teslim" tek kabul |
| Migration uyumluluğu | Eski kodla (41a8b65) doldurulmuş ayrı veritabanında 48 → 50 | Sorunsuz. 100 tablonun satır sayıları aynı, 15 yeni tablo boş, mevcut şube personeline kasa izni verildi |
| Geri dönüş hazırlığı (eski kod yeni şemada) | 41a8b65 API testleri 50 migrationlı veritabanında | 249/249 geçti (59 dosya) |

### Gerçek donanım, simülasyon ve gerçek kullanıcı ayrımı
- **Gerçek donanım testi: YAPILMADI.** NFC kart, NFC okuyucu, kart yazıcısı, kamera ve gerçek telefon konumu kullanılmadı.
- **Simülasyon:** NFC okutmaları yazılım simülatörüyle; kamera sanal görüntü ve sahte QR okuyucuyla; konum Playwright ile sahtelendi.
- **Gerçek kullanıcı testi: YAPILMADI.**

## 3. UX kabul listesi (değişen kapsam)

| Kriter | Durum |
|---|---|
| Ana görev ve sonraki adım anlaşılır, ana eylem görünür | Geçti (mesai tek ana eylem; terminalde adım adım; eksiksiz teslim tek düğme) |
| Gereksiz tekrar, tıklama ve alan azaltıldı | Geçti (ikincil işlemler katlandı; fark ayrıntısı yalnız gerektiğinde açılıyor) |
| Öneri ve ön doldurma doğru, eksik veri uydurulmuyor | Geçti (gelen miktar beklenenle ön dolu ve düzenlenebilir) |
| Normal, boş, yükleme, hata ve izin durumları | Geçti (kayıtsız telefon, konum izni kapalı, teslim yetkisi yok, süre doldu) |
| Geçersiz giriş, mükerrer işlem, çakışma, kritik onay | Geçti (işlem anahtarı, ret için açıklama zorunlu, çift mesai engeli) |
| Veri, güvenlik, mahremiyet ve yetki korunuyor | Geçti (otomatik testler) |
| Klavye, odak, etiket, kontrast, ekran boyutları | Kısmi: 5 genişlik ve koyu tema görüntüyle kontrol edildi, yatay taşma yok; ekran okuyucuyla elle test edilmedi |
| Testler çalıştırıldı, kalan riskler bildirildi | Geçti |

## 4. Kalan eksikler ve kararlar

1. **Kutsal Holding logosu ve renkleri** yüklenmeli (Hızlı giriş › Dijitai Pass › Kart tasarımı).
2. **NFC donanımı:** NTAG 424 DNA kart ve okuyucu modeli seçilmeli. Doğrulayıcı yazılıp sahada denenmeden NFC açılmamalı.
3. **Kasa izni:** yeni personelde varsayılan kapalı. Mevcut personelin hepsine verildi; gerekenlerden kaldırılmalı.
4. **Doğrulama ve sınama deposu tek sunucu belleğinde.** Tek API süreciyle sorun yok; birden çok süreç olursa ortak depoya taşınmalı.
5. **Geri dönüş notu:** eski sürüme dönülürse eski Kullanıcılar ekranı bir kullanıcıyı kaydederken kasa iznini düşürür. Dönüş sonrası kullanıcı kaydedilmemeli veya izin yeniden verilmeli.
6. **Holy Cup Master teslim sonucunun geri bildirim yöntemi** (itme mi çekme mi) ve hizmet hesabı kararı bekliyor.
7. Gerçek kullanıcı testi ve gerçek cihaz testi yapılmadı.

## 5. Yayın durumu
**Değerlendirildi; yayın yapılmadı.** Yayın ayrı yazılı onay ister. Yayın öncesi:
- `preflight.sh` ile şifreli yedek ve prova.
- 2 ekleyici migration: canlı 48 → 50.
- `NFC_SIMULATOR` canlıda kapalı kalır.
- Hızlı giriş, mobil panel ve görevler şube bazında kapalı kalır.

Geri dönüş: `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0`. Şema ekleyicidir.
