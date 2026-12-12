# Dijitai | Finans Kontrol Merkezi — Claude Code çalışma talimatı

Bu dosyayı bağımsız dijitai-finans deposunun kökünde tut. İlk çalışmada aşağıdaki planı uygula. Sadece plan yazıp bekleme. Öncelik, yönetimin güvenilir grup rakamlarını görmesi ve merkez ekibinin bu rakamların kaynağını doğrulayabilmesidir. Ürün yönetim amaçlıdır. Luca ve Genresman kullanımına devam edilir.

## 1. Çalışma sınırları ve devamlılık

- Başlangıçta çalışma dizinini, Git kökünü, mevcut talimatları, değişiklikleri ve paket yöneticisini kontrol et. Hedef boş veya yalnızca proje belgeleri içeren bağımsız klasörse burada başlat. Başka ürüne ait depoda kurulum yapma. Kullanıcının değişikliklerini koru.
- Dijitai Muhasebe dahil diğer ürünlerin koduna, veritabanına, servislerine, portlarına, yayınına ve yedeklerine dokunma. Yalnız yetkili merkezi kimlik ve güvenli entegrasyon sözleşmeleri paylaşılabilir. Bunlar yoksa yerel test sağlayıcısı kullan. Üretimde test girişini reddet.
- Bu proje içinde yerel kodlama, bağımlılık kurulumu, izole geliştirme ve test veritabanı değişiklikleri, sentetik veri, test, düzeltme ve dokümantasyon için her adımda onay isteme. Ortam veya veritabanı hedefi belirsizse yazma. Canlı değişiklik, satın alma, dışarı veri gönderme, gerçek ödeme, üretim bağlantısı, yayımlama ve yıkıcı işlemler bu talimatın kapsamı dışındadır.
- Her oturumda önce PROGRESS.md, DECISIONS.md ve varsa HANDOVER.md oku. İlk çalışmada oluştur. Her pakette küçük bir uçtan uca akış geliştir, test et, hataları düzelt, sonuçları ve sonraki işi kaydet. Güvenli ve bağımsız sıradaki pakete geç. Dış erişim eksikse ilgili bağlantıyı beklemeye al, örnek dosyayla devam et. Test edilmemiş işi tamamlandı sayma.
- README içinde kurulum, örnek ortam değişkenleri, yerel çalıştırma ve test komutlarını güncel tut. Sırları, gerçek ekstreleri ve kişisel bilgileri depoya veya günlüklere yazma.

## 2. Pilot ve ölçeklenebilir organizasyon

- Bir müşteri, bir grup, beş işletme kaydı, yaklaşık on şube, yetmiş personel ve merkezde üç aktif kullanıcıyla başla. Sayıları yazılıma sabitleme. Personel kartı kullanıcı hesabı açmaz. Patron hesapları ayrıca tanımlanır.
- Hukuki yapı henüz doğrulanmadı. Beş işletmeyi yönetim birimi olarak tanımla. Hukuki kişi eşlemesini ayrı, doğrulama durumlu ve tarihçeli tut. Vergi kimliği, resmî unvan, ortaklık veya konsolidasyon kapsamı uydurma. Doğrulanmamış kayıtlardan resmî çıktı üretme.
- Bir şube bir tarihte yalnızca bir işletmeye bağlı olabilir. Çakışan dönemleri veritabanında engelle. Bağ değişirse geçmiş raporları koru. Merkez hareketleri için şube zorunlu olmasın. Gerçekten merkeze ait hareket ile henüz dağıtılmamış işlemi ayır.
- Faaliyet türünü şubeden bağımsız boyut olarak modelle. Kafe, otopark, kira geliri ve diğer faaliyetler aynı işletmede bulunabilir. Kira gelirini taşınmaz veya sözleşmeyle izle. Hayali şube açtırma. Kiraya veren olarak elde edilen geliri ödenen işyeri kirasından ayır.
- Merkezden mal dağıtımı ve transferler var. Para transferiyle stok transferini ayrı iş akışları olarak kur. Her işletme kendi çalışanının maaşını öder. Pilot için başka işletmeden maaş ödemesini engelle. Diğer şirketler arası ödeme türlerini doğrulanana kadar incelemeye al.

## 3. Yetkiler ve Patron Özeti

