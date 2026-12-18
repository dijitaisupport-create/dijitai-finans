# Dijitai | Finans Kontrol Merkezi
## Claude Code ara geliştirme talimatı • 09.24–09.29

18 Aralık 2026 • Mobil personel, mesai, Dijitai Pass ve şube sorumlulukları

**Bu dosyayı mevcut CLAUDE.md yanında ek görev olarak uygula. Ana dosyayı değiştirme.** Sadece plan sunup durma. Mevcut kodu incele, eksik işlevleri geliştir, test et ve teslim raporu hazırla. Yerel, geri alınabilir geliştirme ve izole testlerde her adım için onay isteme. Bu talimat canlı yayın onayı içermez.

## 1. Ürün kararı

Çalışan kendi telefonunda paneli açar. Kayıtlı cihaz ve şube konumu doğrulandığında **Mesaiye başla** etkinleşir. Tek dokunuşla kayıt oluşur. Çalışan takvimini, izin günlerini, görevlerini ve kendisine teslim edilen eşyaların isimlerini görür. Müdür yalnızca kendi şubesindeki işleri yönetir. Merkez istisnaları ve açık işleri görür.

Bu kararlar önceki belgelerdeki çelişen önerileri bu paket için günceller.

- Bu mobil akışta parmak izi, Face ID, geçiş anahtarı, selfie, dinamik QR, NFC okutma, günlük PIN tekrarı veya kasada kuyruk yok. Mevcut merkez, finans ve yönetici güvenlik kontrollerini zayıflatma. Oturum geçersizse mevcut biyometrisiz güvenli girişe dön.
- Kasa bilgisayarındaki 09.23 QR + 6 haneli PIN girişi ayrı bir erişim yöntemi olarak korunur. Kart okutma, sisteme giriş, kasa vardiyası ve personel mesaisi dört ayrı olaydır.
- Şube dışında takvim ve kişisel panel açılır. Konum yalnız mesai işlemini etkiler. Vardiya saati veya plan eksikliği kendiliğinden yeni bir engel oluşturmaz.
- Zimmet yalnızca sorumluluklar içinde isim listesidir. Yeni demirbaş modülü, ayrı menü veya teslim süreci açma.
- İlk grup yaklaşık 5 şirket, 10 şube, 70 personel ve 3 merkez kullanıcısından oluşuyor. Sayıları, markaları ve rolleri koda sabitleme. Tüm personel için bireysel erişim desteklensin. Her personel kaydına otomatik hesap açma.
- Personel işlevleri Finans içinde bağımsız modül sınırlarında kalsın. Ayrı uygulama, ayrı kimlik sunucusu veya başka ürünlerde değişiklik yapma.

## 2. Ön inceleme ve güvenli çalışma

1. Git durumu, geçerli dal, sürüm geçmişi, CLAUDE.md, HANDOVER, 09.23 teslimi ve mevcut migration dosyalarını incele. Kullanıcının değişikliklerini koru. Son bildirilen Paket 09 sürümü ffba06f. Son 09.23 raporunda 249 sunucu ve 146 uçtan uca test geçtiği, yayının yapılmadığı belirtilmişti. Bunları güncel durum veya kendi test sonucun sayma.
2. 09.23 kodunu içeren en güncel uygun tabandan ayrı çalışma dalı aç. Öneri claude/ara-09-24-09-29. 09.23 eksikse dalları incele, bağımsız işleri sürdür, erişilemeyen bağımlılıkları açıkça bildir. Eski sürüme zorla dönme.
3. Personel kartı, cihaz, kullanıcı bağlantısı, görev tanımı, geçici görevlendirme, yayımlanmış vardiya, puantaj, Kim Nerede, onay, mal kabulü, stok, bildirim ve kayıt geçmişinin mevcut tablo ve servislerini eşleştir. Aynı iş için ikinci kayıt kaynağı kurma.
4. Geliştirme sırasını aşağıdaki gibi koru. Her bölümü ayrı incelenebilir değişikliklerle tamamla. Yeni özellikler şube bazında açılabilsin ve varsayılan kapalı gelsin. İzole pilotta açık ve kapalı durumları dene.
5. Uygulamayı, veritabanını ve dağıtımı Finans projesiyle sınırla. Canlıya bağlanma, yayınlama, gerçek kullanıcı, kart veya finans kaydı üretme. Muhasebe, Holy Cup, SECRETS_KEY, sunucu, OCR, gerçek AI, ödeme ve harici bildirim ayarlarına dokunma. Donanım alma, ücretli hizmet başlatma. Paket 10 kapsamına girme.

