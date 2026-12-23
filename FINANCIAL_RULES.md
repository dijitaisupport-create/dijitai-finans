# Finansal kurallar ve gösterge tanımları

Tüm ekranlar (Grup Finans Paneli, Patron Özeti, aylık karşılaştırma, kaynak kayıtları) aynı hesaplama motorunu kullanır:
`packages/core/src/metrics.ts` (formüller) ve `apps/api/src/reports/report.service.ts` (veri toplama). Rakamlar
yönetimseldir; yasal konsolidasyon veya resmî mali tablo değildir.

## 1. Temel kurallar

- **Para:** kesin ondalık (`decimal.js`, veritabanında `DECIMAL(18,2)`); kayan nokta kullanılmaz. Biçim `tr-TR`, para birimi TRY. Para birimi farklı hesaplar doğrulanmış kur olmadan tek toplamda birleştirilmez (hesap ile yevmiye para birimi uyuşmazsa kayıt reddedilir).
- **Dengeli kayıt:** her yevmiye her işletme için borç = alacak (satırda + borç, − alacak). Veritabanında ertelenmiş tetikleyiciyle zorlanır.
- **Değişmezlik:** kesinleşen yevmiye ve satırı güncellenmez/silinmez; düzeltme ters kayıt + gerekçe ile yapılır. Kilitli döneme satır yazılamaz.
- **Tekrar denemeye dayanıklılık:** her kayıt bir idempotency anahtarı taşır; aynı anahtar ikinci kayıt üretmez.
- **Tarihler:** saat dilimi `Europe/Istanbul`. Gelir/gider dönemi *ekonomik olay tarihine* (satış, tahakkuk, maliyet tarihi), nakit göstergeleri *kasa/banka satırı tarihine* göre alınır. Ödeme tarihi gelir dönemini belirlemez.
- **Vergi:** pilot tutarlar vergi hariç girilir; vergi dahil ve hariç tutar aynı ölçüde karıştırılmaz.
- **Eksik veri sıfırla doldurulmaz.** Kaynak eksikse gösterge "geçici" veya "eksik" olarak işaretlenir ve eksik kaynak adı gösterilir.
- **Yüzde:** önceki değer 0 ise yüzde üretilmez (`—`). Ölçülebilir payda olmadan güven yüzdesi gösterilmez.

## 2. Hesap türleri (defter)

| Tür | Anlam |
|---|---|
| CASH, BANK | Kasa ve banka (kullanılabilir / kullanılamaz bayrağı hesapta) |
| POS_PENDING | Bankaya geçmemiş kart satışı |
| BLOCKED | Bloke tutar |
| RECEIVABLE / PAYABLE | Alacak / borç (cari, kira alacağı, tahakkuk eden gider) |
| INTERCO | Grup içi işletmeler arası bağlı kayıt |
| LOAN, ADVANCE | Kredi anaparası, avans (faaliyet sonucuna girmez) |
| OPENING_EQUITY | Açılış karşı hesabı (açılış bakiyesi gelir değildir) |
| REVENUE, CONTRA_REVENUE | Brüt gelir, iade ve indirim |
| COGS | Satılan ürün/hizmet maliyeti |
| OPEX | Faaliyet giderleri (POS komisyonu, kasa sayım farkı dahil) |
| VAT | Yönetimsel KDV izleme satırı (e-Faturadan). Gelir, gider, sonuç ve nakit göstergelerine girmez; vergi beyanı değildir |

## 3. Göstergeler

Ortak: **kapsam** = kullanıcının yetki kapsamı ∩ seçilen işletme/şube/faaliyet filtresi (sunucuda uygulanır). **Güncellik** = her işletmenin veri kaynağı için `data_source.coveredThrough` (son başarılı güncellemenin kapsadığı gün).

| Gösterge | Formül | Ölçü | Tarih alanı | Eksik veri davranışı |
|---|---|---|---|---|
| Brüt gelir | −Σ REVENUE | dönem toplamı | satır tarihi (satış/tahakkuk) | — |
| İade ve indirim | Σ CONTRA_REVENUE | dönem toplamı | satır tarihi | — |
| Net faaliyet geliri | brüt gelir − iade/indirim (bir kez) | dönem toplamı | satır tarihi | — |
| SMM (maliyet) | Σ COGS | dönem toplamı | maliyet tarihi | Gelir üreten işletmenin COSTS kaynağı dönem sonunu kapsamıyorsa **geçici** |
| Faaliyet giderleri | Σ OPEX | dönem toplamı | gider/tahakkuk tarihi | — |
| Gider ve maliyet | SMM + faaliyet giderleri | dönem toplamı | — | SMM geçiciyse geçici |
| Yönetimsel faaliyet sonucu | net faaliyet geliri − SMM − faaliyet giderleri | dönem toplamı | — | Maliyet eksikse **kesinleşmez**, eksik kaynak listelenir |
| Dönem sonu kullanılabilir nakit | Σ CASH + Σ BANK (yalnız kullanılabilir hesaplar), dönem sonuna kadar | anlık bakiye | satır tarihi ≤ dönem sonu | BANK kaynağı min(dönem sonu, dün)'ü kapsamıyorsa geçici |
| Bekleyen POS | Σ POS_PENDING | anlık bakiye | ≤ dönem sonu | — |
| Bloke | Σ BLOCKED | anlık bakiye | ≤ dönem sonu | — |
| Toplam alacak | Σ RECEIVABLE | anlık bakiye | ≤ dönem sonu | — |
| Toplam borç | −Σ PAYABLE | anlık bakiye | ≤ dönem sonu | — |
| Tahsilat | kasa/banka artışları; TRANSFER, INTERCO_TRANSFER, OPENING hariç | dönem toplamı | nakit satır tarihi | — |
| Ödeme | kasa/banka azalışları; aynı hariç tutma | dönem toplamı | nakit satır tarihi | — |
| Grup içi net | INTERCO_TRANSFER nakit satırları toplamı (ayrı gösterilir) | dönem toplamı | nakit satır tarihi | İki taraf da kapsamda ise 0 olur |
| Net nakit hareketi | tahsilat − ödeme + grup içi net + iç transfer (0) | dönem toplamı | — | — |

Bakiye göstergelerinde faaliyet filtresi uygulanmaz (nakit faaliyete bölünmez); bu durum ekranda belirtilir.

## 4. Olay → kayıt kuralları

| Olay | Kayıt |
|---|---|
| Nakit satış | CASH + / REVENUE − |
| Kartlı satış | POS_PENDING + / REVENUE − (ödeme yöntemi saklanır) |
| POS banka geçişi | BANK + net, OPEX + komisyon (bir kez), POS_PENDING − brüt. Bekleyenden fazla kapatma reddedilir. İkinci gelir oluşmaz |
| Peşin gider | OPEX + / CASH veya BANK − |
| Tahakkuk eden gider ve ödemesi | OPEX + / PAYABLE −; ödemede PAYABLE + / nakit − |
| Vadeli satış | RECEIVABLE + / REVENUE − (cari zorunlu, vade isteğe bağlı); tahsilatta ikinci gelir oluşmaz |
| Kira tahakkuku | RECEIVABLE + / REVENUE − (sözleşme ve taşınmazla bağlı, dönemsel) |
| Kira tahsilatı (kısmi olabilir) | nakit + / RECEIVABLE − (gelir oluşmaz) |
| Aynı işletmede hesap transferi | iki nakit satırı, zıt işaret; gelir ve sonuç değişmez |
| İşletmeler arası fon transferi | A: INTERCO + / nakit −, B: nakit + / INTERCO −; bağlı kayıt, ayrı taraflar, doğrulama durumu; giren kişi doğrulayamaz |
| Açılış bakiyesi | nakit + / OPENING_EQUITY −; gelir değildir |
| Kasa sayım farkı | fark ≠ 0 ise CASH ± / OPEX ∓; sayım kaydı beklenen ve sayılan tutarı saklar |
| Maaş | yalnız çalışanın bağlı olduğu işletmeden; başka işletmeden ödeme veritabanında reddedilir |
| Stok sevki (aynı işletme) | stok hareketi: kaynak −, hedef +; finansal satır ve gider oluşmaz |
| Kredi anaparası / avans | LOAN / ADVANCE; faaliyet sonucuna otomatik girmez |

## 4a. Cari, borç/alacak ve yaşlandırma

- Cari (müşteri / tedarikçi / ikisi) yalnız RECEIVABLE ve PAYABLE satırlarına bağlanır (veritabanı kısıtı). Müşteri carisi borç satırına, tedarikçi carisi alacak satırına bağlanamaz; pasif cari yeni kayıtta kullanılamaz. Cari silinmez.
- Vergi numarası isteğe bağlıdır, yalnız belgeden girilir (10 hane), denetim kaydına yazılmaz.
- **Toplam alacak / borç** = kapsamdaki RECEIVABLE (borç bakiyesi) / PAYABLE (alacak bakiyesi) satırlarının seçilen tarih itibarıyla toplamı. Anlık bakiyedir. Toplam = carilere dağılan + **cari atanmamış**; cari atanmamış tutar ayrı satırda gösterilir, gizlenmez.
- **Yaşlandırma (FIFO):** cari ve işletme bazında, azaltan hareketler (tahsilat, ödeme, ters kayıt) en eski açık kaleme uygulanır. Kalemin vadesi kayıttaki vade tarihidir; yoksa kayıt tarihi. Kovalar: vadesi gelmemiş, 1–30, 31–60, 61–90, 90+ gün. Farklı işletmelerin kalemleri birbirine mahsup edilmez.
- Açık kalem yokken gelen fazla tutar **avans / fazla ödeme** olarak ayrı tutulur, bakiyeden düşer ve sonraki tahakkuka mahsup edilir.
- Cari atanmamış satırlar işletme bazında tek havuz olarak yaşlandırılır; kimden/kime olduğu bilinmediğinden yaklaşık kabul edilir.
- Patron rolü cari ve borç/alacak ayrıntı uçlarına erişemez; Patron Özeti'nde yalnız toplam borç ve alacak görünür.