Pilot önerisi bir merkez yöneticisi ve iki finans çalışanıdır. Rol dağılımını ayarlanabilir tut. Ortak parola kullanma. Yetkileri müşteri, işletme, şube, işlev ve işlem düzeyinde sunucuda uygula.

| Rol | Görüntüleme | İşlem |
|---|---|---|
| Merkez yöneticisi | Yetkili grup ve kayıt ayrıntıları | Tanım, kontrol, onay ve dönem yönetimi |
| Finans çalışanı | Atanmış kapsamdaki kayıtlar | Giriş, içe aktarma ve eşleştirme. Onay ve bordro ayrı izin ister |
| Patron | Yalnız izinli toplu istatistikler | Dönem ve kapsam seçimi |

Patron girişini doğrudan /ozet sayfasına yönlendir. Kapsamı belirlenmemiş hesabı kapalı tut. Bu role otomatik yönetici yetkisi verme.

- Özel bir özet API'si kur. Sunucuda izin verilen sabit boyut ve ölçülerle toplulaştır. Grup, şirket, şube, faaliyet ve dönem seçimi yetki sınırını aşamaz. Patron rolü için genel kayıt uçlarını kapat. Tarayıcıya gizlenmiş işlem verisi bile gönderme.
- İlk görünümde dönem geliri, gider ve maliyet, yönetimsel sonuç ile dönem sonu kullanılabilir nakdi göster. Altında dönem karşılaştırması, faaliyet dağılımı, şirket/şube performansı, toplam borç ve alacak yer alsın. Kaynak eksikse ilgili metriği eksik olarak işaretle.
- Satır detayları, çalışan veya müşteri isimleri, maaşlar, hesap numaraları, belgeler, dekontlar, serbest açıklamalar, ham dışa aktarım, düzenleme, ayarlar ve serbest AI sorguları kapalıdır. Tek kişiyi açığa çıkarabilecek kırılımları sunma. Liste ve grafiklere tıklama yalnız izinli toplu görünümü değiştirebilir.
- Yetkiyi API, arka plan işleri ve önbellekte koru. Yetki değiştiğinde eski kapsamı geçersiz kıl. Doğrudan URL, değiştirilmiş filtre, farklı müşteri kimliği ve ağ yanıtı içeriği için olumsuz test yaz.

## 4. Finansal model ve ilk ekranlar

- Grup Finans Paneli varsayılan olarak içinde bulunulan ayı ve önceki ayın aynı gün aralığını göstersin. Tam ay karşılaştırmasını ayrıca sun. Tutarın dönem toplamı mı anlık bakiye mi olduğunu belirt. Önceki değer sıfırsa anlamsız yüzde üretme. Para biçimi tr-TR, pilot saat dilimi Europe/Istanbul, varsayılan para birimi TRY olsun.
- Merkez panelinde filtreler, gelir/gider, tahsilat/ödeme, net nakit hareketi, kullanılabilir bakiye, geçici kâr/zarar, aylık gider farkları ve inceleme kuyruğu olsun. Yetkili kişi bir rakamdan kaynak kaydına ulaşabilsin. Şubesiz merkez ve dağıtılmamış tutarlar ayrı satırlarda görünür olsun.
- Her göstergenin formülünü, veri kaynağını, tarih alanını, kapsamını, güncelliğini ve eksik veri davranışını FINANCIAL_RULES.md içinde kaydet. Satış, maliyet ve gider dönemini ödeme tarihinden ayır. Net satışta iade ve indirimleri bir kez düş. Yönetimsel faaliyet sonucu = net faaliyet gelirleri − satılan ürün/hizmet maliyetleri − faaliyet giderleri. Aynı maliyeti iki kez düşme. Vergi dahil ve hariç tutarları karıştırma.
- Kafe satışında ödeme yöntemi, otoparkta günlük hasılat ve varsa araç sayısı, kirada dönemsel tahakkuk, vade ve kısmi tahsilat destekle. Tüm faaliyetleri aynı gelir motoruna bağla. Satış ve faturası aynı ekonomik olayı temsil ediyorsa ikinci gelir yaratma.
- Para için kesin ondalık aritmetik kullan. Hareketleri dengeli kayıtlarla, atomik ve tekrar denemeye dayanıklı işle. Kesinleşen kaydı silme, ters kayıt ve gerekçeli düzeltme uygula. Dönem kilidini koru. Para birimleri farklıysa doğrulanmış kur olmadan tek toplam üretme.
- Kullanılabilir nakit, kapsamdaki kullanılabilir banka ve kasa bakiyelerinin toplamıdır. Açılış bakiyelerini gelir yazma. Bekleyen POS, bloke ve tahsil edilmemiş alacakları ayır. POS banka geçişinde komisyonu bir kez tanı. Kredi anaparası ve avans hareketlerini faaliyet sonucuna otomatik ekleme.
- Aynı işletmede hesap transferi karşılıklı iki hareket oluşturur. Farklı işletmelerde bağlı kayıt, ayrı taraflar ve doğrulama durumu kullan. Grup içi eşleşen hareketleri yalnız iki taraf da rapor kapsamındaysa uygun ölçüden çıkar. Tek işletme görünümünü koru. Belirsiz farkı gizleme. Yasal konsolidasyon iddiasında bulunma.
- Stok alımı, depolar arası taşıma ve tüketimi ayır. Aynı işletme içi dağıtımı giderleştirme. Farklı işletmeler arasında belge ve işlem türünü incelemeye aç. Ortak gider dağıtımında toplamı koru. Dağıtılmış ve dağıtılmamış görünümleri üst üste toplama.
- Her kaynak için son başarılı güncelleme ve eksik dönemleri sakla. Eksik veriyi sıfırla doldurma. Maliyetler eksikse kesin kâr gösterme. Ölçülebilir payda olmadan güven yüzdesi üretme.