## 09.24 • Mobil personel paneli ve kayıtlı telefon

### İlk kullanım

- Merkez mevcut personelle doğrulanmış kişisel hesabı eşleştirir. Mevcut güvenli davet veya oturum akışını kullan. Onaylanmış kullanıcı kendi telefonunda “Bu telefonu kaydet” seçeneğini görür. İlk eşleştirmeyi yetkili merkez onayı veya merkezin çıkardığı süreli tek kullanımlık davetle doğrula. Yalnız oturum açılması cihaz kaydı oluşturmasın.
- Pilot varsayımı kişi başına tek aktif kişisel telefon kaydıdır. Ortak terminal kaydını ayrı tut. Telefon değişiminde “Yeni cihaz talebi” aç. Merkez onayında eski cihazın mesai yetkisini ve ilgili oturumlarını iptal et. Kayıp cihazı beklemeden iptal edebil. Çalışan kendi talebini onaylayamaz.
- Kayıtlı cihazı sunucuda kullanıcı ve kiracıyla ilişkilendir. Desteklenen ortamda tarayıcıda üretilen dışa aktarılamayan anahtar ve sunucunun tek kullanımlık doğrulama isteğini kullan. Mevcut eşdeğer altyapıyı tercih et. Sadece tarayıcı adı, IP, yerel kayıt veya istemcinin “kayıtlıyım” beyanıyla yetki verme. Cihaz kaydı oturumun yerini tutmaz. PWA tarayıcı profili donanımsal kimlik garantisi vermez. Tarayıcı verisi silinirse kontrollü yeniden kayıt sun.
- Yönetimde personel, kayıt tarihi, son kullanım, durum, iptal ve değişim geçmişi yeterli. IMEI, reklam kimliği veya tarayıcı parmak izi toplama.

### Günlük ekran

- Dijitai Tasarım Dili ve mevcut mobil bileşenleri kullan. İlk ekranda ad, görev, şube, bugünkü vardiya, mevcut mesai durumu ve tek ana eylem olsun. Altta yalnız bugünün işleri ve ihtiyaç duyulan kısa yollar. “Takvimim”, “Sorumluluklarım” ve mevcut “Gönderilerim” kolay bulunabilsin. Yetkisi olmayan kişiye boş modül gösterme.
- Örnek görünüm
  - Günaydın Ahmet
  - Sütlüce · Bar sorumlusu
  - Bugün 08.00–17.00
  - Şubedesiniz
  - **Mesaiye başla**
- Aktif mesaide başlangıç saati ve “Mesaiyi bitir” göster. Mevcut mola desteği varsa ikincil işlem olarak koru. Açılışta yeni form veya günlük kontrol listesi dayatma.
- Takvimde yayımlanmış haftayı, sonraki vardiyayı, izin günlerini ve varsa geçici şubeyi göster. “İzinli”, “Planlanmadı” ve “Çalışıyor” durumlarını ayır. Başkasının programına erişim verme. Şube yönetimi, gün sonu, fiş, masraf, nakit ve POS yetkilerini koru.

## 09.25 • Konum kontrollü mesai

### Ayarlar ve karar

Şube ayarlarında özelliği açma, şube koordinatı, metre cinsinden yarıçap ve doğruluk toleransı olsun. Pilot önerisi 75 m yarıçap, en fazla 30 m bildirilen hata payı, en fazla 60 saniyelik konum örneği. Bunlar ayarlanabilir başlangıç değerleridir. Geçersiz koordinat veya eksik kurulumla özelliği açma. Şube yetkilisi koordinatı sessizce değiştiremesin. Merkez değişikliklerini kaydet.

