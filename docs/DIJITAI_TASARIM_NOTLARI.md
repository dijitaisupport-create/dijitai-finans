# Dijitai tasarım notları

Kaynak: `docs/UX_STANDARD.md`, `docs/UX_CHECKLIST.md`, `docs/DESIGN_SYSTEM.md` ve Milla'da uygulanan ortak kalıplar (V4.2-J → V4.2-O). Tarih: 12.12.2026.
Bu depoya kullanıcı tarafından iletildi (2026-12-12). Başka ürünün kodu kopyalanmaz; kalıplar bu depodaki ortak bileşenlerle yeniden uygulanır. Uygulama durumu en altta.

## İçindekiler
1. UX Standardı
2. Tasarım sistemi sözleşmesi
3. UX kabul listesi
4. Milla'da uygulanan kalıplar
5. Dijitai Finans'ta uygulama durumu

---

## 1. Dijitai UX Standard v1.0

### 1. Amaç ve öncelikler
Karmaşık iş akışları ilk kez kullananlar için anlaşılır, deneyimli kullanıcılar için hızlı olmalıdır. Sadeleştirme özellik kaldırmak değildir. Güvenlik, yetkilendirme, mahremiyet, mevzuat, doğruluk ve veri bütünlüğü hızdan önce gelir. Mevcut ürün işlevleri izinsiz kaldırılmaz.

### 2. Zorunlu davranış kuralları
- Görev odaklı tasarım: ekranın amacı, durum ve sonraki adım görünür; ana işlem belirgin. Kullanıcının gerçek işine uygun terimler kullan; zorunlu teknik terimleri kısa açıklamayla destekle.
- Hatırlamak yerine tanımak: kod/ID ezberletme. İnsan tarafından okunabilir isim, ürün, renk, tarih ve referansları birlikte göster; arama ve filtreyle seçtir. Aynı bilgiyi yeniden yazdırma.
- Akıllı varsayılanlar: güvenilir veriden ön doldur, hesapla ve eşleşme öner. Bilinmeyen bilgiyi uydurma; varsayım ve belirsizliği göster. Öneri gerekçesi görünür, değiştirilebilir olmalı.
- Kademeli gösterim: sık kullanılan alanları öne çıkar; nadir ve gelişmiş seçenekleri keşfedilebilir biçimde açılır bölümde göster. Zorunlu kritik bilgileri gizleme.
- En kısa güvenli akış: gereksiz tıklama, modal, sekme ve veri girişini azalt. Uzun işlemleri anlamlı adımlara böl; geri dönünce girilen veriyi mümkünse koru. Uzman kullanıcıya güvenli toplu işlem ve kısayol sun.
- Durum şeffaflığı: yükleniyor, kaydediliyor, başarı, boş sonuç, yetkisiz erişim, bağlantı kesintisi ve hata durumlarını ele al. Başarıyı yalnız doğrulandıktan sonra göster. Uzun işlemin sonucunu ve sonraki adımı açıkla.
- Hata önleme: giriş sırasında anlaşılır doğrulama, uygun sınırlar, mükerrer işlem koruması. Hata mesajı ne olduğunu ve nasıl çözüleceğini söylesin. Kullanıcının geçerli girdileri kaybolmasın.
- Kontrollü otomasyon: düşük riskli ve geri alınabilir işlemlerde uygun otomasyon; stok, finans, rezervasyon, gönderim, silme, izin veya dış sisteme kayıt gibi etkili eylemlerde mevcut yetki ve gerekli onay korunur. Gerekirse önizleme, onay, işlem geçmişi ve güvenli geri alma. Onay kutularını gereksiz yere çoğaltma.
- Erişilebilirlik: klavye, görünür odak, etiket, anlamlı hata, okunabilir kontrast, renk dışı durum göstergeleri ve duyarlı ekran. Uygulanabilir hedef WCAG 2.2 AA; test edilmeden tam uyumluluk iddia etme.
- Hız: mevcut bileşenleri yeniden kullan, gereksiz istek ve ağır bağımlılık ekleme. Büyük veride uygun filtre, sayfalama ve yükleme geri bildirimi. Hız hedefleri proje verisiyle ölçülür.