## 5. Bağımsız teknik yapı

Yeni projede TypeScript, Next.js, NestJS, PostgreSQL ve Prisma ile modüler monolit kur. Şema ve veri erişiminde müşteri kimliği zorunlu olsun. PostgreSQL RLS, kısıtlı uygulama rolü, bileşik yabancı anahtarlar ve işlem kapsamlı müşteri bağlamı kullan. Havuz bağlantılarında önceki müşteri bağlamının taşınmadığını test et. Görev kuyruğunu ihtiyaç oluştuğunda ekle. Belge erişimini ayrı izinlerle sınırla.

Luca, Genresman, banka ve e-Fatura verileri için önce salt okunur aktarım sözleşmesi kur. API erişimini doğrulanmış sayma. CSV/XLSX yükleme, sütun önerileri, ön izleme, tarih ve sayı doğrulama, hatalı satır raporu ve onaylı aktarım uygula. Kaynağı, dosya özetini, satır kimliğini ve eşleştirme geçmişini koru. Aynı dosya ve örtüşen dönemler tekrar geldiğinde mükerrer kayıt üretme. Sadece tarih ve tutarla otomatik birleştirme yapma.

Sunucu satın alma veya yayın yapma. DEPLOYMENT.md içinde bağımsız servis, işletim sistemi kullanıcısı, veritabanı ve rolü, bağlantı sınırı, disk ve kaynak limitleri, kapalı iç portlar, TLS, izleme, şifreli sunucu dışı yedek, geri yükleme testi ve geri dönüş planı hazırla. Mevcut sunucuda CPU, RAM, disk gecikmesi, boş alan ve yedekleme saatleri ölçülmeden kapasiteyi yeterli kabul etme.

### Üretim ortamı hedefi (kullanıcı kararı, 2026-12)

Bağımsız bir sunucu satın alındı ve kurulum aşamasında. Hedefler: alan adı `finans.dijitai.tr` (sunucu IPv4 `212.21.100.124`); Ubuntu 24.04 LTS; Nginx; NestJS backend; Next.js frontend; PostgreSQL; Let's Encrypt SSL; panelsiz kurulum; bağımsız systemd uygulama servisleri; günlük şifreli, sunucu dışı yedekleme. Ayrıntılar `DEPLOYMENT.md` ve `deploy/` klasöründedir. Sunucu erişimi verilene ve yayın açıkça istenene kadar canlı sunucuya bağlanma ve yayın yapma; geliştirmeye yerelde devam et.

## 6. Uygulama sırası

