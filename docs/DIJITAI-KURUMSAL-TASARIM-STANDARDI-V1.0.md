# DİJİTAİ | Kurumsal Kimlik ve Tasarım Standardı

**Sürüm:** 1.0 · **Tarih:** 12 Aralık 2026  
**Kapsam:** Ana marka, kurumsal web sitesi, müşteri portalı, yönetim paneli, bütün Dijitai SaaS ürünleri, mobil arayüzler ve pazarlama materyalleri.  
**Kullanım:** Claude Code, Codex, geliştiriciler ve tasarımcılar için ortak uygulama standardı.

> **Temel ilke:** Güçlü ve kapsamlı sistemler, kolay anlaşılır kullanıcı deneyimleri. Karmaşıklığı kullanıcı değil sistem yönetir.

## 0. Bu belge nasıl uygulanır?

Bu belge 16–17 Kasım kurumsal kimlik ve Asistan kararları, 20 Kasım yönetim paneli, 30 Kasım reklam görsel dili, 3 Aralık Milla uyarlaması, 8 Aralık Kidipa tasarım kararları, 10 Aralık Dijitai UX Standardı ve 12 Aralık Finans Kontrol Merkezi görüşmelerinden derlenmiştir.

- **Marka temeli:** Önceki görüşmelerde belirlenmiş kimlik, logo yaklaşımı, renk referansları, font ailesi ve UX ilkeleri korunacaktır.
- **V1.0 uygulama standardı:** Bu belgede yeni önerilen ölçüler, breakpoint'ler, durum renkleri, koyu tema tokenları, bileşen kuralları ve kontrol listeleri, önceki kimliğin tutarlı uygulanması için teknik başlangıç değerleridir. Daha önce birebir onaylanmış değerler olarak yorumlanmamalıdır.
- Mevcut projede ilk olarak ana Dijitai/Asistan tasarım kaynaklarını, orijinal logoyu, tema dosyalarını, ortak bileşenleri ve mevcut `CLAUDE.md` / `AGENTS.md` / `docs/DESIGN_SYSTEM.md` belgelerini incele. Gerçek, onaylı tokenlar bulunursa onları önceliklendir; farkları raporla. Her ürün için ayrı bir ana marka paleti oluşturma.
- Kidipa gibi onaylanmış ürün kimlikleri, kendi kapsamlarında bu belgedeki genel bileşen varsayımlarını geçersiz kılabilir. Marka logosu, erişilebilirlik, güvenlik ve veri bütünlüğü korunur.
- Belirlenmiş iş kuralları, yetkiler ve mevcut çalışan özellikler tasarım değişikliği bahanesiyle kaldırılmaz. Görsel standardı uygulamak kendiliğinden canlıya yayın izni değildir.

## 1. Marka konumlandırması

Dijitai, kendi SaaS ve yapay zekâ ürünlerini geliştiren premium kurumsal teknoloji markasıdır. Ana marka herhangi bir sektöre, Instagram'a, restoranlara veya tek bir yazılıma indirgenmez.

**Tasarım yönü: Premium Corporate Tech + Innovative Technology.**

| Premium Corporate Tech | Innovative Technology |
|---|---|
| Derin lacivert, güven, düzen | Mor, yenilik, teknoloji |
| Geometrik ve net tipografi | Özgün bağlantılı geometriler |
| Kontrollü negatif alan | Anlamlı, ölçülü hareket |
| Uzun ömürlü, profesyonel kompozisyon | Ayırt edilebilir marka karakteri |

Sade ama kimliksiz, gösterişli ama işlevsiz tasarım yapılmaz. Kullanıcı ilk bakışta güven, düzen ve kontrol duygusu almalıdır. Önce müşterinin ihtiyacı ve çözümü, sonra teknolojik özellikler anlatılır.

### 1.1 Marka mimarisi

- Ana marka: **Dijitai**. Ana web adresi: `dijitai.tr`.
- Mevcut ana marka giriş alanları: `/panel` (müşteri portalı), `/yonetim` (yönetim). Projelerde gerçek URL ve erişim yapılandırması doğrulanır.
- Ürün adlandırma biçimi: `Dijitai | Ürün Adı`. Ayırıcı ince ve mor; metinlerde normal `|` karakteri.
- Örnekler: `Dijitai | Asistan`, `Dijitai | Muhasebe`, `Dijitai | Milla`, `Dijitai | Finans Kontrol Merkezi`. Kidipa'nın mevcut onaylı ürün adı ve özel logo düzeni korunur.
- Ürün adı, logo, giriş sayfası, sayfa başlığı ve kullanıcıya görünen metinlerde tutarlı kullanılır. Teknik depo veya servis adları ticari ürün adının yerine geçmez.
- Asistan'ın eski ticari adları (Instagram Asistan, Instagram & Rezervasyon, Ürün 1 vb.) özellik açıklaması dışında kullanılmaz.