1. Oturumu, aktif istihdamı, kişi bağlantısını, cihazı ve o gün geçerli şube yetkisini sunucuda doğrula. Geçici görevlendirmeyi ve gece vardiyasının başladığı şubeyi dikkate al. Birden çok yetkili şubede önce vardiya şubesini öner, yalnız belirsizlikte seçim iste.
2. Yalnız ilgili mesai ekranı ön plandayken tek seferlik güncel konum iste. İlk kullanımda amacı bir cümleyle açıkla. Tarayıcı izni ek dokunuş gerektirebilir. Arka planda izleme, tarihçe, periyodik sorgu veya harita takibi yapma. Takvim ve görev ekranlarında konum isteme.
3. Sunucu mesafeyi kendi kayıtlı şube koordinatından hesaplasın. Yeterli doğrulukta ve güncel örnekte mesafe yarıçapa eşit veya küçükse uygun say. Toleransı yarıçapa ekleme. Sahte konumu kesin tespit ettiğini iddia etme.
4. Uygunluk sonucu kısa ömürlü olsun. Kullanıcı, cihaz, şube ve işlemle bağla. Tıklamada geçerli koşulları yeniden kontrol et. Örnek eskidiyse kullanıcıya ikinci onay çıkarmadan yenile. Düğmeyi tarayıcıda açmak API yetkisi vermesin.
5. Açık mesai yokken başarılı istekte tek kayıt oluştur. Çift dokunuş, tekrar gönderim ve eşzamanlı istekler ikinci kayıt oluşturmasın. Kayıt zamanı sunucu saatidir. Saatleri şube yerel saatinde göster. Pilot Türkiye saatini kullanır. Gece yarısı, bölünmüş vardiya, iki ayrı çalışma aralığı ve geçici şube durumlarını test et.
6. Mevcut puantaj ve Kim Nerede aynı gerçekleşen kaydı kullansın. Programdan farklı girişleri incelemeye işaretle. İzin ve plan uyuşmazlığında mevcut onay kontrollerini koru. Fiilî çalışmayı otomatik bordro, yasal fazla mesai, para veya kasa hareketine çevirme.

| Durum | Tek satırlık ileti ve eylem |
|---|---|
| Telefon ve konum uygun | Şubedesiniz · Mesaiye başla |
| Konum alınıyor | Konum kontrol ediliyor · Buton pasif |
| Şube dışında | Şubeye ulaştığınızda mesainizi başlatabilirsiniz · Tekrar kontrol et |
| Cihaz kayıtlı değil | Bu telefon kayıtlı değil · Cihaz talebi oluştur |
| İzin kapalı veya konum belirsiz | Konum doğrulanamadı · Tekrar dene / Yardım iste |
| Bağlantı yok | Bağlantı kurulamadı · Tekrar dene |
| Mesai açık | Başlangıç saati · Mesaiyi bitir |

**İstisnalar.** Çıkışta da aynı doğrulamayı varsayılan olarak uygula. Telefon yoksa, konum alınamazsa veya çalışan çıkışı unutursa gerçek bitiş talebini iletebilsin. Girişte de “Yardım iste” ile düzeltme talebi açılabilsin. Bu işlem doğrudan mesai başlatmasın veya kapatmasın. Telefonu olmayan kişi adına yönetici gerekçeli kayıt talep edebilsin. Mevcut şube bildirimi ve merkez kontrolü akışını kullan. Kendi düzeltmesini kendisi onaylamasın. Talep zamanı, beyan edilen saat, önceki ve yeni değer, gerekçe ve karar veren ayrı tutulsun. Çevrimdışı kesin kayıt üretme.

**Veri sınırı.** Koordinatları yalnız doğrulama anında işle. Ham personel koordinatlarını veritabanı, hata raporu, istek günlüğü, analiz veya cihaz önbelleğine yazma. Şube, zaman, doğrulama sonucu ve gerekli sınırlı gerekçeyi sakla. Pilot öncesi aydınlatma, erişim, saklama ve kişisel telefon kullanamayan çalışan için alternatif süreci kontrol listesine ekle.

## 09.26 • Dijitai Pass ve kart devri

