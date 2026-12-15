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
- **Gruplama:** para satırı, aynı kaydın karşı satırlarından gruplanır: satış (gelir kaynağı/kalemi), tahsilat (kira tahsilatı ayrı etiket), patrondan gelen / patrona teslim (`OWNER`), gelen/giden transfer (karşı hesap adı), POS geçişi, kredi, avans, açılış, sayım fazlası/eksiği; giderler kalemin **kasa grubu**na göre: Faturalar (elektrik, su, doğalgaz, iletişim), Ödenen kira, Maaş, Malzeme ve maliyet, Diğer masraflar; vadeli gider ödemesi "Borç ve fatura ödemesi". Kasa grubu gider kalemleri ekranında değiştirilebilir; kayıtları değiştirmez.
- **Ters kayıt:** ilk kaydın grubunda eksi tutar olarak görünür (ör. ters çevrilen patrona teslim "Patrondan gelen" olmaz).
- **Karşılaştırma:** içinde bulunulan ay ile önceki ayın aynı gün aralığı, ayrıca önceki ayın tamamı; geçmiş ay seçilirse tam ay, önceki tam ayla. Tüm tutarlar dönem toplamıdır. Önceki değer sıfırsa yüzde üretilmez.
- **Tahmini ay sonu:** yalnız içinde bulunulan ayda; bu ay ödemesi olan ve henüz girilmemiş masraf kartlarının tutarı (tutarı bilinmeyen kart toplama girmez, sayısı gösterilir) şu anki kalandan düşülür. Masraf kartında ödeme hesabı olmadığından bu kasadan ödeneceği varsayılır ve "Tahmini" etiketiyle ayrı gösterilir; kesin kalanla toplanmaz.
- **Patrona teslim / patrondan gelen:** `OWNER` (ortak/patron cari hesabı) türüne yazılır; gelir, gider, maliyet veya faaliyet sonucu değildir. Kullanılabilir nakdi azaltır/artırır.
- **Belgesiz (faturasız) kasa:** yalnız kasa hesabı işaretlenebilir (merkez yöneticisi + "Belgesiz kasalar" izni). Bu kasaya dokunan kayıt, aksi seçilmedikçe faturasız (`journal.invoiceless`) yazılır; faturasız kayıt eksik belge listesine düşmez. Faturasız işareti kayıtla yazılır, sonradan değişmez (ters kayıt ilk kaydın işaretini taşır).
- **Yetki:** belgesiz kasanın defteri, hareket ayrıntısı, hesap hareketleri ve yeni kaydı "Belgesiz kasalar" (`informal_cash`) izni ister; izni olmayanın hareket listesi ve kaynak kayıt listesinden bu kayıtlar çıkarılır (kaynak listesinde gizlenen kayıt sayısı bildirilir). **Toplamlar (panel, kullanılabilir nakit, gelir, gider) herkes için aynıdır**; grup rakamı bölünmez. Patron Özeti yalnız belgesiz kasaların toplam bakiyesi, giren/çıkan toplamı ve patrona teslim edilen net tutarı gösterir; hesap adı ve satır göstermez.
- **Günlük kasa girişi:** gelirler (gelir kaynağıyla), masraflar (gider kalemi veya bu ayın masraf kartı), patrona teslim / patrondan gelen ve sayım tek veritabanı işleminde yazılır; biri hata verirse hiçbiri yazılmaz. Aynı form anahtarıyla tekrar gönderim yeni hareket ve ikinci sayım üretmez. Maaş bu formdan girilmez (bordro izni ve personel seçimi gerekir). Gelecek tarih reddedilir.
- **Eksik veri:** hareket yoksa sıfır değil "hareket yok" gösterilir; sayım girilmemişse uyarı verilir.

## 5. Merkez ve dağıtım

- Şube zorunlu değildir. Şubesiz satırlar `allocation` alanıyla **CENTER** (gerçekten merkeze ait) veya **UNALLOCATED** (henüz dağıtılmamış) olarak işaretlenir ve panelde ayrı satırlarda görünür.
- Dağıtılmış ve dağıtılmamış görünümler üst üste toplanmaz. Ortak gider dağıtımı (paket 6) toplamı korur.

## 6. Dönem ve karşılaştırma

- Varsayılan: içinde bulunulan ayın 1'inden bugüne, önceki ayın aynı gün aralığıyla. Önceki ayda o gün yoksa ay sonu alınır.
- Tam ay: seçilen ay ile önceki tam ay.
- Aylık seri: veri olmayan ay "eksik" (boş), sıfır değil; içinde bulunulan ay "kısmi" işaretlenir.

## 7. İçe aktarım