1. Temel yapıyı, ortak Dijitai bileşenlerini, kimlik ve kapsam kontrolünü kur. Pilot verisini ve izolasyon testleri için ikinci sentetik müşteriyi yalnız geliştirme ortamında oluştur.
2. İlk çalışan sürümde açılış bakiyesi, banka ve kasa, gelir, gider, ödeme, tahsilat, transfer, kira takibi, CSV aktarımı, Grup Finans Paneli ve Patron Özeti birlikte çalışsın. İlk sürümü aşağıdaki sayısal senaryolarla doğrula.
3. XLSX, kayıtlı aktarım şablonları, kaynak eşleştirme, Luca ve Genresman adaptörleri, banka, e-Fatura, cari, borç/alacak ve eksik belge kuyruğunu tamamla. Gerçek örnek yoksa adaptörü örnek verilerle sınanmış olarak işaretle.
4. Gün sonu kasa, POS ve banka mutabakatı, grup içi işlemler, sorumlu atama, düzeltme geçmişi ve dönem kapanışı ekle.
5. Personel, avans, sözleşme, düzenli ödemeler, kredi, bütçe ve 7/30/90 günlük nakit tahmini ekle. Kesinleşmiş ve tahmini hareketleri ayır.
6. Depo, sevk ve teslim, reçete, fire, şube maliyeti, ortak gider dağıtımı, ürün kârlılığı ve muhasebe ile vergi kontrol raporları geliştir. Doğrulanmamış mevzuat kuralını etkinleştirme.
7. Kontrol kuralları çalıştıktan sonra kaynak gösteren yapay zekâ önerileri ve günlük yönetici özeti ekle. AI finansal toplamları hesaplama motorundan alsın. Yetkisiz kayıt, otomatik ödeme ve dışarı veri aktarımı yapmasın.
8. Müşteri kurulumu, lisans ve kotalar, performans ölçümü, izolasyon, felaket kurtarma ve yayın hazırlığını tamamla. Her aşamada çalışan önceki akışlar için regresyon testlerini çalıştır.

## 7. İlk sürüm kabul testleri

Senaryoları birbirinden bağımsız çalıştır. Tutarlar TL ve örneklerde vergi etkisi hariçtir.

| Senaryo | Beklenen sonuç |
|---|---|
| Kafe 10.000 kart satışı, ertesi gün 9.750 banka girişi | Gelir 10.000, komisyon 250, bekleyen POS kapanır. İkinci satış yok |
| Otopark 6.000 nakit, 1.000 gider ödemesi, açılış 500 | Beklenen kasa 5.500. Sayım 5.400 ise fark −100 |
| Aylık kira 30.000, tahsilat 18.000 | Dönem geliri 30.000, nakit girişi 18.000, alacak 12.000 |
| Kasadan bankaya 8.000 | Toplam nakit ve sonuç değişmez |
| A işletmesinden B işletmesine 20.000 iç fon transferi | A ve B nakit değişimleri zıt, grup net değişimi sıfır, gelir oluşmaz |
| Merkezden aynı işletmenin şubesine 100 birim ürün | Merkez −100, şube +100, toplam stok değişmez, gider oluşmaz |
| Aynı dosya iki kez yüklenir | İkinci yüklemede ek finansal hareket yok |
| Patron detay adresine veya dışa aktarıma erişir | Sunucu reddeder, yanıt hassas alan içermez |
| Şube aynı tarihte ikinci işletmeye bağlanır | Kayıt reddedilir, geçmiş ilişki korunur |
| Satış var, maliyet verisi yok | Kâr kesinleşmez, eksik kaynak gösterilir |

Her pakette uygun birim, gerçek izole PostgreSQL entegrasyon ve Playwright uçtan uca testlerini, tip kontrolünü, lint ve derlemeyi çalıştır. Masaüstü ve dar mobil görünümü kontrol et. Test komutlarını, sonuçları ve engelleri kaydet. Gerçek kullanıcı testini otomasyonla yapılmış sayma.

## 8. Dijitai Tasarım Dili — zorunlu uygulama

Aşağıdaki iki ortak standardı uygula. Depoda onaylı Dijitai görsel bileşenleri varsa kullan. Yoksa küçük bir ortak tema tanımla ve geçici görsel kararları kaydet. Başka ürünün kodunu kopyalama. Finans ekranlarında tutarları sağa hizala, karşılaştırmalarda aynı ölçü ve dönemleri kullan. Patron ekranında birincil görev özet okumaktır. Gereksiz işlem düğmesi ekleme.

## Dijitai Kurumsal Tasarım ve UX Sözleşmesi

Bu projede `docs/DIJITAI-KURUMSAL-TASARIM-STANDARDI-V1.0.md`
kurumsal tasarım ve kullanıcı deneyimi için zorunlu referanstır.
Varsa ürünün onaylanmış özel tasarım standardını da oku (`docs/DIJITAI_TASARIM_NOTLARI.md`).