## 2. Logo kullanım kuralları

- Orijinal Dijitai wordmark esas alınır. `dijit` lacivert ve güvenilir; `ai` mor, daha karakteristik ve yenilikçi. `i` ve `j` noktalarının mor olması ve harflerin okunurluğu korunur.
- Logo geometrisi, harf aralıkları, oranları, nokta biçimi ve özgün tipografik karakteri yeniden çizilmez veya değiştirilmez. Özellikle son `i` harfi bozulmaz.
- Onaylanmış orijinal SVG veya vektör PDF kullanılır. Font ile yeniden yazılmış taklit logo üretilmez. Kaynak bulunamazsa eksik varlık olarak raporlanır; geçici metin markası gerçek logo gibi sunulmaz.
- Açık ve koyu zemin için yalnız onaylı logo varyantları kullanılır. Rastgele recolor, gölge, kontur, neon, glow, 3B veya gradyan uygulanmaz.
- Bağımsız sembol gerekiyorsa yalnız mevcut onaylı sembol/monogram kullanılır. Yeni robot, devre, AI beyni veya hazır teknoloji ikonu ana logo yerine geçmez.
- Önerilen koruma alanı: logonun küçük harf yüksekliğinin en az yarısı; gerçek logo kılavuzu varsa o uygulanır. Küçük boyutta okunmuyorsa onaylı kompakt varyant seçilir.
- Ürün kimlikleri ana markanın geometrisini değiştirmeden ürün adı veya onaylı aksanla ayrışır.

## 3. Renk sistemi

### 3.1 Marka paleti (önceki belgelerde yer alan referanslar)

| Token | HEX | Kullanım |
|---|---|---|
| `brand.navy` | `#15182F` | Ana koyu zemin, navigasyon, güçlü başlık |
| `brand.navySecondary` | `#27345A` | İkincil lacivert yüzey |
| `brand.purple` | `#7044D7` | Ana eylem, marka vurgusu, aktif durum |
| `brand.purpleLight` | `#A379EF` | Koyu zeminde vurgu, dekoratif detay |
| `brand.purpleSoft` | `#F1ECFD` | Seçili alan, hafif mor arka plan |
| `neutral.canvas` | `#F6F5FA` | Açık çalışma alanı |
| `neutral.textMuted` | `#5D6173` | İkincil metin |
| `neutral.border` | `#E4E3EE` | Ayırıcı, kart çizgisi |

İlk beş renk Kasım kurumsal kimlik çalışmasından, son üç destekleyici renk Asistan görsel kimliğinden alınmıştır. Ana sitedeki kesinleşmiş tokenlar farklıysa kaynakla doğrulanarak ortak sistemde çözülür.

### 3.2 Semantik renkler (V1.0 önerisi)

| Durum | Açık temada metin/ikon | Hafif yüzey | Koyu temada metin/ikon |
|---|---|---|---|
| Başarı | `#166534` | `#DCFCE7` | `#86EFAC` |
| Uyarı | `#92400E` | `#FEF3C7` | `#FCD34D` |
| Hata / kritik | `#B91C1C` | `#FEE2E2` | `#FCA5A5` |
| Bilgi | `#1D4ED8` | `#DBEAFE` | `#93C5FD` |
| Nötr / pasif | `#5D6173` | `#F6F5FA` | `#A9AEC6` |

Durum yalnız renkle anlatılmaz; gerektiğinde metin ve ikon da kullanılır. Mor marka rengidir; her operasyon durumunun rengi değildir. Finans ekranlarında yeşil/kırmızı yalnız gerçek finansal anlam taşıyan değerlerde kullanılmalıdır; her pozitif sayı başarı, her gider hata değildir.

### 3.3 Tema tokenları (V1.0 önerisi)

Aşağıdaki CSS, mevcut tasarım sistemi incelendikten sonra merkezi tema dosyasına uyarlanacak referans uygulamadır. Bileşen içinde sabit HEX renkler yerine anlamsal tokenlar kullanılır.