- 09.23 kart envanteri ve giriş hareketlerini genişlet. Her fiziksel kartın sabit görünen seri numarası ve zaman aralığı olan kişisel atamaları olsun. Kart bir anda tek kişiye atanabilir. Kişi ve yetki sunucudaki güncel atamadan gelir. Ortak “müdür” hesabı açma.
- Kartın ilk yüzünde işletme logosu ve kendi renkleri, arka yüzünde Dijitai Pass, seri numarası ve yenilenebilir QR alanı kullan. İsim, fotoğraf, unvan, şube, yetki, PIN ve etkinleştirme kodu basma. Mevcut toplu baskıyı koru. Etkinleştirme kâğıdı ayrı kalsın. Görünen seri numarası erişim anahtarı değildir.
- Merkezde atama, iade, kayıp, iptal, yeniden atama ve geçmiş. İadede eski bağlantıyı bitir, kart oturumlarını ve bekleyen etkinleştirmeleri iptal et. Yeni kişiye yeni gizli tanımlayıcı ve bağımsız PIN süreci ver. Eski QR kopyası reddedilmeli. QR güvenle yenilenemiyorsa aynı baskıyı tekrar etkinleştirme. Eski olaylar önceki kişinin geçmişinde kalsın.
- Mevcut QR güvenliğini, deneme kilidini, ortak terminal otomatik kilidini, personel değiştirmeyi ve yönetici ek doğrulamasını koru. Uygulamada okutma, hatalı PIN, başarılı oturum, yarım kalan ve mesai sayıları ayrı raporlansın. Kartla giriş otomatik puantaj oluşturmaz.
- NFC bu sürümün bağımlılığı değil. Gelecek okuyucu için kart kimliği ile okuyucu yöntemini ayır. Gerçek NFC entegrasyonu, Windows servisi, kart üretimi ve başka ürünlere erişim bu turda yok. Donanım desteğini doğrulanmış gibi gösterme.

## 09.27 • Görev tanımı, sorumluluklar ve zimmet

Mevcut görev tanımlarına şubeye uyarlanabilir sorumluluk şablonları ekle. “Bar sorumlusu” seçilince bar mal kabulü, sayım ve fire bildirimi önerilsin. Merkez veya kendi ekibinden sorumlu yönetici uygun görevleri seçebilsin. Görevlendirme finans, kullanıcı yönetimi veya stok yetkisini otomatik yükseltmesin. Eksik yetkiyi merkeze göster.

**Personel kartı → Sorumluluklarım → Zimmetlerim**

- Yalnız isim ekleme, düzenleme ve listeden kaldırma. Örnek liste “Samsung tablet”, “Bar önlüğü”, “Dolap anahtarı”. Aynı isimler gerekirse tek satırda serbest metinle belirtilebilir.
- Tek giriş alanı “Zimmet adı” ve “Ekle” yeterli. Boş değerleri reddet. Personel kendi listesini görür. Merkez ve yetkili şube yöneticisi kendi kapsamını düzenler. Mevcut genel değişiklik geçmişini kullan.
- Adet, maliyet, açıklama, seri numarası, durum, tarih, QR etiketi, onay, imza, iade takibi, ayrı rapor ve yeni menü ekleme. Finans, stok ve işten çıkış akışına bağlama.

## 09.28 • Günlük görevler

- Sorumluluk kişinin alanını, görev o gün yapacağı işi göstersin. Örneğin “Bar sayımı” sorumluluğundan “Bugün kapanışta sütleri say” görevi oluşturulabilir. İlk sürümde tek seferlik ve haftanın seçili günlerinde tekrar yeterli.
- Şube yöneticisi yetkili ekibine kişi, gün ve kısa başlıkla iş atayabilsin. Görevleri izinli kişiye sessizce aktarma. Eksik atama ve vardiya değişimini yöneticiye göster. Tekrarlı üretimde aynı iş iki kez açılmasın.
- Personel ana ekranda “Bugünkü işlerim 2/4” özetini görsün. Basit görevde “Tamamla” veya “Sorun bildir” yeterli. Sorun varsa kısa not alınabilir. Her işte fotoğraf, imza ve onay isteme.
- Yönetici önce geciken, sorunlu ve sahipsiz işleri görsün. Mevcut bildirim merkezini kullan, aynı olay için tekrarlı bildirim üretme. Görevin bitmesi mesai kapatma koşulu olmasın.

## 09.29 • Mal kabulü ve sayım sorumluluğu

- Mevcut irsaliye, depo ve sayım akışlarına görev bağlantısı ekle. Kullanıcı yalnız yetkilendirildiği şube ve sorumluluk alanındaki teslimatı görsün. Bekleyen iş ilgili kaydı açsın. Kullanıcı mevcut kayda miktar girsin, farkı bildirsin. Fiyat ve finans bilgileri ayrıca yetkilidir.
- Bağlı görev yalnız kaynak işlemde gerekli adım gerçekten kaydedildiğinde tamamlansın. Sıradan görev onayı stok hareketi üretmesin. İptal ve düzeltme bağlı görevin durumuna yansısın.
- Örnek testte 30 süt ve 10 kahve beklenirken 30 süt ve 9 kahve teslim alınır. 1 eksik kahve incelemeye düşer. Mevcut kabul kurallarıyla stok yalnız kabul edilen miktar kadar ve bir kez etkilenir. Yeni cari borç, gider, ödeme ya da ikinci irsaliye oluşmaz.
- Eksik kaynak modülü varsa bağımsız stok motoru kurma. Yetkili iş listesi ve mevcut kayıt bağlantısını tamamla, gerçek entegrasyon gerektiren sınırı raporla. Holy Cup veritabanına doğrudan bağlanma.