## 4b. Gider kalemleri ve masraf kartları

- Gider (OPEX) ve maliyet (COGS) hareketinin kalemi yönetilen listeden seçilir; ad farkı (büyük/küçük harf, boşluk, noktalama) kanonik ada çevrilir, listede olmayan kalem reddedilir. Gider türünde maliyet kalemi, maliyet türünde gider kalemi kullanılamaz. Kalem adı değiştirilmez, pasife alınır. Aktarımda gider olarak işlenen satırın kalemi listede yoksa varsayılan kaleme yazılır.
- **Masraf kartı** düzenli giderin tanımıdır (işletme/şube, kalem, tedarikçi, sıklık 1/2/3/6/12 ay, vade günü 1–28, sabit veya tahmini tutar, başlangıç/bitiş ayı). Kart hiçbir göstergeye gider olarak girmez.
- **Beklenen tutar** = sabit kartta tutar; tahmini kartta girilen tahmin, yoksa önceki son 3 kaydın ortalaması; hiç kayıt yoksa "bilinmiyor". Beklenen tutar tahmindir, gerçekleşmiş gider değildir.
- **Kayıt:** faturanın gerçek tutarıyla; peşin ödendiyse gider + kasa/banka çıkışı, vadeliyse gider + borç (karttaki tedarikçi carisine, vade varsayılan olarak kart vadesi). Bir kartın bir dönemi için yalnız bir geçerli kayıt olur (veritabanı tekilliği); ters kayıttan sonra yeniden girilebilir.
- **Durum:** kaydedildi / vadesi geçti (vade < bugün) / 7 gün içinde / ileride. Fark = gerçekleşen − beklenen; beklenen sıfır veya bilinmiyorsa yüzde üretilmez.

## 4c. e-Fatura (UBL-TR)

- Kaynak: entegratörden (NetteFatura vb.) indirilen resmî UBL-TR XML veya XML'leri içeren ZIP. PDF/HTML görüntü aktarılmaz. Tutarlar belgedeki `LegalMonetaryTotal` alanlarından alınır, satırlardan yeniden hesaplanmaz.
- **Mükerrer:** fatura kimliği ETTN'dir (müşteri bazında tekil). Aynı ETTN ikinci kez havuza girmez; tarih ve tutar benzerliğiyle birleştirme yapılmaz.
- **Onaysız fatura hiçbir göstergeye girmez.** Yükleme yalnız bekleyen kayıt oluşturur.
- **Gelen fatura (alış):** tarih = fatura tarihi (gider dönemi). Gider/maliyet = KDV hariç tutar (`TaxExclusiveAmount`), borç = ödenecek tutar (`PayableAmount`, KDV dahil, tevkifat düşülmüş), aradaki fark VAT satırı. Örnek: 10.000 + KDV 2.000 − tevkifat 1.400 → gider 10.000, VAT 600, borç 10.600. Vade = faturadaki vade (yoksa boş).
- **Giden fatura (satış):** alacak = ödenecek tutar, gelir = KDV hariç tutar, fark VAT. Satış POS/kasa/başka aktarımla zaten gelir yazıldıysa fatura kaydedilmez (yok sayılır); onayda bu ayrıca teyit edilir.
- **Cari:** VKN eşleşmesi, yoksa birebir (normalleştirilmiş) ad. Gerçek kişinin TCKN'si saklanmaz. Yeni cari faturadaki unvan ve VKN ile açılır.
- **Masraf kartına bağlama:** kartın fatura ayındaki dönemi bu kayıtla kapanır; aynı dönem zaten kaydedildiyse reddedilir (ikinci gider yok). Kart gerçekleşen tutarı KDV hariçtir.
- **Desteklenen türler:** SATIS, TEVKIFAT, ISTISNA, IHRACKAYITLI, OZELMATRAH, KONAKLAMAVERGISI, SGK. IADE ve diğer türler otomatik kaydedilmez. TRY dışı para birimi doğrulanmış kur olmadan aktarılmaz.
- **Düzeltme:** kayıt silinmez; geri almada gerekçeli ters kayıt oluşur, fatura bekleyene döner.

## 4d. Kiralar

- **Aldığımız kira:** sözleşme (taşınmaz, kiracı, kiracı carisi, aylık kira KDV hariç, ödeme günü 1–28, başlangıç/bitiş). Ayın kirası tahakkukla gelir olur: tarih ve vade = o ayın ödeme günü (sözleşme ay ortasında başlıyorsa başlangıç günü); kiracı carisine alacak. Bir sözleşmenin bir ayı için tek geçerli tahakkuk (veritabanı tekilliği); ters kayıttan sonra yeniden girilir. Elle hareket girişindeki kira tahakkuku da aynı kurala tabidir.
- **Tahsilat:** kasa/banka girişi + alacağın kapanması, gelir yaratmaz. Hesap sözleşmenin işletmesine ait olmalı. Kısmi tahsilat en eski açık tahakkuka uygulanır (FIFO); fazla tutar sonraki tahakkuktan düşülür.
- **Durum:** tahakkuk edilmedi / tahsilat bekleniyor / kısmi / tahsil edildi; vade geçmiş ve açık kalan tutar “gecikmede”. Açık alacak anlık bakiyedir; tahsil edilen ve tahakkuk dönem toplamıdır. Ters çevrilen kayıtlar ve ters kayıtları hesaba katılmaz.
- Sözleşme kira tutarı değişince yalnız sonraki tahakkuklar etkilenir. Sözleşme silinmez; bitiş tarihi veya pasif. Kira artış/endeks kuralı yok.
- **Ödediğimiz kira:** “İşyeri kirası (ödenen)” kalemli masraf kartları (§4b); aldığımız kirayla karıştırılmaz.

## 4e. Personel ve maaş

- Personel kartı (ad, unvan, işletme, şube, aylık net maaş, giriş/çıkış) kullanıcı hesabı açmaz. İşletme değiştirilemez; başka işletmeye geçişte çıkış + yeni kart.
- Maaş ödemesi: gider “Personel maaşı” (personelin şubesi) + kasa/banka çıkışı; hesap personelin işletmesine ait olmalı (veritabanı tetikleyicisi de korur). Bir personelin bir ayı için tek geçerli ödeme (dönem işaretli); elle girilmiş dönemsiz maaş kayıtları ödeme tarihinin ayına sayılır.
- Maaş tutarları ve ödemeler yalnız bordro izniyle görünür; denetim kaydına maaş tutarı yazılmaz. Patron kişi bazında bilgi göremez. SGK ve işveren maliyeti henüz yok.

- Personel avansı: avans alacağı (ADVANCE) + kasa/banka çıkışı; gider değildir, faaliyet sonucuna girmez. Yalnız personelin işletmesinin hesabından ve bordro izniyle.
- Maaşta avans kesintisi: gider maaş tutarı kadar bir kez yazılır; hesaptan çıkan = maaş − kesinti; kesinti avans alacağını kapatır. Kesinti açık avansı ve maaşı aşamaz.
- Avans iadesi (nakit): kasa/banka girişi, avans alacağı kapanır; gelir değildir, açık avansı aşamaz. Açık avans = ters kaydı olmayan avans, kesinti ve iade satırlarının toplamı.

## 4f. Belgeler ve eksik belge listesi
- Belge (fatura, dekont, sözleşme) tek bir kayda bağlanır: hareket, e-Fatura veya kira sözleşmesi. PDF/JPEG/PNG/WEBP, en fazla 10 MB; tür dosya imzasından denetlenir, uzantıya güvenilmez.
- Belge silinmez; gerekçeyle kaldırılır, indirilemez olur ve denetim kaydında kalır. Aynı dosya (SHA-256) aynı kayda ikinci kez eklenmez.
- Görme, ekleme, indirme ve kaldırma ayrı **Belgeler** izni ister (merkez yöneticisinde varsayılan açık). Maaş kayıtlarının belgeleri ayrıca bordro izni ister. Patron belgelere ve listeye erişemez.
- Eksik belge listesi: seçilen aydaki gider, gider tahakkuku, maliyet, maliyet tahakkuku, ödeme ve veresiye satış kayıtlarından etkin belgesi olmayanlar. Ters kayıtla düzeltilenler ve e-Fatura'dan onaylananlar (fatura zaten kaynakta) sayılmaz. Tutar = kaydın borç satırları toplamı. Liste finansal toplamları değiştirmez.