```css
:root {
  --brand-navy: #15182F;
  --brand-navy-secondary: #27345A;
  --brand-purple: #7044D7;
  --brand-purple-light: #A379EF;
  --brand-purple-soft: #F1ECFD;
  --canvas: #F6F5FA;
  --surface: #FFFFFF;
  --surface-subtle: #F6F5FA;
  --text: #15182F;
  --text-muted: #5D6173;
  --border: #E4E3EE;
  --border-strong: #85899C;
  --primary: #7044D7;
  --primary-hover: #6034C0;
  --on-primary: #FFFFFF;
  --selected-bg: #F1ECFD;
  --selected-text: #7044D7;
  --focus: #7044D7;
  --nav-bg: #15182F;
  --nav-text: #F6F5FA;
  --nav-muted: #B9BDD2;
  --nav-active-bg: #27345A;
  --nav-active-indicator: #A379EF;
  --success: #166534;
  --success-bg: #DCFCE7;
  --warning: #92400E;
  --warning-bg: #FEF3C7;
  --danger: #B91C1C;
  --danger-bg: #FEE2E2;
  --info: #1D4ED8;
  --info-bg: #DBEAFE;
  --font-heading: 'Manrope', system-ui, sans-serif;
  --font-body: 'Inter', system-ui, sans-serif;
  color-scheme: light;
}

[data-theme='dark'] {
  --canvas: #111326;
  --surface: #1B2038;
  --surface-subtle: #222944;
  --text: #F6F5FA;
  --text-muted: #B9BDD2;
  --border: #353D58;
  --border-strong: #858DA8;
  --primary: #A379EF;
  --primary-hover: #B998F5;
  --on-primary: #15182F;
  --selected-bg: #30264D;
  --selected-text: #D4BFFF;
  --focus: #A379EF;
  --nav-bg: #15182F;
  --nav-text: #F6F5FA;
  --nav-muted: #B9BDD2;
  --nav-active-bg: #27345A;
  --nav-active-indicator: #A379EF;
  --success: #86EFAC;
  --success-bg: #15372A;
  --warning: #FCD34D;
  --warning-bg: #3B2E19;
  --danger: #FCA5A5;
  --danger-bg: #43252D;
  --info: #93C5FD;
  --info-bg: #1D304F;
  color-scheme: dark;
}
```

- Varsayılan tema ürünün onaylanmış tercihini takip eder; yeni kurumsal paneller için açık tema önerilir. Açık/koyu/sistem seçeneği ve kalıcı tercih sunulur.
- Koyu tema açık temanın mekanik renk tersine çevrilmesi değildir. Kart, çizgi, hover, disabled, grafik, modal ve form alanları tek tek test edilir.
- Metin kontrastı normal metinde en az 4.5:1, büyük metinde en az 3:1; gerekli bileşen sınırları ve odak göstergelerinde en az 3:1 hedeflenir. Uygulama üzerinde gerçek renk kombinasyonları doğrulanır; bu token listesi erişilebilirlik sertifikası değildir.

## 4. Tipografi

Ana yazı aileleri: **Manrope** (başlık ve marka iletişimi), **Inter** (gövde, tablo, form, arayüz). Logo kendi özgün vektör tipografisine sahiptir.

| Kullanım | Font | Boyut / satır yüksekliği | Ağırlık |
|---|---|---|---|
| Pazarlama hero | Manrope | 40–56 / 1.15 | 800 |
| Sayfa başlığı | Manrope | 28 / 36 px | 700–800 |
| Bölüm başlığı | Manrope | 20 / 28 px | 700 |
| Kart başlığı | Manrope | 16 / 24 px | 600–700 |
| Gövde | Inter | 14–16 / 22–24 px | 400 |
| Form etiketi / tablo | Inter | 14 / 20 px | 400–600 |
| Yardımcı metin | Inter | 12–13 / 18 px | 400–500 |
| KPI sayısı | Inter veya Manrope | 28–36 / 1.2 | 600–700 |

Tablodaki ölçüler yeni UI uygulama varsayımlarıdır. Reklam videosu, baskı ve büyük ekranlarda ölçek yeniden belirlenir. Video tasarımında önceki Manrope 800 / Inter 400 tercihi korunur.

- Türkçe karakterler (`İ ı Ş ş Ğ ğ Ç ç Ö ö Ü ü`) ve gerçek font ağırlıkları test edilir. Yapay bold kullanılmaz.
- Uzun metin ve tutarlar taşmamalı; kritik veri üç nokta ile gizlenmemelidir.
- Sayısal tablolar sağa hizalı ve mümkünse `font-variant-numeric: tabular-nums` olmalıdır.
- Türkçe yerel gösterim: `1.250.000,00 TL`, `12.12.2026`, `14:30`; finans verisinin gerçek para birimi korunur. Format yuvarlama işlemi kaynak veriyi değiştirmez.
- Font dosyaları lisanslarıyla, mümkünse yerel ve optimize edilmiş biçimde kullanılır; sistem fontu fallback tanımlanır.

## 5. Ölçüler ve yerleşim (V1.0 önerisi)