## 3. Kabul ve teslim

Aşağıdaki her satır için otomatik test veya gerçek cihaz gerektiren durumlarda açık pilot adımı ver. Başarısız ya da çalışmayan testi geçmiş gösterme.

| No | Beklenen sonuç |
|---|---|
| 01 | Kayıtlı telefon, uygun şube ve geçerli oturumda tek dokunuş tek mesai açar. |
| 02 | Kayıtsız veya iptal edilmiş telefon içeride olsa da hem arayüz hem API girişi engeller. |
| 03 | Kayıtlı telefon dışarıda mesai başlatamaz, kendi takvimini görür. |
| 04 | Sınırın hemen içi, tam sınır ve dışı test edilir. Eski veya belirsiz ölçüm kabul edilmez. |
| 05 | Konum izni reddi, bağlantı kaybı ve telefon değişiminde anlaşılır yardım akışı vardır. |
| 06 | Aynı anda iki istek, ekran yenileme ve ağ tekrarı tek açık kayıt bırakır. |
| 07 | Gece yarısı, bölünmüş vardiya ve geçici şube doğru puantaja yansır. |
| 08 | Düzeltme talebi doğrudan kesinleşmez. Kendi talebine onay ve başka şube erişimi reddedilir. |
| 09 | Görev, izin, puantaj, cihaz, kart, zimmet ve teslimatlar başka kiracıya veya yetkisiz kişiye sızmaz. Patron Özeti yalnız izinli toplamları alır. |
| 10 | A kişisinden B kişisine kart devrinde eski QR ve oturum geçersizdir. Geçmiş değişmez. |
| 11 | İki kart okutma, iki yanlış PIN, bir başarılı oturum ve bir vazgeçme ayrı sayılır. Mesai sıfır kalır. |
| 12 | Şablon ve sorumluluk değişimi finansal yetki vermez. Zimmet eklenince yalnız metin listesi değişir. |
| 13 | Tekrarlanan görev iki kez üretilmez. İlgili görev başka şubenin teslimatını açamaz. |
| 14 | Kısmi teslim ve tekrar gönderim stok ile finansı çift etkilemez. |
| 15 | Özellikler kapalıyken eski şube, kart, gün sonu, POS, kasa ve masraf akışları korunur. |
| 16 | Ham konum, kart sırrı, PIN ve personel yanıtları günlüklerde veya PWA önbelleğinde kalmaz. Yeni biyometrik istem yoktur. |

### Teslim biçimi

- Mevcut çekirdek, API, uçtan uca, lint, tip ve derleme kontrollerini çalıştır. İzole PostgreSQL üzerinde şema geçişi, eski kod uyumu, veri tutarlılığı ve geri dönüşü dene. Yeni sayıları önceki raporlarla toplama.
- 360, 390, 768, 1024 ve 1440 px genişliklerde kontrol et. Personel ana ekranı, şube dışında pasif buton, aktif mesai, haftalık plan, sorumluluk ve isim listesi, kart devri ve yönetici istisnalarının örnek görüntülerini sentetik verilerle hazırla.
- Tek pilot şubede yönetici ve 2–3 personel için kısa saha senaryosu hazırla. Gerçek iPhone ve Android PWA, izin reddi, iç mekân konum doğruluğu, dışarıdan giriş, telefon değişimi, gerçek QR baskısı ve kamerası ayrı ayrı denensin. Simülasyon ile gerçek cihaz sonuçlarını ayır. Pilot veya kullanıcı testi yapılmadıysa açıkça yaz.
- docs/ara-09-24-09-29/TESLIM-RAPORU.md içinde dal, commit, yapılanlar, menü yolları, değişen tablolar, özellik ayarları, test sonuçları, bilinen sınırlar, pilot ve geri dönüş adımlarını ver. HANDOVER dosyasını güncelle. Son yanıtta kısa Türkçe özet ve gerçekten bekleyen kararları ver.
- Kod ve testler bitince dur. Canlı yayına geçme. Sonraki Paket 10 için yalnız bağımlılık notu bırak.