## 4g. Ay kapanışı kontrol listesi
- Seçilen ay için kapsamdaki her işletmede sayılır: açık inceleme kaydı, belgesi eksik kayıt (§4f), kasa sayımı yapılmamış gün (kasa × aydaki gün, bugüne kadar), ay bitmişse ay sonu sayımı olmayan kasa, ay sonu itibarıyla bankaya geçmemiş POS bakiyesi, vadesi o ayda olup tahakkuk edilmemiş kira, o ay vadesi gelip kaydedilmemiş masraf kartı, ay sonuna kadar düzenlenmiş ve onay bekleyen e-Fatura, ay içindeki doğrulanmamış para transferi, verisi ay sonuna (veya bugüne) ulaşmamış kaynak.
- Liste yalnız sayı ve toplam verir, finansal toplamları değiştirmez ve kilitlemeyi engellemez. Kilit yalnız merkez yöneticisinde ve dönem kapanışı izniyle; kilit ekrandan açılamaz.

## 4h. Nakit tahmini (7/30/90 gün)
- Başlangıç: bugün itibarıyla kapsamdaki kullanılabilir TRY banka + kasa bakiyesi (anlık bakiye). Döviz hesapları doğrulanmış kur olmadan katılmaz ve bildirilir.
- Kesin: kayıtlı vadeli alacak ve borçların cari + işletme bazında FIFO ile kalan açık kalemleri, vade tarihinde (vade yoksa kayıt tarihinde).
- Tahmini: bekleyen POS bakiyesi ertesi gün, komisyon öncesi brüt; ufuktaki ayların tahakkuk edilmemiş kiraları vade gününde (KDV hariç sözleşme tutarı, tahsilattaki KDV dahil değildir); vadesi gelen ve kaydedilmemiş sabit tutarlı masraf kartları; ödenmemiş aylık maaşlar ay sonunda (maaş günü tanımlı değil) ve yalnız bordro izniyle, işletme toplamı olarak.
- Tutarı değişken masraf kartı ve maaş (izin yoksa) tahmine katılmaz, sıfır yazılmaz, "Tahmine katılmayan" olarak bildirilir.
- Vadesi bugünden önce olan açık kalemler projeksiyona katılmaz; "vadesi geçmiş" olarak ayrı gösterilir. En düşük nokta kesin + tahmini günlük kümülatif bakiyedir. Tahmin hiçbir kayıt üretmez.

## 4i. Krediler
- Kredi tanımı merkez yöneticisinde; taksit planı bankanın ödeme planından girilir ve anapara toplamı kredi tutarına eşit olmalıdır. Yalnız TRY.
- Yeni kredi: seçilen banka/kasa hesabına giriş + kredi borcu (LOAN). Gelir değildir, faaliyet sonucuna girmez. Devam eden kredi: kalan anapara açılış kaydı (LOAN ↔ açılış karşılığı); nakit hareketi yoktur.
- Taksit ödemesi: anapara kredi borcunu azaltır (sonuca girmez), faiz "Kredi faizi" faaliyet gideri; hesaptan toplam çıkar. Bir taksit için tek geçerli ödeme (veritabanı tekil indeksi); yanlışsa ters kayıt ve yeniden ödeme. Taksit krediyi kullanan işletmenin hesabından ödenir.
- Kalan anapara = ödenmemiş taksitlerin anapara toplamı (anlık bakiye). Ödenmemiş taksitler nakit tahminine vade tarihinde kesin çıkış olarak, vadesi geçenler kontrol listesine ve ay kapanışına girer.

## 4j. Bütçe
- Hedef işletme + ay + kalem bazındadır: net satış hedefi (REVENUE) ve maliyet/gider kalemleri (COGS/OPEX, kalem adıyla). Bütçe finansal kayıt üretmez; merkez yöneticisi girer, değişiklik denetim kaydına yazılır.
- Gerçekleşen: aynı aydaki defter satırları (tahakkuk esaslı, KDV hariç). Net satış = −(gelir + iade/indirim satırları); gider = kalem adına göre OPEX/COGS satırları. Ödeme tarihine bakılmaz.
- Fark = gerçekleşen − bütçe; gerçekleşme oranı yalnız bütçe > 0 iken. Bütçe girilmemiş kalem "bütçe yok" olur, sıfır sayılmaz; bölümde hiç bütçe yoksa bölüm toplam bütçesi boş, sonuç bütçesi iki bölüm de girilince hesaplanır.
- Önceki aydan kopyalama hedef ayda girilmiş satırları ezmez. Şube kapsamlı kullanıcı işletme bütçesini göremez.

## 4k. Şube kârlılığı ve ortak gider dağıtımı
- Doğrudan sonuç (şube) = şubenin net satışı − maliyeti − gideri (aynı ay, tahakkuk esaslı). Şubesiz satırlar "Merkez (şubesiz)" satırında; merkeze ait ve dağıtılmamış giderler ayrıca belirtilir.
- Dağıtım havuzu = işletmenin şubesiz maliyet + gider satırları (CENTER ve UNALLOCATED). Merkez gelirleri dağıtılmaz.
- Kural işletme başına ve ay itibarıyla: net satış payı (negatif satış sıfır ağırlık), personel sayısı (ay içinde çalışan kartlar), eşit, sabit oranlar (toplam %100). O aya kadarki en son kural geçerlidir.
- Bölüşüm kuruş düzeyinde en büyük kalan yöntemiyle yapılır; paylar toplamı havuza eşittir. Dağıtım defter kaydı üretmez; dağıtım öncesi ve sonrası iki ayrı görünümdür, toplamları eşittir ve birlikte toplanmaz. Ağırlık toplamı sıfırsa dağıtım yapılmaz ve nedeni gösterilir.
- Satışı olup maliyet kaydı olmayan şubede sonuç "kesin değil" olarak işaretlenir. İşletme düzeyi yetki gerekir; patron erişemez.

## 4l. Gün sonu mutabakatı (`GET /api/gun-sonu`, ekran `/gun-sonu`)

- Kapsam: seçilen gün (varsayılan bugün, Europe/Istanbul; gelecek gün reddedilir), yetkili işletme ve şubelerdeki etkin kasa, bekleyen POS ve banka hesapları. Patron erişemez. Yalnız okur; sayım `POST /mutabakat/kasa-sayim`, POS geçişi `POST /pos/gecis` ile yapılır.
- Her hesap için: gün başı = günden önceki defter bakiyesi; giren/çıkan = o günün artı/eksi satırları; gün sonu = gün başı + giren − çıkan (anlık bakiye, dönem toplamı değil).
- Kasa: beklenen = gün sonu defter bakiyesi (sayım ucuyla aynı formül). Durum: Sayıldı / Sayım girilmedi (o gün hareket var, sayım yok) / Hareket yok. Son 7 günde hareketi olup sayımı olmayan günler ayrıca listelenir. Sayım farkı toplamı yalnız o günün sayımlarıdır.
- Bekleyen POS: önceki günlerden bekleyen, bugünkü kart satışı, bankaya geçen (brüt), gün sonu bekleyen. En eski bekleyen satış günü FIFO ile bulunur (geçişler en eski satışları kapatır). Bu gün 2 günden eskiyse "Geçiş gecikti".
- Banka: giriş, çıkış, gün sonu bakiye; ekstre durumu işletmenin BANK veri kaynağının `coveredThrough` alanından (seçilen günü kapsıyorsa "Ekstre geldi", kaynak yoksa "Ekstre kaynağı yok"). Eksik ekstre sıfır sayılmaz, yalnız işaretlenir.
- Şube kartı "Gün kapandı" = sayımı eksik kasa ve gecikmiş POS yok. Ekstre eksikliği kartı açık tutmaz (banka ekstresi genelde ertesi gün gelir), ayrı sayılır.

## 4m. Grup içi işlemler ve eşleştirme (`/api/grup-ici`, ekran `/grup-ici`)

- Grup içi cari bakiyesi: her işletmenin `INTERCO` satırlarının karşı işletmeye göre toplamı, seçilen bitiş günü itibarıyla anlık bakiye. Çiftte iki tarafın toplamı (fark) sıfır olmalı. Fark gizlenmez; yolda olan para (taraflar farklı günlerde) veya eksik kayıt anlamına gelir. Karşı taraf kullanıcının kapsamı dışındaysa onun bakiyesi ve fark gösterilmez.
- Eşleştirme adayı: iki farklı işletmenin banka/kasa hesabında, ters çevrilmemiş ve transfere bağlı olmayan bir çıkış (ödeme veya gider) ile bir giriş (tahsilat veya satış); aynı para birimi, tutar birebir aynı, tarihler en fazla 3 gün arayla, iki taraf da kullanıcının kapsamında. Açıklamada karşı işletmenin adı geçiyorsa "Güçlü öneri", yoksa "Kontrol edin"; bir kayıt birden fazla adayla eşleşiyorsa "Birden fazla aday". Otomatik birleştirme yapılmaz (yalnız tarih ve tutar yeterli sayılmaz).
- Eşleştir (onay izni gerekir): iki ilk kayıt kendi tarihinde gerekçeli ters kayıtla kaldırılır, her taraf kendi gününde `INTERCO_TRANSFER` bacağı olarak yazılır (para hesabı ↔ grup içi cari). Banka bakiyeleri değişmez, gelir ve gider düşer, doğrulanmış (VERIFIED) işletmeler arası transfer kaydı oluşur. Kilitli aya düşen eşleştirme reddedilir. Tutarı farklı çift eşleştirilemez. Tekrar deneme ikinci kayıt üretmez.
- Eşleşme değil: çift bir daha önerilmez (`interco_dismissal`), defter değişmez.