| Token grubu | Değerler |
|---|---|
| Spacing | 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 px |
| Radius | 6 px küçük kontrol, 8 px input/button, 12 px kart, 16 px modal |
| Form kontrolü | 40–44 px masaüstü; mobil ana kontroller en az 44 px hedef |
| Sidebar | 248 px normal, gerekirse 72 px kompakt |
| Üst bar | 60–64 px |
| İçerik boşluğu | 24–32 px masaüstü; 16 px mobil |
| Kart boşluğu | 16–24 px |
| İkon | 16 / 20 / 24 px |

Kartlar beyaz veya tema yüzeyi, ince sınır ve ölçülü köşe yuvarlaklığıyla tasarlanır. Gereksiz büyük yuvarlak köşeler, kalın gölgeler ve iç içe kartlar kullanılmaz. Gölge ağırlıklı olarak katmanlı yüzeyler, dropdown ve modal için kullanılır.

Ekran hiyerarşisi: başlık ve bağlam → ana eylem → gerekli özet → iş yapılacak alan → detaylar. Her ekranın bir baskın görevi bulunmalıdır. Bilgi yoğun tablolara yeterli alan bırakılır; bütün ekran zorunlu olarak kartlara bölünmez.

## 6. Navigasyon ve uygulama kabuğu

### Masaüstü

- Üstte orijinal logo ve ürün adı; lacivert sidebar, gruplanmış menüler, tutarlı ikonlar.
- Aktif menü hafif yüzey ve mor gösterge ile belirginleşir. Etiket görünür; ikon tek başına karmaşık işlevi anlatmak zorunda kalmaz.
- Şirket/şube seçici yalnız çoklu şirket/şube kapsamı olan ürünlerde gösterilir. Mevcut çalışma bağlamı her zaman anlaşılır olmalıdır.
- Üst bar: gerektiğinde arama, bağlam seçimi, bildirim, tema ve profil. Kullanıcıya ilgisiz global uyarı gösterilmez.
- Breadcrumb yalnız gerçekten çok katmanlı ekranlarda; geri dönme ve filtreleri koruma işlevi sağlanır.

### Mobil ve tablet

- Masaüstü panelini küçültmek yerine göreve uygun mobil düzen oluşturulur.
- Asistan'daki onaylanmış yatay mobil navigasyon yaklaşımı, az sayıda ana görev olan ürünlerde korunabilir. Çok modüllü ürünlerde drawer veya uygun mobil menü kullanılır.
- Mesaj kutusunda mobilde liste ve sohbet ayrı görünümler olabilir; masa planı gibi dokunmatik görevlerde hedefler yeterince büyütülür.
- Önerilen kontrol genişlikleri: 360, 390, 768, 1024, 1440 px. Breakpoint başlangıçları: 640 / 768 / 1024 / 1280 px; gerçek içerik kırılmasına göre düzenlenir.
- Tablo mobilde öncelikli kolonlar, satır detay görünümü veya kontrollü yatay kaydırma ile sunulur. Kritik bilgi yok edilmez. Sayfanın kendisinde yatay taşma olmaz.
- Sabit alt eylemler içerik, klavye veya güvenli ekran alanını kapatmaz. Hover olmadan bütün temel işlevler yapılabilir.

## 7. Ortak bileşen standardı

| Bileşen | Uygulama kuralı |
|---|---|
| Primary button | Mor; görevdeki ana eylem. Açıklayıcı fiil: `Sipariş oluştur`, `Kaydet` |
| Secondary button | Nötr yüzey/çizgi; ikincil işlev |
| Destructive action | Kritik işlemlerde açık sonuç metni ve uygun onay; kırmızı yalnız anlamlı kullanımda |
| Input / select | Kalıcı etiket, gerekli alan bilgisi, hata açıklaması; placeholder etiket değildir |
| Search | Doğal iş dili, isim/model/renk gibi tanınabilir alanlar; uygun eşleşme önerileri |
| Card | Bir iş veya veri grubu; açık başlık ve sade içerik |
| KPI | Etiket, gerçek değer, dönem ve gerektiğinde karşılaştırma; detay erişimi |
| Table | Arama, filtre, sıralama, sayfalama gerektiğinde; anlamlı başlıklar, hizalı rakamlar |
| Badge | Sadece anlamlı durum veya kategori; yazı okunur; renk tek gösterge değildir |
| Modal | Kısa ve odaklı karar; klavye/odak yönetimi; uzun iş akışı için ayrı sayfa |
| Drawer | Hızlı detay veya yardımcı işlem; ana liste bağlamı korunur |
| Toast | Kısa işlem geri bildirimi; kritik hata sadece geçici toast olarak gösterilmez |
| Empty state | Neden boş olduğunu ve sonraki uygun adımı açıklar |
| Skeleton/loading | Yerleşim korunur; veri yokluğu ile yüklenme ayrılır |
| Error/retry | Açık Türkçe mesaj, güvenli tekrar deneme, mümkünse form verisini koruma |
| Icon | Tek çizgisel ikon ailesi (öneri: Lucide), tutarlı stroke; dekoratif ikonlar sınırlı |