### 3. Akıllı öneri sözleşmesi
Bir öneri için mümkün olduğunda kaynak veri, eşleşme gerekçesi, hesaplama ve birim, güven/eksik bilgi, alternatif ve kullanıcı düzenlemesi sun. Kesin eşleşme ile yaklaşık eşleşmeyi ayır. Belirsizlikte seçim iste; yalnızca güvenilir, yetkili ve düşük riskli durumlarda otomatik uygula. Sunucu tarafında son doğrulamayı yap; arayüzdeki öneri tek başına iş kuralı değildir.

### 4. Proje örnekleri (mevcut iş kurallarına uyarlanır)
- Milla: kumaş türü/renk eşleşmesiyle uygun PO öner; adet × doğrulanmış birim gramaj / 1000 ile kg hesabı. Fire, mevcut tahsis, kullanılabilir stok, birim dönüşümü ve çoklu sipariş için mevcut iş kurallarını uygula. Örnek: 500 × 180 g = 90 kg (fire öncesi). Kullanıcı gerekçeyi ve miktarı görüp onaylar; eşleşme stok hareketi yaratmaz.
- Muhasebe: belgeyle cari/hesap öner; kaynak belgeyi, belirsizliği ve onay durumunu koru. Muhasebe kaydı yetki ve denetim sınırına tabi.
- Asistan: kişi sayısı, saat, uygunluk ve şubeye göre masa öner; çakışmayı sunucuda kontrol et. Rezervasyon ve kapora kurallarını koru.
- Kidipa: yaşa uygun dil ve az seçenek; Nunu sıradaki etkinliği önerir. Veli kontrolleri, çocuk mahremiyeti ve yaşa uygunluk önceliklidir.
- Holy Cup: şube, kategori, ölçü ve ürün bilgilerini yeniden kullan; şube özel fiyatı ve alerjen bilgilerini doğru göster.

### 5. Geliştirme döngüsü
1. Görevi, kullanıcı rolünü ve değişen akışı belirle.
2. Mevcut ekran/bileşen/iş kurallarını incele. Gereksiz adımları tespit et; uygun çözümü seç.
3. Kapsamı aşmadan geliştir; uygun olduğunda otomatik öneri ve istisna akışı ekle.
4. Normal, boş, hata, sınır ve yetki senaryolarını değişiklikle orantılı test et. UX kabul listesini uygula.
5. Kısa sonuç: değişiklik, test kanıtı, kalan risk/engel. Test edilmemiş şeyi test edilmiş gibi yazma.

---

## 2. Dijitai Design System — ortak sözleşme v1.0

Bu belge mevcut tasarım sistemini yeniden yaratmayı veya tüm ürünlere aynı renk/tema dayatmayı gerektirmez. Önce projedeki bileşenleri ve tokenları kullan. Yeni bileşen gerekiyorsa ortak katmanda tanımla; ekran bazında kopyalama yapma. Ürün kimliği, mobil ve yaşa özel ihtiyaçlar korunur.

| Bileşen | Kural |
|---|---|
| Ekran başlığı | İşin adı; gerekli kısa açıklama; en önemli eylem görünür |
| Butonlar | Fiil + nesne (örn. Siparişi kaydet); birincil eylem belirgin, ikincil eylemler ayrışır |
| Form | Kalıcı etiketler, anlamlı gruplar, gerekli/isteğe bağlı ayrımı, birimler ve alan bazlı hata |
| Seçici/arama | İnsan tarafından okunur seçenekler, arama; eşleşme yoksa anlamlı sonraki adım |
| Tablo | Anlamlı sütunlar, sıralama/filtre gerektiğinde, okunur durum, satır eylemleri; mobilde kritik bilgiler erişilebilir |
| Öneri | Önerilen işlem/değer, neden, düzenleme veya alternatif; belirsizse açık belirt |
| Durum | Metin + uygun ikon/renk; renk tek başına anlam taşımaz |
| Bildirim | Sonuç, gerekiyorsa çözüm/sonraki adım; kritik hatalar geçici toast ile sınırlanmaz |
| Modal | Yalnız anlamlı odak/onay; klavye, odak yönetimi, çıkış ve mümkünse veri koruma |
| Boş ekran | Neden boş, ilk yapılacak iş, uygun eylem; hayali veri gösterme |
| Yükleme | Uygun gösterge; mükerrer gönderimi engelle; başarısızlıkta güvenli yeniden deneme |
| Kritik eylem | Sonuç ve kapsam açık; yetki ve gerekli onay; geri alma varsa görünür |