## 4n. Düzeltme geçmişi (`GET /api/duzeltmeler`, ekran `/duzeltmeler`)

- Kaynak: `reversalOfId` dolu ters kayıtlar ve ilk kayıtları. Kayıt silinmez; düzeltme = gerekçeli ters kayıt (+ gerekirse yeni doğru kayıt).
- Tarih filtresi düzeltmenin yapıldığı gün (oluşturma zamanı, Europe/Istanbul); ters kaydın defter tarihi ve ilk kaydın tarihi ayrıca gösterilir. Varsayılan: içinde bulunulan ayın başından bugüne. En çok 500 satır.
- Kapsam: ilk kaydın tüm satırları kullanıcının kapsamındaysa listelenir. Maaş kayıtlarında bordro izni yoksa tutar, açıklama ve gerekçe gizlenir ve toplamdan çıkar (sayısı belirtilir). Patron erişemez.
- Geç düzeltme: düzeltmenin yapıldığı ay, ilk kaydın ayından farklı.
- Toplam tutar ilk kayıtların pozitif satır toplamıdır; grup içi eşleştirmede iki taraf ayrı düzeltme olarak sayılır.

## 4o. Günlük yönetici özeti (`GET /api/gunluk-ozet`, ekran `/gunluk-ozet`)

- Yalnız bugün için (Europe/Istanbul); merkez yöneticisi ve finans çalışanı kendi kapsamıyla görür, patron erişemez.
- Rakamlar yeni hesap yapılmadan mevcut uçlardan alınır: dün ve ay başından bugüne panel göstergeleri (`/panel`, karşılaştırma: geçen ayın aynı günü / aynı dönemi), kullanılabilir nakit ve bekleyen POS (anlık bakiye), vadesi geçmiş alacak/borç (yaşlandırma), 7 ve 30 gün sonrası nakit tahmini (kesin + tahmini).
- "Kısaca" cümleleri yalnız bu rakamlardan şablonla kurulur; kesin olmayan sonuç "kesin değil" ve eksik kaynakla yazılır.
- Konular kurala dayalıdır; her birinde neden, önerilen adım, kaynak ekran ve bağlantı vardır. Kurallar: 7 günde en düşük nakit < 0 (acil), 30 günde < 0 (dikkat); dün sayılmayan kasa, dünkü sayım farkı, dünkü ekstre eksikliği; kontrol listesi türleri (kredi taksiti gecikmesi acil; kira, masraf kartı, POS, grup içi fark dikkat; eski kaynak ve bekleyen e-Fatura bilgi); açık/atanmamış inceleme kayıtları; eşleştirme bekleyen virmanlar (son 30 gün) ve doğrulanmamış transferler; vadesi geçmiş borç (dikkat) ve alacak (bilgi); bu ayın eksik belgeleri; önceki ayın kilitlenmemiş işletmeleri (ayın 10'undan sonra dikkat).
- Hiçbir işlem otomatik yapılmaz, dışarı veri gönderilmez. Dil modeliyle serbest metin üretimi bu sürümde yok (veri sunucu dışına çıkacağı için kullanıcı kararı gerekir).

## 4p. Kasa defteri ve belgesiz kasalar (`GET /api/kasa-defteri`, `POST /api/kasa-defteri/gunluk`, ekranlar `/kasa-defteri`, `/kasa-defteri/gunluk`)

- **Kapsam:** tek kasa (veya banka hesabı) ya da kapsamdaki tüm kasalar; isteğe bağlı işletme ve "yalnız belgesiz kasalar". Tarih alanı satır tarihi (`journal_line.date`).
- **Formül:** ay başı kasa = seçilen kasaların dönem başından önceki bakiyesi; kalan = ay başı + gelen − çıkan (kuruşu kuruşuna). İçinde bulunulan ayda "Şu an kasada" anlık bakiyedir, geçmiş ayda "Ay sonu kalan".
- **Gruplama:** para satırı, aynı kaydın karşı satırlarından gruplanır: satış (gelir kaynağı/kalemi), tahsilat (kira tahsilatı ayrı etiket), elden nakit girişi / elden nakit çıkışı (`OWNER`), gelen/giden transfer (karşı hesap adı), POS geçişi, kredi, avans, açılış, sayım fazlası/eksiği; giderler kalemin **kasa grubu**na göre: Faturalar (elektrik, su, doğalgaz, iletişim), Ödenen kira, Maaş, Malzeme ve maliyet, Diğer masraflar; vadeli gider ödemesi "Borç ve fatura ödemesi". Kasa grubu gider kalemleri ekranında değiştirilebilir; kayıtları değiştirmez.
- **Ters kayıt:** ilk kaydın grubunda eksi tutar olarak görünür (ör. ters çevrilen elden nakit çıkışı "Elden nakit girişi" olmaz).
- **Karşılaştırma:** içinde bulunulan ay ile önceki ayın aynı gün aralığı, ayrıca önceki ayın tamamı; geçmiş ay seçilirse tam ay, önceki tam ayla. Tüm tutarlar dönem toplamıdır. Önceki değer sıfırsa yüzde üretilmez.
- **Tahmini ay sonu:** yalnız içinde bulunulan ayda; bu ay ödemesi olan ve henüz girilmemiş masraf kartlarının tutarı (tutarı bilinmeyen kart toplama girmez, sayısı gösterilir) şu anki kalandan düşülür. Masraf kartında ödeme hesabı olmadığından bu kasadan ödeneceği varsayılır ve "Tahmini" etiketiyle ayrı gösterilir; kesin kalanla toplanmaz.
- **Elden nakit çıkışı / elden nakit girişi** (eski adı patrona teslim / patrondan gelen; kullanıcı 2026-12-16 "patron" ifadesini istemedi): `OWNER` (elden nakit hesabı) türüne yazılır; gelir, gider, maliyet veya faaliyet sonucu değildir. Kullanılabilir nakdi azaltır/artırır.
- **Belgesiz (faturasız) kasa:** yalnız kasa hesabı işaretlenebilir (merkez yöneticisi + "Belgesiz kasalar" izni). Bu kasaya dokunan kayıt, aksi seçilmedikçe faturasız (`journal.invoiceless`) yazılır; faturasız kayıt eksik belge listesine düşmez. Faturasız işareti kayıtla yazılır, sonradan değişmez (ters kayıt ilk kaydın işaretini taşır).
- **Yetki:** belgesiz kasanın defteri, hareket ayrıntısı, hesap hareketleri ve yeni kaydı "Belgesiz kasalar" (`informal_cash`) izni ister; izni olmayanın hareket listesi ve kaynak kayıt listesinden bu kayıtlar çıkarılır (kaynak listesinde gizlenen kayıt sayısı bildirilir). **Toplamlar (panel, kullanılabilir nakit, gelir, gider) herkes için aynıdır**; grup rakamı bölünmez. Patron Özeti yalnız belgesiz kasaların toplam bakiyesi, giren/çıkan toplamı ve elden nakit çıkışının net tutarını gösterir; hesap adı ve satır göstermez.
- **Günlük kasa girişi:** gelirler (gelir kaynağıyla), masraflar (gider kalemi veya bu ayın masraf kartı), elden nakit çıkışı / girişi ve sayım tek veritabanı işleminde yazılır; biri hata verirse hiçbiri yazılmaz. Aynı form anahtarıyla tekrar gönderim yeni hareket ve ikinci sayım üretmez. Maaş bu formdan girilmez (bordro izni ve personel seçimi gerekir). Gelecek tarih reddedilir.
- **Cari / ekstre (satır satır kalan):** hareket listesinde her satırın "Kalan" değeri = devreden (listelenen ilk günden önceki bakiye, açılış dahil) + o satıra kadar giren − çıkan; eskiden yeniye birikir, en yeni üstte listelenir. Birden çok kasa birlikte seçildiyse kalan, seçili kasaların toplamıdır. 1.000 satırı aşan listede devreden satırı gösterilmez.
- **Firmasız nakit birimi** (ör. lunapark): firmaya bağlı olmayan, yalnız nakit giriş-çıkışı izlenen yer. `business.standalone = true` yönetim birimi olarak açılır; hukuki kişi eşlemesi beklenmez ve bu birimden resmî çıktı üretilmez. Açılırken kendi belgesiz kasası ("<ad> Kasası", şubesiz), gelir kaynağı ("<ad> hasılatı") ve faaliyeti (aynı adlı faaliyet varsa o) tek işlemde oluşturulur. Gelen parası gelir kaynağıyla **nakit gelir** (satış) olarak, masrafları gider kalemiyle girilir; birimin carisi kendi kasa defteridir. Grup toplamlarına (gelir, gider, kullanılabilir nakit) diğer işletmeler gibi girer. Açmak merkez yöneticisi + tüm grup kapsamı + "Belgesiz kasalar" izni ister.

## 4q. Gider başlıkları (`GET /api/gider-basliklari`, ekran `/gider-basliklari`)
- Ölçü: gerçekleşen gider, **dönem toplamı**, KDV hariç. Kaynak: `journal_line` OPEX + COGS satırları; tarih alanı kaydın (fatura/ödeme) tarihi, ödeme tarihi değil.
- Başlık = kalemin `expense_category.cashGroup` değeri: BILL faturalar, RENT ödenen kira, PAYROLL maaş, SGK SGK primleri, TAX vergi/harç/aidat (gider niteliğindekiler; ödenen KDV gider değildir), MAINT tadilat/bakım/temizlik, FEES POS ve banka komisyonları, SUPPLY malzeme ve maliyet, OTHER diğer. Listede olmayan kalem: COGS → SUPPLY, OPEX → OTHER.
- Karşılaştırma: içinde bulunulan ay için önceki ayın aynı gün aralığı, ayrıca geçen ayın tamamı; geçmiş ay için tam ay. Önceki değer sıfırsa yüzde üretilmez.
- Kırılım: işletme × şube; şubesiz tutar "merkez" ve "dağıtılmamış" ayrı satır. Dağıtılmış ve dağıtılmamış görünümler üst üste toplanmaz. Masraf kartı tahminleri girmez. Patron rolüne kapalı.

## 4r. Ödenecekler ve uyarılar (`GET /api/odenecekler`, ekran `/odenecekler`)
- Açık borç: kapsamdaki PAYABLE satırları işletme + cari başına FIFO ile kapatılır (`core.openQueue`, kısmi ödeme en eski borçtan düşer). Vade yoksa kayıt tarihi vade sayılır.
- Durum: vade < bugün → **Gecikmiş** (gecikme günü), vade ≤ bugün + 7 → **7 gün içinde**, sonrası **İleride**. Saat dilimi Europe/Istanbul.
- Girilmemiş masraf kartları: bu ayın kayıtsız kartları ve önceki iki ayın vadesi geçmiş kayıtsız kartları. Beklenen tutar tahmindir ve öyle gösterilir; tutarı bilinmeyen kart sayılır ama toplama eklenmez.
- Fiyat farkı uyarısı (e-Fatura, gelen): aynı tedarikçinin (VKN, yoksa normalize ad) önceki, yok sayılmamış faturasıyla karşılaştırılır. Kalem eşleşmesi normalize ad + birim; birim fiyat değişimi ≥ %15 veya fatura toplamı (KDV hariç) değişimi ≥ %30 ise uyarı. Son 60 günün faturaları listelenir. Masraf kartında kaydedilen tutar beklenenden ≥ %20 saparsa kart uyarısı.
- Hatırlatma uygulama içidir (Ödenecekler ekranı ve Günlük özet). E-posta/SMS gönderilmez. Patron rolüne kapalı.

## 4s. Personel maliyeti, resmi ve elden maaş (`GET /api/personel`)
- Aylık maaş = karttaki net maaş (anlık değer, dönem toplamı değil). Resmi kısım kartta girilir; elden = net − resmi. Ayrım girilmeyen kartlar "ayrım yok" olarak ayrı sayılır, resmi/elden sütununa yazılmaz.
- SGK: karttaki aylık işveren SGK tutarı elle girilir; sistem SGK hesaplamaz (doğrulanmamış mevzuat kuralı etkinleştirilmez). Girilmeyen kart sayısı gösterilir. Toplam maliyet = net maaş + girilen SGK (tahmini).
- Maaş ödemesi: gider (OPEX "Personel maaşı") brüt tutarın tamamıdır ve tek satırdır; para çıkışı resmi kısım için seçilen hesaptan ("Resmi maaş ödemesi"), elden kısım için seçilen kasadan ("Elden maaş ödemesi") ayrı satırlarla çıkar. Elden tutar net ödenecekten büyük olamaz; iki hesap da personelin işletmesine ait olmalıdır. Gerçek SGK ödemesi "SGK işveren primi" kalemiyle gider olarak girilir.
- Maaş, SGK ve resmi/elden tutarları yalnız bordro izni olan kullanıcıya döner; patron özetinde kişi bazında bilgi yoktur.

## 4t. Şube operasyonu (Paket 04)
- **Şube masrafı kaydı:** yalnız onaylanınca (limit içi kendiliğinden ya da merkez onayıyla) deftere yazılır. Kasadan ödenen: `EXPENSE_PAID` (gider + şube kasasından çıkış). Personelin cebinden ödenen: `EXPENSE_ACCRUED` (gider + personele borç). Tarih = masraf tarihi (şube personeli girer, ileri tarih ve 7 günden eski tarih reddedilir). Bekleyen, reddedilen, iptal edilen masraf hiçbir toplamı etkilemez.
- **Geri ödeme:** `PAYABLE_PAYMENT` (borç kapanır, seçilen hesaptan çıkış); gider üretmez. Toplam geri ödeme masraf tutarını aşamaz.
- **Kendiliğinden onay:** tutar ≤ tek masraf limiti ve (tanımlıysa) günün kendiliğinden onaylanmış toplamı + tutar ≤ günlük limit ve (tutar > belge sınırı ise) belge var ve ödeme kasadan. Karar şube bazında sıralı (kilitli) verilir; eşzamanlı girişler günlük limiti aşamaz.
- **Vardiya ve sayım:** vardiya açılış ve devir sayımları defter kaydı üretmez; yalnız fark incelemeye düşer. Gün sonu sayımı kasa sayımıdır (§ gün sonu): fark sayım farkı olarak kaydedilir; aynı gün için sayım daha önce girildiyse ikinci kez yazılmaz.
- **İş günü:** şubenin çalışma saatine göre; kapanış açılıştan önceyse (gece yarısını geçen) kapanıştan önceki saatler önceki iş gününe sayılır. Geç açılış eşiği 30 dk, geç gün sonu 60 dk. Saat tanımlı değilse geç işaretlenmez.
- **Performans ekranı:** sayılar ilgili ayın iş günlerine göredir. Zamanında açılış oranı yalnız vardiya varsa üretilir (payda yoksa "—"). Ortalama onay süresi yalnız merkezin karar verdiği masraflardan. Kasa farkı toplamı gün sonu sayım farklarının toplamıdır.
- **Belge okuma maliyeti:** okunan sayfa × yöneticinin girdiği sayfa başı iç maliyet; finansal sonuca eklenmez, yalnız kullanım izlemesidir.

## 4u. Belgeden masraf taslağı (Paket 05; `POST /api/sube/belgeden-masraf`, `GET /api/sube/taslak/:id`, `POST /api/sube/taslak/:id/gonder`)
- **Taslak finansal kayıt değildir.** Okunan alanlar (firma, VKN, belge no, tarih, satırlar, miktar/birim fiyat, iskonto, KDV oran ve tutarları, genel toplam, ödeme yöntemi) yalnız öneridir; personel kontrol edip gönderir.
- **Belgeden gelen masraf (`source = DOCUMENT`) limit içinde olsa bile kendiliğinden onaylanmaz;** merkez onayıyla deftere yazılır. Okuma bitmeden elle doldurulan veya okuma kapalı/başarısız taslak elle girilmiş masraftır; normal kendiliğinden onay kuralları (§4t) geçerlidir.
- **Tutar = belgenin genel toplamı (KDV dahil, ödenen tutar).** KDV dökümü bilgi amaçlıdır, ayrı KDV hareketi üretilmez; vergi dahil ve hariç tutar karıştırılmaz. Belgede yazmayan KDV oranı üretilmez (yalnız %0, 1, 8, 10, 18, 20 tanınır).
- **Okunamayan alan boş kalır.** Tutar yalnız iki ondalıklı biçimde kabul edilir; OCR'ın virgülü rakam sanması gibi hatalar tutar üretmez.
- **Alan güveni (0–100):** ölçülebilir kontrole dayanır: satır toplamı − iskonto = genel toplam (95), ödeme satırıyla tutma (85), VKN sağlama hanesi (92/40), KDV satırları toplamı = toplam KDV (90), miktar × birim fiyat = satır tutarı. Kontrol yoksa güven 45–75 aralığında ve "Kontrol edin" olarak gösterilir.
- **Kategori önerisi:** önce aynı VKN'li carinin onaylanmış şube masraflarında en sık başlık; yoksa belgedeki sözcükler. Yalnız mevcut başlıklardan; eşleşme yoksa öneri yok.
- **Cari eşleştirme:** VKN birebir (95) veya tek ve açık en iyi unvan benzerliği; belirsizse eşleştirme yapılmaz. Personel cari listesini görmez, yalnız öneriyi kabul eder; merkez onayda düzeltebilir.
- **Ödeme kaynağı:** fişte "nakit" yazıyorsa şube kasası önerilir; kart/yemek kartında kimin ödediği belgeden anlaşılmadığı için öneri yapılmaz.
- **Belge no deftere yalnız cariyle birlikte yazılır** (aynı fatura ikinci kez gider olmaz kuralı cari + belge no ile çalışır; carisiz fiş numaraları farklı dükkânlarda tekrar eder).

## 4v. Finansal veri sağlığı (Paket 05; `GET /api/panel/veri-sagligi`, Grup Finans Paneli › "Veri tamlığı ve güvenilirlik")
- **Kapsam:** yalnız tamamı kullanıcının kapsamında olan işletmeler ve kapsamdaki şubeler. Patron rolü bu uca erişemez (403); Patron Özeti yalnız "geçici" durumunu görür, şube veya kişi adı görmez.
- **Tarih:** gün bazlı kontroller dönem başından **düne** kadar bakar (bugün bitmedi). Şubenin kapalı günleri (şube çalışma saatleri) sayılmaz. Ay bazlı kontroller (maaş, SGK) yalnız **tamamlanmış ayları** değerlendirir.
- **Durumlar:** Tamam / Kontrol edin / Eksik / Uygulanmaz. Uygulanmaz durumunun nedeni yazılır (ör. banka hesabı yok). Eksik veri sıfır sayılmaz.
- **Sonucu etkileyen eksikler (kâr/zarar geçici olur):** dönemde hiç satış yok veya açık günlerde satış kaydı eksik; işlenmemiş gelen e-Fatura; tamamlanmış ayda maaş kaydı eksik personel; SGK işveren primi tahakkuku eksik ay; vadesi gelmiş kira tahakkuku eksik; satış var ama satılan mal maliyeti yok veya maliyet kaynağı dönem sonunu kapsamıyor; onay bekleyen şube masrafı (onaylanana kadar gidere yazılmaz).
- **Uyarı (sonucu tek başına geçici yapmaz):** eksik günlük kasa sayımı, eksik banka ekstresi (nakit göstergesi kendi kaynak kuralıyla geçici olur, §4), belgesi olmayan gider kaydı (e-Fatura bağlı kayıtlar ve faturasız işaretliler hariç), 2 günden uzun süredir bankaya geçmemiş POS, gönderilmemiş masraf taslağı, açık inceleme.
- **Yönetimsel sonuç:** maliyetler tam olsa bile sonucu etkileyen eksik varsa `provisional`; not "Eksik veri: …" olarak eklenir. Uzun listeler göstergede ilk 3 madde + "ve N konu daha" olarak kısaltılır; tam liste veri sağlığı bölümündedir.

## 4w. Şube gün sonu satışı, merkeze nakit teslimi ve kendiliğinden onay koşulları (Paket 05)
- **Gün sonu satışı:** personel Z raporu toplamını ve kartlı satışı girer. Nakit satış = Z − kart. Merkez onayına kadar deftere yazılmaz. Onayda nakit satış şube kasasına (CASH_SALE), kartlı satış şubenin bekleyen POS hesabına (CARD_SALE) tekil anahtarla (`shift-sales:<vardiya>:cash|card`) bir kez yazılır. Kart > Z reddedilir. Aynı şube ve gün için defterde satış varsa yazma açık onay ister; satış başka kaynaktan girildiyse "satışı yazmadan sayımı kaydet" seçilir (gerekçe zorunlu).
- **Kasa sayımı bekletilir:** gün sonu sayımı, satış kararı verilene ve o güne ait merkezin teslim almadığı nakit gönderimi kalmayana kadar kaydedilmez. (Paket 04'te sayım satışsız kaydediliyordu; günün nakit satışı sahte "sayım farkı" olarak deftere geçiyordu. Paket 05'te düzeltildi.) Z raporu girilmeyen gün sonunda sayım hemen kaydedilir (eski davranış).
- **Merkeze nakit teslimi:** personel açık vardiyasında tutarı bildirir (para hareketi yok). Merkez sayıp aynı işletmenin kasa/banka hesabına teslim alır: alınan tutarla iç transfer (gelir/gider değil), tarih = vardiyanın iş günü. Alınan ≠ bildirilen ise fark incelemeye düşer; şube kasasında kalan fark sonraki sayımda görünür. Başka işletmeye teslim reddedilir (grup içi işlem olarak ayrıca girilir). Personel merkezin saydığı tutarı görmez.
- **Şube masrafının kendiliğinden kesinleşme koşulları (hepsi birlikte):** tutar ≤ şube limiti (`autoApproveLimit`, 0 ise hiçbiri); günlük kendiliğinden onay toplamı + tutar ≤ günlük sınır (tanımlıysa); tutar belge sınırının üstündeyse belge eklenmiş; kasadan ödenmiş (personel cebinden ödenen her zaman onaya gider); aynı belge veya benzer masraf şüphesi yok; kaynak belgeden okunan taslak değil (OCR sonucu hiçbir zaman kendiliğinden kesinleşmez); aynı belge no + cari tekrarı yok. Karar şube bazında kilitle verilir (eşzamanlı iki masraf günlük sınırı aşamaz). Gerekçe masrafta saklanır ve personele gösterilir.
- **Veri sağlığı:** onay bekleyen gün sonu satışı, masraf ve kasa sayım farkı sonucu geçici yapar; teslim alınmamış nakit gönderimi uyarıdır.

## 4x. Fiziksel sayım, kasa sayım farkı onayı ve kendiliğinden onay ana ayarı (Paket 05 yayın öncesi)
- **Fiziksel sayım kaydı (`physical_count`):** her kör sayım (vardiya açılışı OPEN, gün sonu CLOSE, devreden HANDOVER, devralan RECEIVE, merkez sayımı CENTER) sayıldığı anda iş günüyle yazılır. Veritabanı tetikleyicisi güncellemeyi ve silmeyi reddeder; uygulama rolünün yalnız okuma ve ekleme izni vardır. Bekletilen gün sonu sayımı vardiya satırındaki değeri değil kapanıştaki fiziksel sayımı kullanır. `cash_count` satırında sayılan, beklenen, fark, kasa ve tarih de sonradan değiştirilemez; satır silinemez.
- **Kasa sayım farkı onaysız kesin kayıt oluşturmaz:** fark ≠ 0 ise sayım `diffStatus=PENDING` olarak kaydedilir, deftere hiçbir şey yazılmaz ve inceleme kuyruğuna düşer ("Çözüldü olarak kapat" ile kapatılamaz). "Onay" izni olan merkez kullanıcısı gerekçeyle: **onaylarsa** fark sayım tarihine (iş gününe; onay ertesi gün verilse de) kasa ile "Kasa sayım farkı" gideri arasında yazılır; **reddederse** deftere yazılmaz (sayım hatası, para bulundu), sayım ve gerekçe saklanır. Daha yeni sayımı olan kasanın eski farkı reddedilemez (yeni sayımın beklenen tutarı o farkı varsaydı); yalnız onaylanır veya düzeltme kaydıyla ele alınır.
- **Beklenen kasa** = sayım günü sonu defter bakiyesi + o günden önceki onay bekleyen sayım farkları. Böylece onay beklerken aynı eksik ertesi günün sayımında ikinci kez görünmez. Reddedilen fark eklenmez. Ertesi günün hareketleri (satış, teslim) önceki günün beklenen tutarına girmez (bakiye sayım günü sonuna kadar alınır).
- **Kullanılabilir nakit** defter bakiyesidir: onay bekleyen fark nakde de gidere de yansımaz; veri sağlığında "sonucu etkiler" olarak görünür.
- **Eski kayıtlar:** Paket 05 öncesi anında yazılmış farklar `LEGACY` durumundadır (canlıda bu tür kayıt yoktu).
- **Kendiliğinden onay ana ayarı (`control_setting.branchAutoApprove`, varsayılan kapalı):** kapalıyken her şube masrafı, şube limitinden bağımsız olarak merkez onayına gider (gerekçe "Kendiliğinden onay kapalı: her şube masrafı merkez onayına gider"); şube limitleri saklanır ama uygulanmaz ve şube paneli etkin sınırı 0 gösterir. Yalnız merkez yöneticisi Ayarlar › Şube ayarları'ndan açıp kapatır; değişiklik denetim kaydına yazılır. Açıkken §4w koşulları geçerlidir.

## 4y. Dijitai AI denetçileri (Paket 06; `/api/ai/*`)
Tüm tutarlar mevcut hesap uçlarından gelir; denetçi yeni formül tanımlamaz, yalnız karşılaştırma eşikleri uygular. Eşikler `apps/api/src/ai/agents.ts` içindeki `RULES` sabitindedir. "En az etki" = Kontrol ayarlarındaki `minEffect` × 10.
- **Nakit Akışı:** açılış = kullanılabilir banka + kasa (panel). Nakit tahmini hareketleri günlük kümülatif eklenir; ilk eksiye düşülen gün "ilk açık". Önem: ≤ 7 gün acil, ≤ 30 gün önemli, diğerleri bilgi. Kesin = vadeli borç/alacak ve kredi taksiti, planlı = masraf kartı, kira ve maaş, tahmini = POS. Vadesi geçmiş kalemler tarihi belirsiz olduğu için dahil değil (not olarak yazılır). Maaş yalnız bordro izniyle; izinsiz sürüm bunu açıkça söyler.
- **Gider Denetçisi:** son tamamlanan ay, aynı işletme/şube/kalemin önceki üç ayının medyanına göre ≥ %30 ve ≥ en az etki artış (en az iki ay geçmiş yoksa karşılaştırılmaz). Şubeler arası: kalem gideri/net satış oranı, en az üç şubenin medyanının ≥ 1,5 katı. Olası mükerrer: aynı işletme, şube, kalem, cari ve tutar, en çok 3 gün arayla, ters kaydı olmayan; maaş, masraf kartı, kira, kredi ve transfer kayıtları hariç; tarih ve tutar tek başına yeterli değildir. Bütçe aşımı bütçe ekranının farkıdır.
- **Satın Alma:** e-Fatura birim fiyat analizi (birim dönüşümü dahil). Fiyat artışı ve daha ucuz tedarikçi yalnız karşılaştırılabilir birim ve yeterli satır varsa; aksi halde tasarruf iddia edilmez.
- **Personel (bordro izni):** şube maliyet/ciro oranı aynı işletme medyanından ≥ 15 puan yüksek, bir ayda ≥ 10 puan artış, çalışan başına ciro ≥ %25 düşüş. Brüt/SGK eksikse oran "eksik" sayılır, sıfır değil.
- **Mutabakat, Belge:** kontrol listesi, gün sonu, grup içi aday, eksik belge, beklenen fatura, irsaliyesiz/faturasız mal kabul, açıklamasız ödeme, benzer belge.
- **Kârlılık:** şube kârlılık ekranı; maliyet verisi yoksa zarar/kâr kesin sayılmaz ve "maliyet eksik" bulgusu yazılır.
- **Finans Direktörü:** günlük özet konuları ve veri kaynağı eksikleri. Ana ekranda en çok 5 öncelik: önem → parasal etki büyüklüğü, aynı kuraldan en çok iki.
- Soru-cevap yanıtları panel/nakit tahmini/borç-alacak/kârlılık/personel uçlarının aynı değerleridir; dönem, kapsam ve kaynak güncelliği (banka/kasa kaynaklarının son güncel tarihi) yanıtta yazılır.

## 4z. Finansal planlama (Paket 07; `/api/planlama/*`, `/api/ozet/plan`)
- **Gerçekleşen (ay başından bugüne):** banka/kasa hesaplarındaki hareketler; açılış ve aynı işletme hesapları arası transfer hariç. Faaliyet giriş/çıkışı ile finansman (kredi, ortak, avans) ayrı. İşletmeler arası transfer grup görünümünde sayılmaz (iki tarafta görünür, şişirir); tek işletme görünümünde finansman satırında gerçek giriş/çıkıştır. Bekleyen POS kullanılabilir nakitte değildir, ertesi gün tahmini giriş olarak beklenir. Tarih alanı: hareket tarihi.
- **Beklenen (bugünden ay sonuna):** nakit tahmini kalemleri; kesin ve tahmini ayrı. Vadesi geçmiş kalemler ayrı satırda, tahmine katılmaz.
- **Tahmini dönem sonu nakit** = mevcut kullanılabilir nakit + beklenen giriş − beklenen çıkış (yalnız kesinlerle ve tahminlerle iki değer).
- **Takvim kapanışı** = önceki gün kapanışı + o günün beklenen girişi − çıkışı; ilk gün açılışı mevcut nakittir. Kapanış < 0 olan gün "nakit açığı".
- **Başa baş:** katkı payı = net satış − değişken giderler; katkı oranı = katkı ÷ net satış; başa baş cirosu = sabit giderler ÷ katkı oranı = aylık satış hedefi; günlük hedef = aylık hedef ÷ gerçek çalışma günü (o ay satış yapılan gün; yoksa takvim günü). Satış yoksa, katkı sıfır/eksiyse veya sabit gider kaydı yoksa hedef üretilmez; maliyet eksikse geçici. Tutarlar KDV hariç, tahakkuk tarihine göre. Patron Özeti'nde bugüne kadarki hedef = geçen ayın başa baş cirosu × (bu ay geçen gün ÷ ayın gün sayısı).
- **Bütçe:** kalan = max(bütçe − gerçekleşen, 0); aşım = gerçekleşen − bütçe (pozitifse); ay sonu beklenen = gerçekleşen ÷ geçen gün × ayın gün sayısı (yalnız içinde bulunulan ay); yıl sonu beklenen = kapanan aylar gerçekleşen + bu ay beklenen + gelecek ayların bütçesi (bütçesiz gelecek ay varsa hesaplanmaz).
- **Karşılaştırma:** önceki eşdeğer dönem (geçen yıl için aynı tarihler). Önceki dönemde veri yoksa ya da birim dönem içinde başlayıp önceki dönemde verisi yoksa yüzde verilmez; satış günü sayısı farklıysa günlük ortalama ayrıca verilir.
- **Takvim çift sayım kuralları:** vadeli alacak/borç cari + işletme bazında FIFO kalanla (kısmi ödeme yalnız kalanı bırakır, ters kaydı olan kayıt düşer); kaydı girilmiş masraf kartı dönemi, tahakkuk edilmiş kira dönemi ve ödenmiş maaş dönemi tahminden çıkar. Kaydı birbirine bağlanmamış iki giriş (ör. masraf kartı olmadan girilmiş ayrı borç) ayırt edilemez.
- **Senaryo:** taban = son 3 tamamlanan ayın ortalaması (satış, değişken, kira, diğer sabit, maaş yalnız bordro izniyle ayrık); 12 ay ileri hesap; her senaryonun mevcut duruma göre sonuç ve nakit farkı sunucuda kesin ondalıkla verilir; gerçek kayıt yazılmaz.
- **Ortak hareketleri:** sermaye (EQUITY) ve ortak cari (PARTNER); faaliyet sonucu, net satış ve gider toplamlarını değiştirmez; kullanılabilir nakdi değiştirir.

## 4aa. Şube gün sonu, POS cihazları ve masraf ödeme kaynağı (Paket 08; `/api/sube/gun-sonu*`, `/api/sube-gun-sonlari*`)
- **Toplam satış** = nakit satış + Σ cihaz bazında POS net tutarı + diğer tahsilatlar (yemek kartı, havale, veresiye, online). İade, ikram ve indirim ayrı alanlardır, net tutardan ikinci kez düşülmez. Boş alan 0 sayılmaz: her aktif cihaz için tutar veya "Bugün işlem yok" zorunlu.
- **Beklenen kasa (gün sonu)** = açılış sayımı + nakit satış − kasadan onaylı masraflar − sayımdan önceki nakit teslimleri. **Sayım anında beklenen** = gün sonu defter bakiyesi + sayımdan sonra yapılan nakit çıkışları − sayımdan sonraki nakit girişleri. Fark = sayım − sayım anında beklenen. Örnek: açılış 5.000, nakit 25.000, masraf 2.500, sayım öncesi teslim 20.000 → 7.500; sayım 7.450 → −50. Teslim sayımdan sonra ise 27.500.
- **Kart satışı:** cihaz bazında Bekleyen POS hesabına gelir olarak yazılır (merkez satış kararıyla). Banka geçişinde komisyon bir kez tanınır (10.000 − 250 = 9.750). Aynı ekstrenin tekrar yüklenmesi değişiklik yapmaz.
- **Kaynak karşılaştırması:** aynı şube ve gün için başka kaynakta satış varsa durum "farklı/eşleşti" olarak gösterilir; satış ikinci kez yazılmaz.
- **Kasa sayım farkı** yetkili onayıyla gün sonunun iş gününe yazılır (gece yarısından sonra onaylansa da).
- **Masraf ödeme kaynağı:** Şube kasası → kasadan ödeme (onayda kasa azalır). Şirket kartı, personel cebi, veresiye → gider tahakkuku; şube kasası değişmez (personele veya cariye borç doğar). Gider dönemi fiş tarihidir. OCR kaynaklı masraf merkez onayı olmadan kayıt üretmez; onay atomiktir (eşzamanlı ikinci onay 409).
- **Tarih alanı:** iş günü (Europe/Istanbul). **Eksik veri:** belge eksikse gün sonu "eksik belge" ile işaretlenir, merkez gerekçeyle kapatır; OCR okuyamadıysa alan boş kalır, uydurulmaz.

## 4ab. Çok başlıklı masraf, masraf kartı bağlantısı ve gün sonu kaynak farkı (Paket 09)
- Çok başlıklı fiş: ödeme kaynağına göre tek para satırı (kasa) veya tek borç satırı (veresiye) + başlık başına bir OPEX satırı. Satır toplamı belge toplamına eşit olmalı (0,05 TL tolerans), aksi halde gönderilmez. Kasa bir kez düşer; gider dağılımı toplamı korur.
- Masraf kartı bağlantısı: kart + dönem için tek kayıt (bekleyen veya onaylanmış şube masrafı ve defter kaydında benzersiz). Karttan gelen masraf her zaman merkez onayına gider. Kartın tahmini tutarı gerçekleşen kayıtla tekrar sayılmaz.
- Gün sonu kaynak farkı: Z toplamı, Z nakit, cihaz bazında POS neti ile şubenin bildirdiği tutarlar karşılaştırılır; fark varsa merkez incelemesine tek kayıt düşer, satış ikinci kez yazılmaz. Okunamayan rapor karşılaştırmaya girmez (sıfır sayılmaz).
- Okunan (OCR) değerler yalnız öneridir; kullanıcı değeri üstüne yazılmaz, e-Fatura XML varsa finansal alanlar XML'den alınır.
- Personel vardiyası ve puantaj finansal kayıt üretmez.

## 4ac. Cari ödeme/vade durumu ve ortak para hareketleri (Paket 09 son; `/api/cariler/:id/islemler|donemler`, `/api/ortaklar/rapor|ozet`)
- **Cari işlem kalemi:** alışta gider/maliyet satırları (yoksa borç alacağı), satışta gelir; toplam = belge tutarı. Peşin kısım = toplam − tahakkuk eden borç/alacak. Ters çevrilmiş ve ters kayıtlar dışarıda.
- **Ödenen / kalan:** peşin kısım + cari ödemelerinin FIFO ile dağıtılan payı; kalan = toplam − ödenen. Belgelerden fazla ödeme "avans" olarak ayrı gösterilir.
- **Ödeme durumu:** kalan 0 → Ödendi; 0 < ödenen < toplam → Kısmi ödendi; ödenen 0 → Ödenmedi. **Vade durumu** ayrı: kapalı / vadesi gelmedi / 7 gün içinde / bugün / vadesi geçti (gün sayısı). Bir kalem hem kısmi hem vadesi geçmiş olabilir. Tarih: Europe/Istanbul bugünü.
- **Aylık/yıllık:** alış ve satış kayıt tarihine, ödeme/tahsilat ödeme tarihine göre; borç/alacak dönem sonu kümülatif.
- **Ortak para çıkışı:** doğrudan (çekiş, borç geri ödemesi, masraf iadesi, avans, kâr payı ödemesi) + ortak adına üçüncü kişiye; gelen = sermaye + şirkete yatırma; net nakit çıkışı = toplam çıkış − gelen. Kaynak: ortak kayıtlarının kasa/banka satırları; ters kayıtlar asıl türünden düşülür.
- **Ortağın şirket adına ödemesi:** gider/maliyet hedefliyse faaliyet giderine (bir kez) yazılır, nakit değişmez, ortağa borç doğar; raporda "ortağın ödediği şirket gideri". Diğer ortak türleri faaliyet sonucunu değiştirmez (test: paket09-son).


## 4zf3. Yemek kartı ve online platform tahsilatı (sistem zinciri F3; `money_account.collectionChannel`, `settlementDays`)

- **Kanal hesabı:** bekleyen tahsilat hesabı (`POS_PENDING`) bir kanala bağlıdır: `CARD` (kart POS, varsayılan), `MEAL_CARD` (yemek kartı), `ONLINE` (online platform). Kanal yalnız bekleyen tahsilat hesabında seçilebilir (veritabanı kısıtı). Banka ve kasa › "Tahsilat kanalı ekle" (yalnız merkez yöneticisi); oran ve ödeme süresi "Oran ve süreyi değiştir" ile değişir, denetim kaydı önce/sonra değeri tutar. Kart, platform adı, oran ve süre kullanıcı girer; sistem uydurmaz.
- **Gelir tarihi:** satış günü. Gün sonu "kaydet" kararında yemek kartı ve (POS toplamına dahil olmayan) online satış, tanımlı kanal hesabına `CARD_SALE` olarak yazılır: gelir +, bekleyen alacak +. Şubeye özel hesap önce, yoksa işletme geneli hesap kullanılır. Kanal hesabı yoksa tutar eskisi gibi inceleme kaydına düşer (havale ve veresiye her zaman incelemeye). Satış ve ödeme ikinci gelir oluşturmaz.
- **Banka eşleşmesi:** ekstredeki toplu ödeme, ödeme süresini (`settlementDays`) doldurmuş açık günlerle **en eski günden başlayarak** ardışık eşleşir (en çok 45 gün). Oran biliniyorsa komisyon oranı + 5 puan, bilinmiyorsa yemek kartında %15, online platformda %40 üst sınırı ve yalnız uygun günlerin tamamı aday olur. Kanal sınırı: kart %20, yemek kartı %30, online %50. Eşleşmede bekleyen alacak brüt kadar kapanır, banka net kadar artar, fark komisyon gideri olarak **bir kez** yazılır. Yalnız tarih ve tutarla otomatik kayıt yapılmaz: öneri onaylı aktarımla kesinleşir. Aynı dosya ikinci kez ek hareket üretmez.
- **Gecikme:** kart için mevcut kural (2 gün, cihaz süresi varsa süre+1). Yemek kartı/online için `settlementDays + 3` gün (süre yoksa 30+3). Aşan alacak Kontrol ve mutabakat kuyruğunda "ödeme süresi aşıldı" olarak görünür; ay sonu POS kapanış kontrolü yalnız kart hesaplarına uygulanır.
- **Nakit tahmini:** açık her satış günü `tarih + settlementDays` gününde beklenen giriş (geçmişte kalan yarın) olarak ESTIMATED eklenir; süre bilinmiyorsa 30 gün varsayılır ve eksik bilgi notu gösterilir. Kullanılabilir nakde eklenmez.
- **Testler:** `packages/core/test/pos.test.ts` (F3 bölümü), `apps/api/test/f3-tahsilat-kanali.test.ts` (tanım/doğrulama, 30 günlük yemek kartı ödemesi 27.600 net → brüt 30.000, komisyon 2.400, mükerrer dosya; online gecikme ve tahmin; gün sonu kanal kaydı).

## 4zf10. Tutar bazlı onay limiti (sistem zinciri F10; `app_user.approvalLimit`, `PUT /api/kullanicilar/:id/onay-limiti`)

- **Varsayılan sınırsız:** limit boşsa (NULL) bugünkü davranış aynen sürer. Limit tutarlarını kullanıcı belirler; sistemde hazır tutar yoktur.
- **Kim ayarlar:** yalnız merkez yöneticisi (Kullanıcılar › Onay limiti). Patron ve şube personeline verilmez. Her değişiklik denetim kaydına önce/sonra değeriyle yazılır. Limit her işlemde kullanıcı kaydından okunur: değişiklik açık oturumda hemen geçerlidir.
- **Neye uygulanır (işlem başına, mutlak tutar):** şube masrafı onayı, personel masraf iadesi ödemesi, gelen e-Fatura onayı; doğrudan girilen peşin/vadeli gider ve maliyet, borç ödemesi ve elden nakit çıkışı (`/api/hareketler`); kasa defteri günlük girişindeki her gider satırı ve elden çıkış.
- **Neye uygulanmaz:** satış, tahsilat, açılış, hesaplar arası transfer, gün sonu satış kararı, banka ekstresi eşleştirmesi, kredi taksiti (ayrı karar beklenir).
- **Limit üstü:** sunucu 403 `APPROVAL_LIMIT` döner (tutar ve limit), kayıt oluşmaz; şube masrafı "Onay bekliyor" durumunda kalır ve listede "Onay limitinizin üzerinde" görünür. Daha yüksek limitli (veya sınırsız) onaylayıcı kesinleştirir. Kesinleşen kayıt değişmez.
- **Testler:** `apps/api/test/f10-onay-limiti.test.ts`, `apps/web/e2e/f10-onay-limiti.spec.ts`.

## 4zf4. Tedarikçi ödeme planı (sistem zinciri F4; `payment_plan_installment`, `GET/PUT/DELETE /api/odeme-plani/:journalId`)

- **Ne yapar:** tek borç satırlı bir borç kaydının (vadeli gider/maliyet, onaylanmış gelen fatura) tutarını tarihli taksitlere böler. Yalnız vade dağılımıdır: defter, gider, cari bakiye ve KDV değişmez.
- **Kurallar:** 2–60 taksit; vadeler kayıt tarihinden önce olamaz, artan sırada ve farklı günlerde; tutarlar > 0 ve toplamı borç tutarına kuruşu kuruşuna eşit. Ters kaydı yapılmış kayda ve satış/tahsilat kaydına plan kurulmaz. Kurma, değiştirme ve kaldırma "Onay" izni ister; denetim kaydı önce/sonra taksitleri tutar. Patron göremez.
- **Etkisi:** ödenecekler (her taksit ayrı satır, "Taksit i/n"), cari ve grup yaşlandırması, 7/30/90 gün nakit tahmini ve vade hatırlatmaları taksit vadelerini kullanır. Ödemeler aynı caride en eski açık kalemden (FIFO) düşer; kısmi ödeme ilk taksiti kısmen kapatabilir. Plan kaldırılınca kayıt tek vadesine döner.
- **Testler:** `apps/api/test/f4-odeme-plani.test.ts` (12.000 → 3 × 4.000; 5.000 ödeme → 2. taksitte 3.000 kalır; tahmin 7.000; doğrulama, yetki, kaldırma), `apps/web/e2e/f4-odeme-plani.spec.ts`.

## 4zf9. Aylık mali müşavir mutabakatı (sistem zinciri F9 iskeleti; `accountant_recon_line`, `/api/musavir-mutabakati`, ekran Ay sonu › Müşavir mutabakatı)

- **Ölçüler (işletme ve ay):** net satış, satılan ürün/hizmet maliyeti, faaliyet giderleri (ay toplamı, kayıt tarihine göre); ay sonu kasa+banka, ticari alacak, ticari borç (ay sonu bakiyesi); ay sonu stok değeri (kaynak HolyCup Master bağlanana kadar "Kaynak yok", sıfır gösterilmez).
- **Sistem değeri (faturalı taban):** defterden her açılışta hesaplanır, saklanmaz. Faturasız kayıtlar ve belgesiz kasalar resmî kayıtta yer almadığı için tabana girmez, ayrıca toplam olarak gösterilir. Net satış = −gelir − iade/indirim (bir kez). Para birimi TRY.
- **Resmî değer:** Luca mizanından elle girilir (müşavirin istediği biçim netleşince otomatik aktarım). Fark = sistem − resmî. Durum: Mutabık (fark 0,00), Fark açıklandı (açıklama var), Fark açıklanmadı, Resmî değer girilmedi, Kaynak yok.
- **Yetki:** işletmenin tamamını gören merkez kullanıcısı görür; giriş "Onay" izni ister; patron göremez. Her kayıt denetim kaydına yazılır. CSV dışa aktarım (tr-TR sayı, `;` ayırıcı) yalnız bu ölçüleri içerir; satır detayı, kişi veya hesap numarası yoktur.
- **Sınır:** yönetimsel karşılaştırmadır; resmî beyan veya yasal konsolidasyon iddiası değildir.
- **Testler:** `apps/api/test/f9-musavir-mutabakati.test.ts`, `apps/web/e2e/f9-musavir-mutabakati.spec.ts`.