Her etkileşimli bileşenin default, hover (uygun cihazlarda), focus-visible, active, disabled, loading ve error durumları tasarlanır. Seçili durum ve disabled aynı görünmemelidir. İkon-only eylemlerde erişilebilir ad ve uygun açıklama sağlanır.

## 8. Dijitai UX Standardı

**Amaç özellikleri azaltmak değil, kullanıcıya gereksiz zihinsel yük oluşturmadan bütün gücü sunmaktır.**

1. **Görev odaklı tasarım:** Ekran veri tabanının yapısına göre değil kullanıcının yaptığı işe göre oluşturulur.
2. **Bilişsel yükü azalt:** Gereksiz metin, sayı, ayar ve seçenekler ilk görünümde bulunmaz.
3. **Kademeli gösterim:** Temel işlemler önde, gelişmiş seçenekler ihtiyaç halinde açılır. Kritik sonuç ve güvenlik uyarısı gizlenmez.
4. **Hatırlamak yerine tanıma:** Kullanıcıdan PO numarası, teknik kod veya hesap kodu ezberlemesi beklenmez. İsim, renk, model, şirket ve bağlama göre aranabilir seçimler sağlanır.
5. **Akıllı varsayımlar:** Geçerli bağlamdan güvenli öneriler üret; kullanıcı bunları görebilmeli ve değiştirebilmelidir. Belirsiz eşleşmeyi otomatik kesin karar gibi sunma.
6. **Hata önleme:** Geçersiz işlem, mükerrer kayıt, yanlış kapsam ve veri kaybı işlem öncesinde kontrol edilir. Sunucu tarafı doğrulama korunur.
7. **Durum şeffaflığı:** Kullanıcı neyin kaydedildiğini, beklediğini, onaylandığını veya başarısız olduğunu bilir.
8. **En kısa güvenli akış:** Adımlar gereksiz çoğaltılmaz; doğruluk, yetki ve veri bütünlüğü hızdan önce gelir.
9. **Bağlamı koru:** Liste filtreleri, arama, sayfalama, uygun form taslağı ve geri dönme davranışı korunur. Hassas veri güvenli olmayan istemci depolamasına yazılmaz.
10. **Yardım doğru yerde:** Teknik terimler gerektiğinde kısa bağlamsal açıklama ile verilir. Her yere tooltip eklenmez.

### Örnek uygulamalar

- Milla: Kumaş tahsisinde renk ve kumaş türüne göre eşleşen siparişler önerilir; gramaj ve ihtiyaç verileri ile hesaplanan miktar gösterilir; kullanıcı PO numarası ezberlemek zorunda kalmaz. Belirsizlik, stok yetersizliği ve onay koşulları açıkça gösterilir.
- Muhasebe: Cari ve hesap kodu önerilebilir; kullanıcı doğru belgeyi ve dayanağı görebilmeli, yetkili kişi onaylamalıdır. Orijinal belge ve denetim izi korunur.
- Asistan: Mesaj ve rezervasyon işi tek bağlamda erişilebilir olur; insan devraldığında AI durumunun değiştiği net görünür.
- Finans: Özet kartları ve ilgili işlemlere iniş (yetki dahilinde), dönem ve şirket filtreleri korunur. Yönetici istatistik rolü gereksiz operasyonel menülerle karşılaşmaz.

### Kullanıcıya gösterilecek dil

| Kaçınılacak | Tercih edilecek |
|---|---|
| `Entity create failed` | `Kayıt oluşturulamadı. Bilgileri kontrol edip tekrar deneyin.` |
| `PO ID giriniz` | `Sipariş veya model arayın` |
| `AI confidence 0.82` | `Önerilen eşleşme — kontrol edin` (gerekiyorsa detayda güven göstergesi) |
| `Submit` | `Kaydet`, `Onayla`, `Gönder` (gerçek işleme göre) |
| `İşlem başarılı` | `Fatura kaydedildi` (gerçek sonucu belirt) |

Metin kısa, Türkçe ve eylem odaklıdır. Kullanıcıya veritabanı hatası, stack trace, API anahtarı veya hassas teknik ayrıntı gösterilmez.

## 9. Dashboard, veri ve grafikler