Her UI/UX çalışmasından önce:
1. Mevcut logo, renk tokenları, fontlar, ortak bileşenler ve ekranları incele.
2. Ana Dijitai kimliğini ve ürünün onaylı istisnalarını koru.
3. Kullanıcının görevini ve mevcut iş kurallarını belirle.
4. Karmaşıklığı kullanıcıya yükleme; tanınabilir seçimler, güvenli öneriler,
   kademeli detaylar ve açık Türkçe işlem metinleri kullan.
5. Merkezi token ve ortak bileşenlerle geliştir. Keyfi logo/renk/font değiştirme.
6. Mobil, tablet, masaüstü, açık/koyu tema ve erişilebilirliği kontrol et.
7. Yetki, veri doğruluğu, mevcut özellikler ve güvenlik korunmadan işi bitirme.
8. Değişiklik sonunda ilgili kabul kriterlerini ve testleri raporla.

Marka veya iş kuralını değiştiren kararları kendiliğinden alma.
Geri alınabilir, kapsam içi UI iyileştirmelerini mevcut standartla uygula.
Üretim sunucusuna yayın, veritabanı migration'ı veya kapsam dışı değişiklik
bu tasarım sözleşmesiyle otomatik yetkilendirilmiş sayılmaz.

Uygulama yerleri: tokenlar `apps/web/styles/tokens.css`, logo `apps/web/public/brand/dijitai-logo.svg`
(kaynak `assets/brand/dijitailogo.pdf`), marka bileşenleri `apps/web/components/brand`. Farklar ve geçici kararlar DECISIONS.md'de.

## Dijitai Design System — ortak sözleşme v1.0

Bu belge mevcut tasarım sistemini yeniden yaratmayı veya tüm ürünlere aynı renk/tema dayatmayı gerektirmez. Önce projedeki bileşenleri ve tokenları kullan. Yeni bileşen gerekiyorsa ortak katmanda tanımla, ekran bazında kopyalama yapma. Ürün kimliği, mobil ve yaşa özel ihtiyaçlar korunur.

| Bileşen | Kural |
|---|---|
| Ekran başlığı | İşin adı, gerekli kısa açıklama, en önemli eylem görünür |
| Butonlar | Fiil + nesne (örn. Siparişi kaydet), birincil eylem belirgin, ikincil eylemler ayrışır |
| Form | Kalıcı etiketler, anlamlı gruplar, gerekli/isteğe bağlı ayrımı, birimler ve alan bazlı hata |
| Seçici/arama | İnsan tarafından okunur seçenekler, arama, eşleşme yoksa anlamlı sonraki adım |
| Tablo | Anlamlı sütunlar, sıralama/filtre gerektiğinde, okunur durum, satır eylemleri, mobilde kritik bilgiler erişilebilir |
| Öneri | Önerilen işlem/değer, neden, düzenleme veya alternatif, belirsizse açık belirt |
| Durum | Metin + uygun ikon/renk, renk tek başına anlam taşımaz |
| Bildirim | Sonuç, gerekiyorsa çözüm/sonraki adım, kritik hatalar geçici toast ile sınırlanmaz |
| Modal | Yalnız anlamlı odak/onay, klavye, odak yönetimi, çıkış ve mümkünse veri koruma |
| Boş ekran | Neden boş, ilk yapılacak iş, uygun eylem, hayali veri gösterme |
| Yükleme | Uygun gösterge, mükerrer gönderimi engelle, başarısızlıkta güvenli yeniden deneme |
| Kritik eylem | Sonuç ve kapsam açık, yetki ve gerekli onay, geri alma varsa görünür |

### Görsel düzen
- Mevcut tipografi, renk, boşluk, ikon ve köşe tokenlarını kullan, yoksa önce küçük bir ortak set tanımla. Keyfi ekran bazlı değerlerle tasarımı parçalama.
- Bilgi önceliğini boyut, ağırlık ve boşlukla kur. Dekorasyon ana işi gölgelememeli.
- Duyarlı ekran: taşma ve kesilme kontrolü, dokunma alanları, klavye ve görünür odak, tabloda gerekiyorsa kontrollü yatay kaydırma.
- Yerelleştirme: Türkçe karakterler, tarih, para, adet ve ağırlık biçimi, diğer dillerde metin uzamasını hesaba kat. Hesaplamayı sunucuda kanonik birimlerle yap.
- Erişilebilir isim ve semantik HTML, kontrastı gerçek tema üzerinde ölç. İkon-only eyleme erişilebilir ad ekle.