### Görsel düzen
- Mevcut tipografi, renk, boşluk, ikon ve köşe tokenlarını kullan; yoksa önce küçük bir ortak set tanımla. Keyfi ekran bazlı değerlerle tasarımı parçalama.
- Bilgi önceliğini boyut, ağırlık ve boşlukla kur. Dekorasyon ana işi gölgelememeli.
- Duyarlı ekran: taşma ve kesilme kontrolü, dokunma alanları, klavye ve görünür odak; tabloda gerekiyorsa kontrollü yatay kaydırma.
- Yerelleştirme: Türkçe karakterler, tarih, para, adet ve ağırlık biçimi; diğer dillerde metin uzamasını hesaba kat. Hesaplamayı sunucuda kanonik birimlerle yap.
- Erişilebilir isim ve semantik HTML; kontrastı gerçek tema üzerinde ölç. İkon-only eyleme erişilebilir ad ekle.

### Terminoloji
Aynı kavram için aynı kelimeyi kullan. Kullanıcıya teknik kimlik göstermek gerekiyorsa anlamlı başlığın yanında ikincil bilgi olarak göster. Kaydetme ile taslak, öneri ile gerçekleşmiş işlem, iptal ile silme farklı eylemlerdir; birbirine karıştırma.

---

## 3. Dijitai UX — kabul listesi v1.0

Yalnız değişen kapsamı değerlendir. Her kriter için Geçti / Kaldı / Uygulanamaz / Test edilmedi kullan. Uygulanamaz gerekçesi ve test edilmedi durumu açık olmalı. Kritik hata puanla örtülemez.

### Zorunlu kabul kapısı
- [ ] Kullanıcı ana görevi ve sonraki adımı anlayabiliyor; ana eylem görünür.
- [ ] Gereksiz tekrar, ezber, tıklama ve alanlar azaltıldı; temel/gelişmiş seçenekler erişilebilir.
- [ ] Uygunsa öneri/hesap/ön doldurma doğru, gerekçeli, düzenlenebilir; eksik veri uydurulmuyor.
- [ ] Normal, boş, yükleme, hata ve izin durumları değişikliğe uygun biçimde ele alındı.
- [ ] Geçersiz giriş, mükerrer işlem, çakışma ve kritik onaylar iş kurallarıyla uyumlu.
- [ ] Mevcut veri, işlev, güvenlik, mahremiyet ve yetki sınırları korunuyor.
- [ ] Değişen arayüz klavye/odak/etiket/kontrast ve ilgili ekran boyutlarında kontrol edildi.
- [ ] İlgili testler çalıştırıldı; test edilmeyen ve kalan riskler bildirildi.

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

Her uygulanabilir boyut: 0 = yetersiz, 1 = kısmi, 2 = yeterli. Puan = 100 × ağırlıklı elde edilen oran / uygulanabilir ağırlık toplamı. Uygulanamaz boyutları gerekçeyle dışarıda bırak. Değerlendirilmemiş boyut varsa nihai puan verme. Önerilen hedef 90/100; bu iç değerlendirmedir, gerçek müşteri testi değildir ve yayın kapısının yerine geçmez. Küçük işlerde puanlama zorunlu değildir.

### Gerçek kullanıcı testi
Önemli iş akışında hedef kullanıcıya gerçekçi görev ver (ör. PO numarası bilmeden kumaş tahsisi). Yönlendirmeden gözlemle. Uygun olduğunda 3–5 hedef kullanıcıyla başlangıç testi yap; örneklem küçükse genelleme yapma. Görev başarı oranı, yardım ihtiyacı, süre, hata ve tıklama sayısını kaydet. Önce/sonra aynı görevle karşılaştır. Uygun hedefleri ölçümden sonra belirle; kanıtsız başarı oranı yazma.