- Genel bakış gerçek sistem verilerinden hesaplanır. Sahte KPI, göstermelik grafik, kurgusal canlı veri veya uydurma başarı oranı bulunmaz. Demo verisi açıkça etiketlenir.
- En kritik 3–5 gösterge önce; diğer göstergeler önem sırasına göre. Sayıların açıklaması, dönemi ve gerektiğinde veri güncelleme zamanı görünürdür.
- Grafik seçimi anlamdan gelir: zaman trendi çizgi, kategori karşılaştırması çubuk, az sayıda parça-bütün ilişkisi gerektiğinde halka. Dekoratif 3B grafik yoktur.
- Marka moru temel veri serisi olabilir. Karşılaştırmalar için farklı renk, çizgi biçimi veya etiket kullanılır. Grafik açıklaması ve tablo/alternatif erişim sunulur.
- 0, veri yok, hesaplanamadı, yükleniyor ve yetkisiz durumlar birbirinden ayrılır. Tahmini veya gecikmiş veri açıkça belirtilir.
- Filtre kapsamı, para birimi, tarih aralığı ve toplam hesaplama yöntemi anlaşılır olmalıdır.
- Yetki dahilinde KPI veya grafik ilgili detaya götürebilir; salt istatistik yetkisi olan kullanıcıya gizli operasyonel veri açılmaz.

## 10. Ürün bazında uygulama

| Ürün / alan | Ortak marka | Özel uygulama |
|---|---|---|
| Ana site / Portal / Yönetim | Lacivert + mor, orijinal logo, Manrope/Inter | Kurumsal webde fayda odaklı anlatım; yönetimde modül grupları |
| Asistan | Ana referans kimlik | Mesaj, rezervasyon, masa planı; mobilde görev odaklı düzen |
| Muhasebe | Ana marka paleti | Belge önizleme, onay, hesap/kayıt doğruluğu, veri yoğun tablo |
| Milla | Lacivert + mor korunur | Milla yazısı ve seçilmiş üretim vurgularında turuncu. `#F58220` önceki geçici referanstır; kesin ton mevcut kaynaktan doğrulanır. |
| Finans Kontrol Merkezi | Açık çalışma alanı, lacivert navigasyon, mor vurgu | Büyük okunur finans rakamları, şirket/şube bağlamı, kontrollü yeşil/kırmızı, patronlara salt istatistik özeti |
| Kidipa | Ana logo ve özgün renk geometrisi korunur | Onaylı Soft Discovery / Adaptive Design System; çocuk, veli ve Studio arayüzleri ayrışır. |

### Kidipa istisnası

Kidipa'nın çocuk arayüzü kurumsal yetişkin paneline dönüştürülmez. Quicksand / Nunito / Lexend / Inter temelli kendi onaylı hibrit tipografisi, dokunma alanları, oyunlaştırma, yaşa uygun renk/ölçü ve Nunu öğretmen karakteri korunur. Çocuk güvenliği, erişilebilirlik ve yaşa uygun geri bildirim ürün standardıdır. `DIJITAI-KIDIPA-MASTER-UI-UX-V1.0.md` ürün özelinde birincil referanstır.

### Finans ve yönetim yetkileri

Görünüm rol bazlıdır; fakat menüyü gizlemek tek başına güvenlik değildir. API, sunucu ve veri sorgularında kullanıcı kapsamı doğrulanır. Patronların yalnız istatistik görmesi kararı Finans ürününe özgüdür; diğer ürünlerin onaylı yetki modeli değiştirilmez.

## 11. Kurumsal web ve reklam görsel dili

- Kurumsal webde önce problem, müşteri faydası ve gerçek çözüm; sonra özellikler ve teknik altyapı. Açık ve doğru CTA; sunulmayan ücretsiz deneme, entegrasyon veya başarı vaadi yoktur.
- Koyu lacivert ve açık nötr yüzeyler, mor bağlantı detayları, büyük negatif alan, geometrik başlık ve gerçek ürün ekranları kullanılır.
- Asistan reklamlarında ince mor bağlantı çizgisi görsel imza olarak kullanılabilir; UI işlevi olmayan editoryal işaret gerçek sistem özelliği gibi gösterilmez.
- Neon, glow, mor-mavi stok gradyan, cam efekti, aşırı parçacık, hazır AI robot/devre/beyin, sahte dashboard ve gereksiz 3B cihaz görselleri kullanılmaz.
- Fotoğraf/video gerçek ürün kullanımını veya açıkça tanımlanan temsili kurguyu anlatır. Gerçek müşteri verisi ve gizli bilgiler pazarlama materyaline girmez.
- Sosyal medya oranı, güvenli metin alanı ve tipografi ilgili kanalın gereksinimine göre kontrol edilir; reklam video ölçüleri uygulama UI ölçüsü olarak kullanılmaz.

## 12. Hareket, erişilebilirlik ve performans