### Terminoloji
Aynı kavram için aynı kelimeyi kullan. Kullanıcıya teknik kimlik göstermek gerekiyorsa anlamlı başlığın yanında ikincil bilgi olarak göster. Kaydetme ile taslak, öneri ile gerçekleşmiş işlem, iptal ile silme farklı eylemlerdir, birbirine karıştırma.

## Dijitai UX — kabul listesi v1.0

Yalnız değişen kapsamı değerlendir. Her kriter için Geçti / Kaldı / Uygulanamaz / Test edilmedi kullan. Uygulanamaz gerekçesi ve test edilmedi durumu açık olmalı. Kritik hata puanla örtülemez.

### Zorunlu kabul kapısı
- [ ] Kullanıcı ana görevi ve sonraki adımı anlayabiliyor, ana eylem görünür.
- [ ] Gereksiz tekrar, ezber, tıklama ve alanlar azaltıldı, temel/gelişmiş seçenekler erişilebilir.
- [ ] Uygunsa öneri/hesap/ön doldurma doğru, gerekçeli, düzenlenebilir, eksik veri uydurulmuyor.
- [ ] Normal, boş, yükleme, hata ve izin durumları değişikliğe uygun biçimde ele alındı.
- [ ] Geçersiz giriş, mükerrer işlem, çakışma ve kritik onaylar iş kurallarıyla uyumlu.
- [ ] Mevcut veri, işlev, güvenlik, mahremiyet ve yetki sınırları korunuyor.
- [ ] Değişen arayüz klavye/odak/etiket/kontrast ve ilgili ekran boyutlarında kontrol edildi.
- [ ] İlgili testler çalıştırıldı, test edilmeyen ve kalan riskler bildirildi.

**Yayın kuralı:** veri kaybı, hatalı finans/stok işlemi, yetki ihlali, çocuk güvenliği/mahremiyeti, ana görevi tamamlayamama veya ilgili zorunlu güvenlik testinin başarısızlığı yayın engelidir. Kritik kriter test edilmemişse yayın hazır olarak işaretleme. Diğer eksikleri önemine göre kaydet ve yetkili proje kararına bırak. Bu belge kendi başına CI veya yayını otomatik durdurmaz.

### İsteğe bağlı UX puanı (önemli ekranlar için)
| Boyut | Ağırlık |
|---|---:|
| İlk kullanımda anlaşılabilirlik | 20 |
| İşlem kolaylığı ve hızı | 20 |
| Akıllı öneriler ve otomasyon (uygunsa) | 20 |
| Hata önleme ve düzeltme | 15 |
| Görsel ve işlevsel tutarlılık | 10 |
| Mobil ve erişilebilirlik | 10 |
| Yardım ve yönlendirme | 5 |

Her uygulanabilir boyut: 0 = yetersiz, 1 = kısmi, 2 = yeterli. Puan = 100 × ağırlıklı elde edilen oran / uygulanabilir ağırlık toplamı. Uygulanamaz boyutları gerekçeyle dışarıda bırak. Değerlendirilmemiş boyut varsa nihai puan verme. Önerilen hedef 90/100, bu iç değerlendirmedir, gerçek müşteri testi değildir ve yayın kapısının yerine geçmez. Küçük işlerde puanlama zorunlu değildir.

### Gerçek kullanıcı testi
Önemli iş akışında hedef kullanıcıya gerçekçi görev ver (ör. PO numarası bilmeden kumaş tahsisi). Yönlendirmeden gözlemle. Uygun olduğunda 3–5 hedef kullanıcıyla başlangıç testi yap, örneklem küçükse genelleme yapma. Görev başarı oranı, yardım ihtiyacı, süre, hata ve tıklama sayısını kaydet. Önce/sonra aynı görevle karşılaştır. Uygun hedefleri ölçümden sonra belirle, kanıtsız başarı oranı yazma.

### Kısa geliştirme sonucu
- Değişiklik: ...
- UX kazanımı: ...
- Test: komut/senaryo + gerçek sonuç, çalıştırılmadıysa nedeni.
- Kalan risk/engel: ...
- Yayın durumu: hazır / engelli / değerlendirilmedi (yetkili yayın süreci ayrıca yürütülür).