### Kısa geliştirme sonucu
- Değişiklik: ...
- UX kazanımı: ...
- Test: komut/senaryo + gerçek sonuç; çalıştırılmadıysa nedeni.
- Kalan risk/engel: ...
- Yayın durumu: hazır / engelli / değerlendirilmedi (yetkili yayın süreci ayrıca yürütülür).

---

## 4. Milla'da uygulanan kalıplar

Bunlar standardın Milla panelinde nasıl hayata geçtiğini gösterir; yeni ekranlarda aynı bileşenler yeniden kullanılır.

| Kalıp | Uygulama | Nerede |
|---|---|---|
| Sekmeli iş merkezi | Ana sayfada bekleyen işler sekmelerde; kartlar eşit yükseklikte | V4.2-J, ana sayfa |
| Mükerrer gönderim koruması | Aynı istek (yöntem + adres + içerik) sürerken ikinci kez gönderilmez; kaydederken gönder butonları soluklaşır ve tıklanamaz | V4.2-K, `lib/api.ts`, `globals.css` (`html[data-saving]`) |
| Boş ekran metni | Neden boş + ilk yapılacak iş + gerçek buton adı (örn. "Satır ekle", "Yeni ödeme / tahsilat", "Plana göre kolileri aç") | V4.2-L, liste ve detay ekranları |
| Aranabilir seçici | 10 ve üzeri seçenekte `SearchSelect`: arama kutusu + süzülmüş liste, Türkçe küçük harf, çok kelimeli eşleşme; "X / Y seçenek" ve "Eşleşme yok; aramayı kısaltın." | V4.2-M, `components/ui.tsx` |
| Kritik onay | `confirmDialog(mesaj, { confirmLabel })`: sonucu (silinmez / iptal kalır / geri alınabilir mi) açıkça yazar; buton fiil + nesne (örn. "Alımı iptal et", "Malzemeyi arşivle") | V4.2-N, `components/dialog.tsx` |
| Okunur durum + bekleyen iş | Cari listesinde tüm cariler; "Hareket yok" metni, "Faturası beklenen" rozet sütunu ve filtreleri | V4.2-O, Cari hesaplar |
| Süreç notu | Süreç ekranlarında `ProcedureNote` ile kısa "nasıl çalışır" açıklaması | Tüm süreç sayfaları |

### Yazım kuralları (Milla)
- Buton: fiil + nesne ("Siparişi kaydet", "Rengi arşivle").
- İptal ≠ silme; taslak ≠ kayıt; öneri ≠ gerçekleşmiş işlem. Metinde karıştırma.
- Para, adet, kg ve tarih Türkçe biçimde; hesap sunucuda, ondalık (decimal) ile.
- Bilinmeyen değer boş (—) gösterilir; uydurulmaz.
- Renk tek başına anlam taşımaz: rozet metniyle birlikte (örn. badge-warn + tutar).

---

## 5. Dijitai Finans'ta uygulama durumu

| Kalıp | Durum | Yer |
|---|---|---|
| Mükerrer gönderim koruması | Uygulandı | `apps/web/lib/api.ts` (aynı yöntem+adres+içerik sürerken ikinci istek reddedilir), `html[data-saving]` CSS; sunucuda ayrıca idempotencyKey |
| Boş ekran metni | Uygulandı | `EmptyState` (panel, aktarım, mutabakat) |
| Aranabilir seçici | Uygulandı | `SearchSelect` (`components/ui`), 10+ seçenekte arama kutusu açılır |
| Kritik onay | Uygulandı | `useConfirm` (`components/ui`): aktarımı onayla/iptal, dönemi kilitle, transfer doğrula/reddet, açılış bakiyesi |
| Süreç notu | Uygulandı | `ProcedureNote` (`components/ui`): aktarım, banka ve kasa, transferler, mutabakat |
| Sekmeli iş merkezi | Uygulanmadı | Panel yönetim özeti olarak tasarlandı; inceleme kuyruğu mutabakat ekranında |
| Okunur durum + bekleyen iş (cari) | Bekliyor | Cari modülü paket 3'te |