- Hareket yalnız durum değişimini, geçişi veya kullanıcı odağını açıklamak için kullanılır. Önerilen süre 120–200 ms; modal/geçiş 180–250 ms.
- `prefers-reduced-motion` dikkate alınır; zorunlu olmayan hareket azaltılır. Animasyon hiçbir temel işlemin önkoşulu olmaz.
- WCAG 2.2 AA hedeflenir: klavye erişimi, focus-visible, anlamlı etiket, ekran okuyucu, form hatası ilişkisi, renk kontrastı, 200% zoom ve yeniden akış testleri.
- Mobil ana dokunma hedeflerinde 44×44 px tasarım hedefi; erişilebilirlik standardının uygulanabilir minimumları da doğrulanır.
- Ortak bileşenler, optimize SVG, uygun font yükleme, gerektiğinde lazy loading ve veri yoğun listelerde sayfalama/virtualization tercih edilir. Kritik ekranlar dekoratif JS veya animasyonla yavaşlatılmaz.
- Yüklenme ve istek hataları görünür; çift tıklama mükerrer finans/sipariş işlemi oluşturmamalıdır. UI kilidi tek başına yeterli değildir; sunucu düzeyinde uygun idempotency ve doğrulama gerekir.

## 13. Teknik tasarım sistemi organizasyonu

Mevcut framework ve depo yapısına uyarlanacak öneri; sırf bu yapıya geçmek için çalışan sistemi baştan yazma.

```text
CLAUDE.md
AGENTS.md                         # Kullanılıyorsa
assets/
  brand/                         # Orijinal onaylı logo varyantları
  reference/                     # Onaylı tasarım referansları
  fonts/                         # Lisanslı varlıklar, gerekiyorsa
src/
  styles/
    tokens.css                   # Marka, tema, spacing, radius
    globals.css
  components/
    ui/                          # Button, Input, Dialog, Table, Badge...
    layout/                      # AppShell, Sidebar, Header, MobileNav...
    feedback/                    # Loading, Empty, Error, Toast...
    data-display/                # KPI, chart, detail panel...
  features/                      # Ürüne özgü iş akışları
  config/                        # Ürün aksanı ve izin bazlı menü tanımları
  i18n/                          # Kullanıcı metinleri ve yerel formatlar
  tests/                         # Bileşen ve akış testleri
docs/
  DIJITAI-KURUMSAL-TASARIM-STANDARDI-V1.0.md
  UX_STANDARD.md                 # Varsa mevcut standart korunur
  UX_CHECKLIST.md
```

- Tek token kaynağı; gerekirse Tailwind veya mevcut UI kütüphanesine CSS değişkenleri bağlanır. Marka renkleri her bileşende tekrar yazılmaz.
- Ürün aksanları ortak tokenların kontrollü türevleri olur; ana marka tokenlarını değiştirmez.
- Aynı bileşenin farklı kopyalarını üretmeden mevcut ortak bileşeni geliştir. Ürünler ayrı depolardaysa sözleşme ve sürüm uyumunu belgele; zorunlu monorepo dönüşümü yapma.
- UI işi API kontratını, veri modelini ve mevcut yetki sistemini habersizce değiştirmez. Zorunlu değişiklikler ayrı planlanır.
- Tema tercihi ve kullanıcı bağlamı uygun güvenli depolama ile korunur. Hassas veri, erişim tokenı veya finans/muhasebe kaydı gelişi güzel localStorage'a yazılmaz.

## 14. Tasarım kabul kriterleri

Her yeni ekran veya tasarım revizyonunda aşağıdaki listeyi denetle. Uygulanamayan maddeyi gerekçesiyle raporla; test edilmemiş maddeyi geçmiş olarak işaretleme.

### Marka ve görsel kalite

- [ ] Orijinal logo kullanıldı; i/j noktaları, geometri ve ürün adı doğru.
- [ ] Renkler ortak tokenlardan geliyor; ürün aksanı onaylı kapsamda.
- [ ] Manrope/Inter veya onaylı ürün fontları, Türkçe karakterler ve okunaklı ölçek doğru.
- [ ] Boşluk, çizgi, köşe, ikon ve bileşenler tutarlı.
- [ ] Açık/koyu tema ve temel görsel durumlar kontrol edildi.

### Kullanılabilirlik

- [ ] Ekranın temel amacı ve ana eylemi ilk bakışta anlaşılır.
- [ ] Kullanıcıdan gereksiz teknik numara/kod hatırlaması beklenmiyor.
- [ ] Güvenli akıllı öneriler ve anlaşılır geri bildirim bulunuyor.
- [ ] Filtre, geri dönüş, form hatası ve gerekli bağlam korunuyor.
- [ ] Loading, empty, error, no-permission ve başarı durumları doğru ayrılıyor.
- [ ] Formlar etiketli; yanlış/mükerrer işlem ve veri kaybı önleniyor.

### Responsive, erişilebilirlik, güvenlik