- Aynı dosya (SHA-256 özeti) ve aynı satır (hesap + tarih + tutar + referans + açıklama + aynı dosyadaki tekrar sırası) ikinci kez finansal hareket üretmez.
- Yalnız tarih ve tutar eşleşmesiyle otomatik birleştirme yapılmaz. Banka girişleri varsayılan olarak **tahsilat** (alacak kapatma), çıkışları **borç ödemesi** olarak önerilir; böylece satış kaydıyla aynı ekonomik olay ikinci gelir oluşturmaz. Kullanıcı satır bazında değiştirebilir.
- Belirsiz sayı biçimi (ör. `1,234`) ve geçersiz tarih satırı hatalı satır raporuna düşer.
- Başlık satırı ilk 20 satırda bilinen sütun adlarıyla en çok eşleşen satırdır (banka ekstrelerindeki unvan/hesap satırları atlanır); kullanıcı elle de seçebilir. Excel'de veri içeren ilk görünür sayfa okunur ya da sayfa adı seçilir. Eski `.xls` desteklenmez.
- **Kayıtlı şablon:** eşleme, başlıklar, başlık satırı ve kaynak türü adlı şablon olarak saklanır. Başlıkları birebir aynı (sıra farkı önemsiz) dosyada şablon kendiliğinden uygulanır. Şablon parmak izini değiştirmez; mükerrer koruması aynen çalışır.
- **Satır türü (2026-12-14):** her geçerli satır ayrı olarak *alacak tahsilatı* / *satış geliri* (giriş) ya da *borç ödemesi* / *gider + kalem* (çıkış) veya *aktarma* olarak işaretlenebilir; seçilmeyen satır 3. adımdaki genel ayarla kaydedilir. Yön denetlenir (giriş gider olamaz). Gider kalemi yalnız yönetilen listeden seçilir. *Aktarma* seçilen satır finansal hareket üretmez, parmak izi saklanmaz (dosya tekrar yüklenirse yine sorulur); ödeme masraf kartı, kira veya personel ekranından girildiyse aynı ödemenin ikinci kez düşmemesi içindir.
- **Hesaplar arası transfer (satır türü):** satır karşı kasa/banka hesabıyla transfer olarak işaretlenebilir (aynı para birimi, kapsam içinde). Çıkış satırı bu hesaptan karşı hesaba, giriş satırı karşı hesaptan bu hesaba transfer kaydı ve dengeli yevmiye üretir; gelir/gider oluşmaz, grup nakdi değişmez. Farklı işletmenin hesabıysa firmalar arası transfer olarak doğrulanmamış açılır ve inceleme kuyruğuna düşer. Karşı hesabın ekstresi yüklendiğinde aynı gün, aynı hesap çifti ve tutardaki kayıtlı transfer için "Aktarma" **önerilir** (öneri görünür ve değiştirilebilir; kayıt birleştirilmez), transfer seçilmiş satırda aynı transfer varsa ayrıca uyarılır.
- **Öneri:** açıklama + referans (büyük harf ve Türkçe karaktersiz yazımlar sadeleştirilerek) anahtar kelimeyle taranır. Cari eşleşmesi önce gelir (tedarikçiye ödeme = borç ödemesi, müşteriden gelen = tahsilat). Banka masrafı/komisyon/BSMV, elektrik, su, doğalgaz, internet/telefon kalemi listede varsa gider önerilir; o kalem için işletmede etkin masraf kartı varsa gider önerilmez, iki kez düşme uyarısı verilir. KDV, muhtasar, stopaj, SGK, kredi taksiti ve maaşta gider önerilmez (uyarı); POS geçişi ve virman için ilgili ekrana yönlendiren uyarı verilir. Öneri ön izlemede görünür ve kullanıcı değiştirebilir; kullanıcının seçimi yeniden doğrulamada korunur. Öneri tutar/tarihle kayıt birleştirmez.
- **Cari sütunu:** dosyadaki ad, Cariler listesindeki adla harf/boşluk/noktalama farkı dışında birebir aynıysa satır o cariye bağlanır. Bulanık eşleştirme yapılmaz; eşleşmeyen satır cari atanmamış olarak aktarılır. Cari türü uymayan eşleşme (ör. tedarikçiden gelen para) bağlanmaz.

## 8. Doğrulama

`packages/core/test` (71 test), `apps/api/test/cashbook.test.ts` (kasa defteri, belgesiz kasa, günlük giriş), `apps/api/test/import-classify.test.ts` (satır türü), `apps/api/test/counterparty.test.ts` (cari, yaşlandırma, XLSX, şablon) ve `apps/api/test/acceptance.test.ts` CLAUDE.md §7'deki 10 senaryoyu sayısal olarak doğrular.