- [ ] 360 / 390 / 768 / 1024 / 1440 px veya gerçek hedef cihazlarda görsel kontrol yapıldı.
- [ ] Yatay taşma yok; tablolar, modal, menü ve formlar mobilde işlevsel.
- [ ] Klavye, odak, kontrast, ekran okuyucu etiketleri ve zoom kontrol edildi.
- [ ] Yetkiler hem UI hem sunucu tarafında doğru; şirket/şube veri sızıntısı yok.
- [ ] Gerçek değer ve durumlar gösteriliyor; demo veri açıkça ayrıldı.
- [ ] Mevcut iş akışları, veri bütünlüğü ve API sözleşmeleri korunuyor.
- [ ] Gerekli birim/bileşen/E2E testleri çalıştırıldı, sonuçlar raporlandı.

## 15. Claude Code için bağlayıcı uygulama talimatı

Bu bölümü projenin mevcut `CLAUDE.md` dosyasına ekleyerek standardı kalıcı hale getir. Mevcut proje talimatlarının üzerine yazma; çelişki varsa raporla.

```markdown
## Dijitai Kurumsal Tasarım ve UX Sözleşmesi

Bu projede `docs/DIJITAI-KURUMSAL-TASARIM-STANDARDI-V1.0.md`
kurumsal tasarım ve kullanıcı deneyimi için zorunlu referanstır.
Varsa ürünün onaylanmış özel tasarım standardını da oku.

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
```

### Mevcut projeye ilk entegrasyon için komut

```text
Dijitai Kurumsal Tasarım Standardı V1.0 dosyasını oku.
Önce mevcut projenin tasarım kaynaklarını ve onaylanmış logo varlıklarını incele.
Tasarım tokenları, fontlar, navigasyon, ortak bileşenler, açık/koyu tema,
responsive davranış ve temel kullanıcı akışları için uyum denetimi yap.
Mevcut ana Dijitai/Asistan referansıyla farklılıkları ve ürün istisnalarını belirt.
Çalışan özellikleri, yetkileri ve veri yapısını koruyarak aşamalı geliştirme planı çıkar.
Eksik kaynakları raporla; logo veya kesin marka değerlerini uydurma.
Bu belgeyi docs altında konumlandır ve mevcut CLAUDE.md dosyasına bağlayıcı
referansı ekle. Mevcut proje talimatlarını koru. Onaylanmış uygulama kapsamı
dışına çıkma ve kendiliğinden canlıya yayın yapma.
```

## 16. Kaynaklar ve sürüm notu

Derlemede kullanılan önceki proje görüşmeleri ve erişilebilen belgeler:

- 16 Kasım 2026 — Dijitai ana marka / Asistan kurumsal yönü; `Yapıştırılan metin(20261116-104205).txt`.
- 17 Kasım 2026 — Asistan onaylı uygulama dili: lacivert sidebar, Manrope/Inter, beyaz kartlar, mobil navigasyon.
- 20 Kasım 2026 — Dijitai Premium Yönetim Paneli v1 tasarım yaklaşımı.
- 30 Kasım 2026 — `DIJITAI_ASISTAN_REKLAM_KURGUSU_V3.md`: genişletilmiş görsel palet, orijinal logo geometrisi, marka çizgisi ve görsel yasaklar.
- 3 Aralık 2026 — Milla: Asistan kimliğinin korunması ve turuncu ürün aksanı.
- 8 Aralık 2026 — `DIJITAI-KIDIPA-MASTER-UI-UX-V1.0.md` kararları: ürün özelinde Soft Discovery / Adaptive Design System.
- 10 Aralık 2026 — Dijitai UX Standard v1.0 kararları: kapsamlı yazılım, sade kullanıcı deneyimi.
- 12 Aralık 2026 — Finans Kontrol Merkezi: kurumsal UI, büyük finansal göstergeler ve salt istatistik rolü.

**Doğrulama sınırı:** Önceki sohbet ve belge referansları incelenmiştir; canlı Dijitai arayüzleri, kaynak depoları ve orijinal SVG dosyası bu derleme sırasında doğrudan incelenmemiştir. HEX referanslarının kaynak projede uygulanmış son değerleri, logo varlıkları ve V1.0 öneri ölçülerinin gerçek ekran uyumu geliştirici tarafından doğrulanmalıdır. Bu belge yeni uygulama standardını tanımlar; doğrulanmamış geçmiş onay iddiası taşımaz.

**Sürüm yönetimi:** Marka temelindeki değişiklikler kullanıcı onayı ile; bileşen/token genişletmeleri merkezi tasarım standardına işlenerek yapılır. Değişiklik tarihi, gerekçe, etkilenen ürünler ve varsa geçiş notu kaydedilir.
