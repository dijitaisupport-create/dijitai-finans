# Kararlar

Her karar: tarih, karar, gerekçe, geri dönüş koşulu. Geçici kararlar "geçici" olarak işaretlidir.

## 2026-12-11

1. **Bağımsız depo ve veritabanı.** `dijitaisupport-create/dijitai-finans` özel deposu, ayrı PostgreSQL veritabanı ve rolleri. Diğer Dijitai ürünleriyle kod, veritabanı, port veya servis paylaşılmaz.
2. **Yığın:** pnpm monorepo; NestJS 11 + Prisma 7.10 (`prisma-client` üreticisi, `@prisma/adapter-pg`), Next.js 16 + React 19, PostgreSQL 16, Node 22. Finans hesapları çerçeveden bağımsız `packages/core` içinde (birim test edilebilir, panel ve özet aynı motoru kullanır).
3. **Çok müşterili güvenlik:** tüm müşteri tablolarında `tenantId` zorunlu, bileşik `(tenantId, id)` yabancı anahtarlar, RLS politikaları. RLS `ENABLE` (FORCE değil): uygulama `NOBYPASSRLS` rolüyle çalışır, sahip rolü yalnız migration/sentetik veri içindir. Müşteri bağlamı `set_config(..., true)` ile **işlem kapsamlı**; havuzda taşınmadığı testle doğrulandı.
4. **Bütünlük veritabanında:** şube bağı çakışması (btree_gist exclusion), işletme bazında dengeli yevmiye (ertelenmiş tetikleyici), satır tarihi = yevmiye tarihi ve dönem kilidi, yevmiye/satır değişmezliği, başka işletmeden maaş engeli, şubesiz satırda `CENTER/UNALLOCATED` zorunluluğu. Uygulama rolünden `journal_line` UPDATE/DELETE hakkı alındı.
5. **Migration'lar elle yazılan SQL ile tamamlanır.** Prisma ilişkileri bileşik FK'leri modellemediğinden `prisma migrate dev` otomatik farkı SQL ile eklenen FK'leri silebilir. Yeni migration `--create-only` ile üretilir ve gözden geçirilir. Geliştirme veritabanı `db:reset-dev` ile kurulur (`prisma migrate reset` kullanılmaz).
6. **Defter modeli:** tek yönlü işaret (borç +, alacak −), sınırlı hesap türleri (FINANCIAL_RULES.md §2). Düzeltme yalnız ters kayıt; her kayıt idempotency anahtarı taşır.
7. **Kimlik:** merkezi Dijitai kimliği henüz yok → yerel e-posta/parola (scrypt), httpOnly JWT çerezi. Her istekte kullanıcı durumu ve `scopeVersion` yeniden okunur; kapsam değişince eski oturum geçersizdir. Merkezi kimlik sözleşmesi gelince sağlayıcı değiştirilecek (beklemede).
8. **Patron (OWNER):** hiçbir işlem izni yok; yalnız `/api/ozet` ucu, sabit boyut/ölçü kümesi, katı şema (bilinmeyen parametre reddedilir). Kapsamsız hesap girişte reddedilir. Arayüz doğrudan `/ozet`'e yönlendirir; merkez sayfaları sunucu tarafında da kapalıdır.
9. **Görev ayrımı:** işletmeler arası transferi giren kişi doğrulayamaz.
10. **Banka içe aktarım varsayılanı:** giriş = tahsilat (alacak kapatma), çıkış = borç ödemesi. Satış zaten kayıtlıysa ikinci gelir oluşmasın diye. Satır bazında değiştirilebilir.
11. **Otopark araç sayısı** pilotta satış kaydının notunda tutuluyor (geçici). Ayrı ölçü alanı paket 3'te.
12. **Sentetik veri:** yalnız geliştirme/test veritabanında; `pilot-sentetik` (5 işletme, 10 şube, 70 personel, 6 kira sözleşmesi, 12 ay) ve izolasyon için `ikinci-sentetik`. Hukuki kişi eşlemeleri "doğrulanmadı" durumunda; vergi kimliği/unvan uydurulmadı. Seed parolası yalnız geliştirme içindir.
13. **Veri kaynağı güncelliği:** `data_source.coveredThrough` işletme × kaynak türü (COSTS, BANK...). Maliyet kaynağı dönem sonunu kapsamıyorsa sonuç geçici.

## Tasarım (geçici görsel kararlar)

14. Onaylı ortak Dijitai bileşen paketi depoda yok → küçük yerel tema: `apps/web/styles/tokens.css` (renk, tipografi, boşluk, köşe, gölge) ve `components/ui`. Ortak paket gelince değiştirilecek.
15. Yalnız açık tema. Koyu tema yapılmadı (grafik paleti koyu yüzeyde ayrıca doğrulanmalı).
16. Grafik paleti: seri-1 `#257de0`, seri-2 `#f47230`; doğrulayıcıdan geçti, turuncunun kontrast uyarısı nedeniyle her grafikte tablo görünümü ve değer etiketleri var. Tek eksen, çift eksen yok.
17. Tutarlar sağa hizalı, `tabular-nums`; durum her zaman metin + ikonla (renk tek başına değil). Mobilde tablolar kontrollü yatay kaydırma kullanır.

## Yayın

18. Üretim hedefi kullanıcı kararıdır (CLAUDE.md §5 alt bölüm). Portlar 4100 (API) / 3100 (web), yalnız 127.0.0.1. Yedek: `age` + `rclone`; sunucu dışı sağlayıcı seçimi beklemede.
19. Web üretimde Next.js `standalone` çıktısıyla `node server.js` olarak çalışır; yerel testte `next start` kullanılır.

## 2026-12-12 — Dijitai ortak UX kalıpları
Kullanıcının ilettiği Dijitai tasarım notları (docs/DIJITAI_TASARIM_NOTLARI.md) esas alındı. Milla'daki kalıplar kod kopyalanmadan bu depodaki ortak bileşenlerle yeniden yazıldı: mükerrer gönderim koruması api katmanında (sunucudaki idempotencyKey'e ek), kritik onay `useConfirm`, aranabilir seçici `SearchSelect` (eşik 10), süreç notu `ProcedureNote`. Sekmeli iş merkezi uygulanmadı: grup paneli yönetim özeti olarak kalır, bekleyen işler mutabakat kuyruğundadır.

## 2026-12-12 — Dijitai Kurumsal Kimlik ve Tasarım Standardı V1.0 uygulandı
Kaynak: kullanıcının yüklediği `docs/DIJITAI-KURUMSAL-TASARIM-STANDARDI-V1.0.md` ve orijinal logo (`assets/brand/dijitailogo.pdf`, Illustrator vektör PDF).
- Logo: PDF'den yeniden çizilmeden SVG'ye dönüştürüldü (`apps/web/public/brand/dijitai-logo.svg`), yalnız boş kenar kırpıldı. Geometri, renk ve "ai" gradyanı orijinaldir.
- Koyu zemin varyantı: kullanıcı 2026-12-12'de beyaz plakayı reddetti ve "dijit" kısmının beyaz yapılmasını onayladı. `dijitai-logo-beyaz.svg` yalnız lacivert dolguların beyaza çevrilmesiyle üretildi; "ai" gradyanı ve geometri aynı. Dizilim dijitai.tr/yonetim'deki gibi: logo, ince mor ayırıcı, eşit görsel yükseklikte "Finans" (Manrope 800). Giriş ekranı dijitai.tr/yonetim düzeninde iki bölmeli (lacivert-mor marka alanı + form); düzen cihazdaki oturumun claude/kurumsal-kimlik dalından (9af18f2) bu dala taşındı, o dal artık gerekli değil. (dijitai.tr bu ortamın ağından erişilemediği için sayfa doğrudan incelenmedi; kullanıcının tarifine göre uygulandı.)
- **Fark:** logodaki lacivert ≈ #0A1327, standarttaki `brand.navy` #15182F. Logo değiştirilmedi; arayüz tokenı standarttaki değerdir. Mor da logoda gradyandır (≈ #6A00F8 → #5F00E3), arayüz tokenı #7044D7. Kaynakla doğrulanmalı.
- Renkler: standart §3 tokenları `--dj-*` adlarıyla eşlendi; eski geçici mavi tema (#1c4fc4) kaldırıldı. Kontrast ölçümü tokens.css başında (tümü AA üstü).
- Koyu tema: standarttaki ayrı değerler; Açık / Koyu / Sistem seçimi menüde, tercih yalnız `localStorage['dj-tema']` (hassas veri değil). Varsayılan açık.
- Yazı tipi: Manrope (başlık) ve Inter (arayüz, KPI) @fontsource-variable paketleriyle yerelden (OFL-1.1), latin-ext dahil.
- Kabuk: 248 px lacivert menü, gruplu (Genel bakış / İşlemler / Kontrol / Tanımlar), aktif öğede mor gösterge; Patron Özeti'nde menüsüz lacivert üst çubuk ve "Dijitai | Finans Kontrol Merkezi" adı.
- Uygulanmayan: Lucide ikon seti (menü etiketleri görünür olduğu için ertelendi), grafik serisi renkleri (dataviz doğrulamasından geçmiş palet korundu; marka moruna geçiş ayrıca doğrulanmalı), kompakt 72 px menü.


## 2026-12-12 — Cariler, borç/alacak, XLSX ve aktarım şablonları
- Cari müşteri bazında (işletmeden bağımsız) tek kart; bakiyeler kullanıcının işletme kapsamına göre süzülür. Aynı firma birden çok işletmeyle çalışabilir.
- Yaşlandırma saklanmaz, her istekte defterden FIFO ile hesaplanır (tek doğruluk kaynağı defter). Açık kalem eşleştirme (fatura bazlı kapama) ileride gerekirse ayrı paket.
- Vadeli satışta cari zorunlu; diğer borç/alacak türlerinde isteğe bağlı (eski ve aktarılan kayıtlar "cari atanmamış" görünür).
- Vergi no yalnız 10 haneli VKN; T.C. kimlik numarası kişisel veri olduğu için alınmıyor.
- Aktarımda cari adı yalnız birebir (normalleştirilmiş) eşleşir; benzer ad önerisi bilinçli olarak yok.
- Şablon otomatik seçimi yalnız başlık kümesi birebir aynıysa; aksi halde başlık önerisi.
- Sentetik veride kiracılar cari olarak açıldı (kira tahakkuk/tahsilat bağlı, vade ayın 5'i); gider tahakkuklarına 20/30 gün sentetik vade verildi, tedarikçi carisi yok (cari atanmamış görünür).

## 2026-12-12 — Masraf kartları ve yönetilen gider kalemleri
- Kullanıcı isteği: kira, elektrik, su gibi düzenli giderler için masraf kartı. Kart yalnız hatırlatma ve tahmin; gider gerçek fatura tutarıyla kaydedilince oluşur (tahmini gider rakamlara girmez).
- Kalemler serbest metinden yönetilen listeye geçti (kullanıcıya bildirildi). Geçmiş satırlardaki metin değiştirilmedi; migration kullanılmış kalemleri listeye ekledi, yeni kalemi yalnız merkez yöneticisi açar.
- Ödenen kira ayrı sözleşme modeli yerine sabit tutarlı masraf kartı (bitiş ayı = sözleşme bitişi). Kira artış/endeks kuralı yok; gerekirse ayrı paket.
- Maaş kalemi karta bağlanmaz (bordro izni ve personel kuralı korunur).
- Gecikmiş masraflar henüz inceleme kuyruğuna düşmüyor; takvimde "Vadesi geçti" olarak görünüyor.

## 2026-12-12 — e-Fatura: önce dosya, sonra NetteFatura servisi
- Kullanıcı NetteFatura (İşNet) kullanıyor; depo programındaki notlara göre İşNet resmi SOAP servisi IP + VKN eşlemesiyle (şifresiz) çalışıyor. Servis erişimi (212.21.100.124 için IP eşlemesi, test ortamı, arayüz dokümanı) gelene kadar UBL-TR XML/ZIP dosya aktarımı kuruldu. Servis adaptörü aynı `e_invoice` havuzuna yazacak, yalnız okuyacak (fatura kesme yok). Depo programının kodu kopyalanmadı.
- KDV yönetimsel `VAT` satırında izlenir; gelir/gider vergi hariçtir ("Vergi dahil ve hariç tutarları karıştırma"). Bu bir KDV beyanı değildir.
- Onay elle: fatura gelmesi tek başına kayıt oluşturmaz. Giden faturada ikinci gelir riskine karşı ayrıca teyit istenir.
- IADE türü ve döviz faturaları muhasebe değerlendirmesi gerektirdiği için otomatik kaydedilmez.

## 2026-12-12 — Kiralar ve personel ekranları
- Kullanıcı firmaların, personelin, faturaların ve kiraların nerede izlendiğini sordu; kiralar ve personel için derli toplu ekran yoktu. Kiralar (alınan + ödenen) ve Personel ekranları eklendi.
- Kira tahakkuku elle/toplu düğmeyle yapılır, zamanlanmış otomatik tahakkuk yok (görev kuyruğu ihtiyaç olunca). Sözleşme kiracı carisine bağlandı; yoksa kiracı adıyla müşteri carisi açılır.
- Maaş dönemi için `journal.salaryPeriod`, kira dönemi için `journal.rentPeriod` ve kısmi tekil indeksler; değişmezlik tetikleyicisi bu alanları da korur.
- Personel listesinde ad/unvan merkez ekibine, maaş yalnız bordro iznine açık (finans çalışanlarında varsayılan kapalı).


### 2026-12-12 — Belgeler
- Belge içeriği şimdilik PostgreSQL'de ayrı `document_content` tablosunda (bytea) tutulur: tek yedek zinciri, RLS ve müşteri izolasyonu aynı kalır. Hacim büyürse (ör. toplam birkaç GB) şifreli nesne deposuna taşınması yeniden değerlendirilecek.
- Ayrı `documents` izni eklendi (CLAUDE.md: "Belge erişimini ayrı izinlerle sınırla"). Sentetik finans1 hesabında açık, finans2'de kapalı.
- İndirme yanıtı `attachment`, `nosniff`, `CSP sandbox`, `no-store`; her indirme denetim kaydına yazılır.

## 2026-12-12 — Günlük özette dil modeli yok
- Paket 7'nin "yapay zekâ önerileri" kısmı bu sürümde kurala dayalı yapıldı. Bir dil modeli API'sine finansal veri göndermek "dışarı veri aktarımı" sayılır ve CLAUDE.md'ye göre kullanıcı kararı gerektirir. Rakamlar hesap motorundan gelir; öneriler neden ve kaynak gösterir; işlem yapmaz. Dil modeli eklenirse yalnız toplulaştırılmış rakamlarla, kullanıcı onayı ve sağlayıcı seçimiyle eklenecek.

## 2026-12-13 — Yan menü sadeleştirildi (kullanıcı isteği)
- 27 bağlantı 5 gruba indirildi: Özet (Günlük özet, Grup Finans Paneli, Raporlar), Para (Banka ve kasa, Gelir ve gider, Borç ve alacak, Krediler), Ödemeler ve faturalar (e-Fatura, Masraf kartları, Kiralar, Personel ve maaş), Kontrol (Gün sonu, Ay sonu, Düzeltme geçmişi), Ayarlar (katlanır, açık kalması tarayıcıda hatırlanır).
- Aynı işin sayfaları menüde tek bağlantı, sayfanın üstünde sekme: Raporlar (Aylık karşılaştırma, Nakit tahmini, Bütçe, Şube kârlılığı, Patron Özeti önizleme), Banka ve kasa (Hesaplar, Para transferleri), Ay sonu (Kontrol ve mutabakat, Grup içi işlemler, Eksik belgeler, Ay kapanışı). Adresler değişmedi. Veri aktarımı Ayarlar'a taşındı.
- Henüz yapılmadı: sekmelerde bekleyen iş rozeti, "Hızlı ekle" düğmesi, kurulum bitince Kurulum rehberinin menüden kalkması.


## 2026-12-16 — Gayriresmi (faturasız) nakit kasaları ve kasa defteri (kullanıcı isteği, A–E onaylandı)
- Kullanıcı faturası kesilmeyen nakit akışı olan yerlerin (ör. otopark) gelen/giden parasının, masraflarının, kasada kalanın, ödenen fatura ve kiranın ve geçen ayla karşılaştırmanın sistemde izlenmesini istedi. Ürün yönetim amaçlıdır; bu kayıtlar resmî çıktı üretmez, vergi değerlendirmesi kullanıcının mali müşavirine bırakıldı (kullanıcıya söylendi).
- "Belgesiz kasa" kasa hesabının işaretidir (ayrı hesap türü değil): kasa sayımı, gün sonu, transfer ve tüm göstergeler aynen çalışır. Hareket düzeyinde ayrıca "faturasız" işareti vardır; normal kasadan fişsiz masraf da işaretlenebilir.
- Patrona teslim edilen / patrondan gelen para için yeni defter türü `OWNER`. Gider veya gelir yazılsaydı yönetimsel sonuç bozulurdu.
- Yeni izin `informal_cash` ("Belgesiz kasalar"): merkez yöneticisinde rol gereği açık, finans çalışanına kullanıcı ekranından verilir. İzin yalnız ayrıntıyı (defter, satırlar, kayıt girişi) sınırlar; grup toplamları herkes için aynı kalır, çünkü toplamları kişiye göre değiştirmek "güvenilir grup rakamı" ilkesini bozar. Gün sonu ekranı kasa toplamlarını izinden bağımsız gösterir (kontrol amaçlı); belgesiz kasada sayım girişi izin ister.
- Gelen paranın kaynağı için yönetilen liste (`income_source`); satış satırının kalemi olur. Gider kalemine kasa defteri grubu (`cashGroup`) eklendi; migration mevcut kalemleri ada göre gruplar, yönetici değiştirebilir.
- Masraf kartında ödeme hesabı yok; kasa defterindeki "tahmini ay sonu" bu yüzden açıkça varsayım olarak etiketlendi. Gerekirse karta "varsayılan ödeme hesabı" eklenebilir (sonraki iş).
- Sahada (otopark görevlisi) doğrudan giriş bu sürümde yok; girişleri merkez kullanıcıları yapar. Gerekirse yalnız kendi kasasına giriş yapabilen bir rol sonraki pakette eklenir.
- Açık soru: faturalı nakit satışta kasa defterine KDV dahil tutar mı girilmeli? Mevcut kural "Tutar (KDV hariç)"; belgesiz kasada KDV yoktur. Faturalı kasalar için kullanıcıyla netleştirilecek.
- Sentetik veri: OP-03 otoparkına ayrı "OP-03 Belgesiz Kasa" eklendi (günlük faturasız hasılat, haftalık fişsiz masraf ve patrona teslim). Mevcut kasalar değişmedi.

## 2026-12-16 — Firmasız nakit birimleri, "elden nakit" adlandırması ve cari görünümü (kullanıcı isteği)
- Kullanıcı firmaya bağlı olmayan, yalnız gelir-gider akışı olan yerlerin (ör. lunapark) firmasız girilmesini ve her birinin kendi carisinin izlenmesini istedi. Model: `business.standalone` yönetim birimi (ayrı tablo değil), çünkü tüm hareket, yetki, rapor ve RLS yapısı işletme kimliğine bağlı; yeni tablo bunların hepsini çoğaltırdı. Hukuki eşleme beklenmez, resmî çıktı üretilmez.
- Birim açılırken şube açılmaz (kasa şubesiz); hayali şube açtırma kuralı korunur. Kendi belgesiz kasası, "<ad> hasılatı" gelir kaynağı ve faaliyeti tek işlemde açılır. Birim ekleme merkez yöneticisi + tüm grup kapsamı + "Belgesiz kasalar" izni ister.
- "Cari" = birimin kasa defteri: hareket listesine satır satır "Kalan" ve devreden satırı eklendi. Ayrı cari hesap (counterparty) açılmadı; birim bir karşı taraf değil, kendi kasası olan bir yer.
- Kullanıcı "patrona teslim" ifadesini istemedi. `OWNER` hareketlerinin adı "Elden nakit çıkışı / Elden nakit girişi" oldu (yorumum: "nakit gelir" ifadesi satış hasılatı için kullanılır; elden alınan para gelir değil). Kod anahtarları (`OWNER_DRAW`, `OWNER_IN/OUT`) değişmedi; yayında bu türde kayıt yok.
- Ekranlar: İşletme ve şubeler sayfasına Firma ekle / Şube ekle / Firmasız nakit birimi ekle düğmeleri ve "Firmasız nakit birimleri" listesi (Carisini aç, Günlük giriş).

## 2026-12-16 — Faturalar ve masraflar, gider başlıkları, resmi/elden maaş (kullanıcı isteği)
- Menüde "Ödemeler ve faturalar" altında tek giriş "Faturalar ve masraflar": sekmeler Ödenecekler, Masraf kartları, Gider başlıkları, e-Fatura. Masraf kartı (düzenli gider) ile tek seferlik faturalar ayrı kaldı; sonuçlar Gider başlıkları ve Ödenecekler ekranında ortak değerlendirilir.
- Başlıklar yeni bir tablo değil, mevcut kalem grubunun (`cashGroup`) genişletilmesi: SGK, TAX (vergi/harç/aidat), MAINT (tadilat/bakım/temizlik), FEES (POS ve banka komisyonları) eklendi. Migration mevcut kalemleri ada göre yeniden gruplar ve "SGK işveren primi", "Tadilat" kalemlerini ekler. Kasa defteri de aynı başlıkları kullanır (Temizlik artık "Tadilat, bakım ve temizlik"te).
- Hatırlatma uygulama içi (Ödenecekler + Günlük özet). E-posta/SMS/push gönderimi dışarı veri gönderimi olduğundan eklenmedi; istenirse ayrı kararla.
- Fiyat farkı eşikleri: birim fiyat %15, fatura toplamı %30, masraf kartı sapması %20. Sabit kodlu; gerekirse ayara taşınır.
- İrsaliye: e-Faturadan okunur (DespatchDocumentReference), onayda düzeltilebilir. Stok girişi oluşturulmaz; depo modülüyle bağ Depo Operasyon sınır kararı verilene kadar açık. Borç ve ödeme takibi cari üzerinden yürür.
- Resmi/elden maaş: kartta resmi kısım, ödemede elden tutar ve kasa. Gider tek satır kalır (aynı maliyet iki kez düşülmez); yalnız para çıkışı iki hesaba bölünür. SGK elle girilir, hesaplanmaz.
- Cari ayrıntı: bu ay/geçen ay alınan-ödenen, güncel borç, sıradaki vade (FIFO), bağlı e-Fatura listesi. Ayrı "fatura" tablosu açılmadı; elle girilen vadeli giderler cari ekstresinde görünür.

- 2026-12-16: Aynı istek iki oturumda geliştirildi; kullanıcı cihaz sürümünü (Ödenecekler, gider başlıkları, fiyat uyarısı) + bulut PWA'sını seçti. Fatura/irsaliye no journal üzerinde, kayıtla yazılır, değişmez.

## 2026-12-16 — Paket 03 kararları
- **Fatura fiyat analizi:** karşılaştırma tabanı aynı tedarikçi + aynı para biriminin son (en çok) üç faturasının medyanıdır; önce aynı firma, yoksa diğer firma (işaretli). Etkin birim fiyat = iskonto sonrası satır tutarı ÷ temel birim miktarı. Uyarı için hem yüzde eşiği hem en küçük parasal etki (varsayılan 100 ₺) gerekir; yalnız miktar artışı fiyat uyarısı değildir. Eşikler müşteri bazında, yalnız merkez yöneticisi değiştirir, değişiklik denetim kaydına yazılır.
- **Bildirim mahremiyeti:** e-posta ve telefon bildirimi tutar, cari, kişi adı içermez ("Vadesi yaklaşan ödeme var" + bağlantı). Ayrıntı yalnız oturum açınca uygulama içinde görülür. Gerekçe: dış kanallar (e-posta sağlayıcısı, tarayıcı bildirim sunucuları) finansal veriyi taşımamalı.
- **Kanal kapsamı:** e-posta yalnız yöneticiye bildirim ve yönetici özeti için; telefon bildirimi vade hatırlatması, yöneticiye bildirim, beklenen fatura ve özet için; günlük gecikme listesi yalnız uygulama içi.
- **Test güvenliği:** üretim dışı ortamda taşıyıcı zorla `capture` (mesaj yalnız bellekte); üretimde `NOTIFY_TRANSPORT=live` ve kanal ayarı olmadan dış gönderim olmaz.
- **Servis çalışanı:** yalnız telefon bildirimi için; `fetch` olayı dinlenmez, önbellek yok. API yanıtları `Cache-Control: private, no-store`.
- **Bildirim sonlanması:** borç (FIFO ile) tamamen kapanınca veya masraf kartı kaydedilince bildirim "kapandı" olur, bekleyen dış teslimler iptal edilir. Kısmi ödemede hatırlatma kalan tutarla yapılır.

## 2026-12-16 — Paket 04 kararları (şube paneli, belge okuma, merkez onayı)
- **Şube personeli ayrı rol (`BRANCH_STAFF`):** merkez izni verilemez, kapsamı yalnız şube(ler)dir, merkez uçlarının tamamı kapalıdır (rol koruması varsayılan ret). Rolü sonradan değiştirilemez; gerekirse yeni hesap açılır.
- **QR giriş:** bağlantı yalnız şubeyi belirler, kimlik doğrulamaz; herkes kendi e-posta/parolasıyla girer (ortak parola yok). Belirteç 32 bayt rastgele, veritabanında yalnız SHA-256 özeti; bağlantı bir kez gösterilir, süreli ve iptal edilebilir. "QR zorunlu" açık şubede genel girişle şubeye girilmez. Cihaz, son kullanılan bağlantıyı yalnız yeniden giriş kolaylığı için saklar.
- **Kör sayım:** vardiya açılışı, devir ve gün sonunda personele sistemin beklediği tutar ve kasa bakiyesi gösterilmez. Fark merkez inceleme kuyruğuna düşer (vardiya açılış farkı, devir öncesi fark, devirde fark). Devir farkı deftere kayıt üretmez; gün sonu sayımı mevcut kasa sayımı akışını (sayım farkı kaydı) kullanır.
- **Kasa devri:** teslim eden sayar ve vardiyasını kapatır; teslim alan kendi sayımıyla onaylar (eşitse "kabul", değilse "farklı"). Teslim alınmadan devreden geri alabilir. Bir kasada aynı anda tek açık vardiya ve tek bekleyen devir (veritabanı tekil dizini).
- **Şube masrafı:** tek masraf limiti, günlük toplam limiti ve belge sınırı şube bazında, yalnız merkez yöneticisi değiştirir (varsayılan 0 = hepsi onaya). Personelin cebinden ödediği masraf her zaman onaya gider. Onay = tek gider kaydı (aynı gelir/gider motoru, tekil anahtar `branch-expense:<id>`); tutar onayda değiştirilemez, gider başlığı düzeltilebilir. Şube personeli en çok 7 gün geriye masraf girebilir.
- **Geri ödeme:** personelin cebinden yaptığı masraf onayda gider + personele borç olur; geri ödeme borç ödemesidir (ikinci gider yok), kısmi olabilir, fazla ödeme reddedilir.
- **Belge okuma (OCR):** yalnız sunucuda yerel (tesseract.js + Türkçe dil verisi pakette); belge dışarı gönderilmez. Varsayılan kapalı (`ocrProvider=none`), Bağlantılar ekranından açılır. Aylık sayfa sınırı ve sayfa başı iç maliyet (yönetici girer, uydurulmaz) ile kullanım izlenir. PDF okunmaz. Okunan tutar ve tür yalnız öneridir; kullanıcının seçtiği tür değiştirilmez.
- **Mükerrer belge:** aynı dosya (SHA-256) müşteri genelinde ikinci kez yüklenemez. Farklı dosyada aynı tür + belge no + toplam + vergi no "benzer belge" olarak işaretlenir ve incelemeye düşer; otomatik silme/birleştirme yok. TCKN okunmaz.
- **SMTP/VAPID:** Ayarlar › Kontrol ve bildirim ayarları › Bağlantılar. Sırlar AES-256-GCM ile (`SECRETS_KEY`, müşteri kimliği ek veri) şifreli saklanır, ekrana geri döndürülmez. Ortam değişkeni varsa ekrandakinin önüne geçer. Dış gönderim için üretim + `NOTIFY_TRANSPORT=live` + ekranda "dışarı gönderim açık" üçü birden gerekir. Deneme e-postası yalnız yöneticinin kendi adresine.
- **Menü:** yeni üst grup açılmadı. Kontrol › "Şube operasyonu" (Masraf onayları, Şube belgeleri, Şube performansı); Ayarlar › İşletme ve şubeler › "Şube ayarları ve QR giriş". Şube paneli `/sube` merkez kabuğunun dışında, telefon öncelikli.
- **OCR özellik bayrağı ve zorunlu kontrol (kullanıcı kararı, 2026-12-16 pilot yayın onayı):** `OCR_ENABLED` (varsayılan `off`) sunucu düzeyinde; kapalıyken kuyruk çalışmaz, ekrandan açılamaz. Gerçek belge doğruluk testi tamamlanana kadar okuma belge türünü değiştirmez; öneri (tür, tarih, toplam, belge no) Şube belgeleri ekranında "Öneriyi uygula / Yok say" ile kullanıcı kontrolünden geçer. Benzer belge işareti yalnız inceleme uyarısıdır.

## 2026-12-16 — Paket 05 kararları
- **Gün sonu satışı merkez onayıyla yazılır; kasa sayımı bekletilir.** Satış yazılmadan yapılan sayım, günün nakit satışını sahte sayım farkı yapıyordu. Z raporu girilen gün sonunda sayım, satış kararı ve o güne ait nakit teslimi tamamlanınca kaydedilir. Aynı gün için defterde satış varsa ikinci yazma açık onay ister.
- **Merkeze nakit teslimi = aynı işletme içi transfer.** Personel bildirir, merkez sayıp alır; transfer alınan tutarla yazılır, fark incelemeye düşer. Başka işletmeye teslim yok (grup içi işlem ayrıca).
- **Belgeden okunan masraf hiçbir zaman kendiliğinden kesinleşmez.**
- **Veri sağlığı:** eksik veri sıfır sayılmaz; sonucu etkileyen eksik varsa yönetimsel sonuç geçici. Uyarılar (kasa sayımı, banka, belge, POS) sonucu tek başına geçici yapmaz.
- **Entegrasyon durumu:** gerçek API çağrısı başarısı kaydı olmadan "Bağlı" yazılmaz; bu sürümde dış çağrı yapılmaz.
- **Bildirim tercihleri** yalnız dış kanalları sınırlar; uygulama içi her zaman açık. Deneme bildirimi tercihten etkilenmez ve yalnız isteyen kullanıcıya gider.
- **PWA:** ana ekrana ekleme önerisi yalnız "gösterme" işaretini cihazda saklar; finans verisi çevrimdışı saklanmaz (servis çalışanı fetch dinlemez).

## 2026-12-16 — Paket 05 yayın öncesi finansal kontroller (kullanıcı isteği 20:27 TSİ)
- Kasa sayımı değiştirilemez fiziksel sayım kaydı olarak saklanır (`physical_count`, tetikleyiciyle UPDATE/DELETE yasak; `cash_count` temel alanları da değiştirilemez).
- Kasa sayım farkı yetkili ("onay" izni) onayı olmadan deftere yazılmaz; onay farkı sayım gününe yazar, ret hiçbir şey yazmaz. Bekleyen farklar sonraki sayımın beklenen tutarına eklenir (çift sayım yok). Ret, daha yeni sayım varsa yapılamaz.
- Şube masraflarında kendiliğinden onay müşteri genelinde ana ayarla açılır; pilot varsayılanı kapalı. Şube limitleri ve günlük sınır altyapısı korunur.
- Canlı 6fc1bc2 salt okunur incelendi: finansal tablolar boş, hatalı kasa farkı kaydı yok; düzeltme gerekmedi.
- Atlanan e2e (kasa-defteri-aralik.spec.ts:44) yalnız masaüstü projesinde atlanır; mobil üst çubuk menüsü testidir ve mobil projede çalışır. Kritik finansal/yetki testi değildir.

## 2026-12-16 — Paket 06 kararları (Dijitai AI)
- "Dijitai AI" menüde Özet grubunda tek bağlantı, altı sekme; 5 menü grubu korunur. AI kontrol merkezi yalnız merkez yöneticisi; Dijitai AI tamamen merkez ekibine açık, patron ve şube personeline kapalı.
- Denetçiler kurala dayalıdır ve tutarları yalnız mevcut hesap uçlarından (panel, nakit tahmini, bütçe, personel, mutabakat, gün sonu, kârlılık, fatura analizi) alır. Model yalnız isteğe bağlı sade açıklama yazar; rakam üretmez, işlem tetiklemez.
- Bordro verisinden türeyen bulgular iki sürümde tutulur: PAYROLL (bordro izni olanlar) ve NO_PAYROLL (maaşsız hesap, bunu metinde söyler). Şirket belirtmeyen grup bulguları yalnız tüm kapsamlı kullanıcıya.
- Kapatılan bulgu (Çözüldü/Hatalı tespit) yeniden analizde açılmaz; koşul kalkınca bulgu pasifleşir, geri gelirse "yeniden görüldü" olayı yazılır. Erteleme süresi dolunca "Yeni"ye döner.
- Dışarı gidecek veri: isim/açıklama/cari/kullanıcı alanları atılır, e-posta, IBAN, 10–11 haneli kimlik ve telefon maskelenir; asistan yalnız niyet, dönem ve rakamları gönderir. Belge ve cari metinleri `untrusted()` ile ayıklanır; içlerindeki talimat niyet tespitini değiştirmez.
- Test modunda girilen fiyatla maliyet benzetimi yapılır (bütçe ayarını denemek için); gerçek ve benzetim harcamaları birbirinin bütçesini tüketmez.
- Analiz aynı müşteride aynı anda bir kez çalışır (süreç içi kilit; API tek süreçtir).
- Patron günlük bildirimi Patron Özeti'nin ay başından bugüne toplamlarıdır (net satış, yönetimsel sonuç, kullanılabilir nakit); bulgu, isim veya kalem içermez. Bildirim konusu "Günlük özet hazır".

## 2026-12-16 — Paket 07 kararları (finansal planlama)
- Gerçekleşen nakit: açılış bakiyeleri ve aynı işletmede hesaplar arası transfer hariç; kredi, ortak ve avans hareketleri "finansman" satırında, faaliyetle karıştırılmaz. Kısmi ödemelerde yalnız kalan tutar beklenir; ters kaydı olan hareket sayılmaz.
- Beklenen hareketler mevcut nakit tahmini motorundan gelir (ikinci motor yok): kesin = vadeli borç/alacak ve kredi taksiti; tahmini = masraf kartı, maaş, kira ve POS.
- Maliyet davranışı varsayılanı: satılan ürün/hizmet maliyeti ve POS komisyonu değişken, diğer faaliyet giderleri sabit. Merkez yöneticisi kalem bazında değiştirebilir. Başa baş yalnız geçmiş aylar için hesaplanır; maliyet kaydı eksikse "geçici".
- Patron planı nakit beklentisinde maaşı içerir (yoksa risk iyi görünür) ama maaş, SGK ve vergiyi tek "Personel, SGK ve vergi" toplamı olarak verir. Şube kırılımı yalnız net satış ve sonuç.
- Ortaklar ayrı izin (`partners`), varsayılan yalnız merkez yöneticisi. Ortak hareketleri EQUITY/PARTNER türlerinde, gelir/gider değildir. Kâr dağıtımı nakit hareketi değildir (ortağa borç doğar).
- Senaryolar yalnız hesap; `plan_scenario` tablosunda parametre saklanır, defter kaydı üretilmez.
- Anthropic bağdaştırıcısı (`@anthropic-ai/sdk`, model `claude-opus-5-5`) kodda hazır ama `AI_PROVIDER_CLIENTS=on` olmadan kayıtlı değil; açmak ayrı karar ve kullanıcı onayı ister. Sunucu tarafı yedek model (fallback) henüz eklenmedi; açmadan önce eklenmeli.
- Menü: Özet altında "Finansal planlama" (takvim, nakit tahmini, bütçe, başa baş, senaryolar); "Krediler" → "Krediler ve sermaye". Menü bağlantı sınırı 18.

## 2026-12-17 — Paket 08 kararları (şube gün sonu, POS, OCR)
- Gün sonu raporu şube + iş günü başına tektir (DB benzersiz anahtarı). Gün raporlandıktan sonra açık kalan vardiya yalnız kör sayımla kapanır; eski "Z toplamıyla kapat" yolu rapor varsa reddedilir (DAY_END_EXISTS). Vardiya devri gün sonundan ayrıdır.
- Gönderi idempotent: aynı istemci anahtarıyla ikinci gönderi yeni kayıt yaratmaz. Düzeltme gerekçe ister, önceki sürüm `day_end_revision`'da saklanır.
- Sayım anında beklenen kasa, gün sonu defter bakiyesinden sayımdan sonra olan nakit hareketleri geri alınarak bulunur; sonradan girilen teslim geçmiş sayımda sahte fark yaratmaz. Beklenen tutar personele hiçbir adımda gösterilmez.
- Kart satışı cihaz bazında Bekleyen POS'a yazılır; aynı günün satışı başka kaynakta (Genresman, merkez girişi) varsa "Satışları yaz" kapalıdır, merkez "doğrula" veya gerekçeyle "atla" seçer (çift gelir yok).
- Masraf ödeme kaynağı dört değerlidir (CASH, COMPANY_CARD, EMPLOYEE, CREDIT). Yalnız CASH kasayı düşürür (EXPENSE_PAID); diğerleri tahakkuk (EXPENSE_ACCRUED). CREDIT onayında cari zorunlu.
- OCR yalnız öneri üretir: terminal otomatik atanmaz, kullanıcının girdiği tutarın üstüne yazılmaz, mükerrer belge yalnız birebir aynı dosyada reddedilir; aynı tutarlı farklı fişler yalnız "olası mükerrer" önerisi alır. Çoklu KDV, iskonto, iade ve bölünmüş ödeme incelemeye düşer.
- Tutar girişi tr biçimlerini kabul eder (1.250,00 / 1250,00 / 1.250 → 1250); hem web hem API aynı normalleştirmeyi kullanır.
- Şube ana ekranında aynı eylem iki kez gösterilmez: "Sıradaki iş" kartı yalnız olağan dışı durumda (vardiya yok, devir, kapanış saati) görünür; kapanış saatinde "Gün sonu gir" yalnız kartta.
- Mobilde dar tablolar `dj-table-stack` ile kart görünümüne geçer (≤640 px); yatay kaydırma yok.

## 2026-12-17 — Paket 09 kararları (şube operasyonu, OCR, personel ve vardiya)
- Şube Yöneticisi ayrı rol değil, şube personeline verilen `branch_manager` izin profilidir (kullanıcı hesabı tek; QR girişi ve şube kapsamı aynı). Merkez rollerine verilemez. Yöneticinin kendi masrafı otomatik onaylanmaz.
- Personel vardiyası (`work_shift`) kasa vardiyasından (`shift`) tamamen ayrıdır; kasa açılışı çalışma kaydı sayılmaz, vardiya değişikliği kasa kayıtlarına dokunmaz.
- Saatler yerel duvar saati (Europe/Istanbul) olarak saat dilimsiz TIMESTAMP tutulur; gece yarısını geçen vardiya bitişi ertesi güne yazılır, en uzun vardiya 16 saat. Çakışma hem serviste hem veritabanında (EXCLUDE) engellenir.
- Geçici görevlendirme satırı personelin ana şubesinin programında durur (çalışılan şube ayrı alan); karşı şube yalnız okur. İşveren ve ana şube değişmez.
- İzinli güne çalışma yalnız açık onayla (`replaceLeave`) yazılır; bölünmüş vardiya mevcut satırları silmez.
- Varsayılan şablon molası 0 dk (yasal mola kuralı doğrulanmadı); şube ilk düzenlemede varsayılanları kendine kopyalar, müşteri varsayılanı değişmez.
- Bildirim yalnız uygulama içidir (hesabı karta bağlı personele); e-posta/SMS gönderilmez.
- Puantaj bilgi amaçlıdır: bordro hareketi, kesinti, yasal fazla mesai üretmez. Merkezin kontrol ettiği kayıt şubede kilitlenir.
- "Eksik personel" için asgari kadro verisi olmadığından yalnız planlı kimse yoksa işaretlenir; asgari kadro tanımı kullanıcı kararına bırakıldı.
- OCR: tek okuma sunucu genelinde veritabanı kirasıyla; varsayılan kip API içinde alt süreç (`inline`), ayrı servis hazır ama kurulmadı.

## 2026-12-17 — Paket 09 son tamamlamalar kararları (09.16–09.21)
- Kurum türü `counterparty.partyClass` TEXT + CHECK (TRADE, BANK, PUBLIC, OTHER) olarak eklendi; enum değil, böylece 5f3fbf4'e geri dönüşte şema uyumlu. Karşı taraf türü kayıttan türetilir (iç transfer > ortak > personel > grup şirketi > cari türü > kredi), ayrı tabloda saklanmaz.
- Ödeme durumu ile vade durumu ayrı alanlar; ödemeler belge bazında eşleşmediği için en eski belgeden kapanır (FIFO, yaşlandırmayla aynı kural). Peşin alışta ödenen kısım "aynı anda ödendi" sayılır.
- Ortağın şirket adına ödemesi tek istisnadır: hedef gider/maliyet ise şirketin gerçek gideri olarak yazılır (kasa değişmez, ortağa borç doğar); tedarikçi borcuysa cari borç kapanır. Diğer ortak türleri faaliyet sonucuna girmez. Ortak hareketleri hassas: rapor, özet ve kart `partners` izni ister; panel kartında isim yok.
- Personel ihtiyacında mola saati girilmemişse mola vardiyanın ortasına (15 dk'ya yuvarlı) yerleştirilir ve "tahmini" olarak işaretlenir. Kurallar gün bazında öncelikli: özel tarih, sonra belirli gün, sonra hafta içi/sonu. Tanım yoksa eksik uyarısı üretilmez.
- Personel kartından hesap: varsayılan ilk giriş tek kullanımlık davet bağlantısıdır (72 saat, yalnız sha256 özeti saklanır, yeni davet eskisini geçersiz kılar). Bağlantı uygulamadan e-postayla gönderilmez; yönetici kendisi iletir (dışarı veri gönderimi yok). Yalnız `manage_users` izinli merkez yöneticisi açar; sınırlı kapsamlı yönetici merkez yöneticisi hesabı açamaz.
- OCR test sonuçlarında örnek kaynağı (REAL/SYNTHETIC) zorunlu; eski kayıtlar UNKNOWN bölümünde kalır ve gerçek orana katılmaz.


## 2026-12-17 — Paket 09.23 kişisel QR kart ve hızlı giriş kararları (2026-12-18 dosyaya göre güncellendi)
- Kaynak: kullanıcının 09.23 dosyası (`docs/paket-09/09.23-QR-GIRIS-ISTEK.md`, 2026-12-18 01:25 TSİ). İlk sürümdeki (6942e52) farklı kararlar bu listeyle değişti.
- "Personel kartı kullanıcı hesabı açmaz": giriş kartı yalnız etkin şube personeli giriş hesabı olan personele verilir. Kart üretimi hesap veya izin açmaz (ilk sürümdeki "yalnız kartla giriş hesabı aç" seçeneği kaldırıldı). Merkez, finans ve patron hesapları kartla açılmaz.
- QR içeriği adres değildir: `DJF1.` + 32 rastgele baytın base64url hali (256 bit, sürümlü, opak). Ad, kullanıcı adı, şube, PIN veya otomatik giriş bağlantısı içermez. Yalnız sha256 özeti saklanır; içerik yalnız POST gövdesinde gider. Telefonun kamera uygulaması bir şey açamaz.
- Kart yalnız ilk üretimde (ve yenilemede) gösterilir. Yeniden basım = eski kart kalıcı iptal (yenilendi) + yeni kart. İptal edilen kart bir daha açılmaz; geçmişi korunur.
- Durumlar: etkinleştirme bekliyor, aktif, askıda, süresi doldu (14 gün içinde etkinleştirilmeyen), iptal (kayıp, yenilendi, işten ayrıldı, diğer). Geçici bekletme (10 dk'da 5 hata → 15 dk) ayrı alandır.
- PIN tam 6 hane; aynı rakam, sıralı, tekrar eden kalıplar, yıl ve gün-ay biçimi reddedilir. Merkez PIN'i göremez, yalnız sıfırlar (yeni etkinleştirme kodu); sıfırlama kart oturumlarını kapatır.
- Hata sınırı sunucuda: kart ve hesap birlikte (10 dk'da 5 → 15 dk), cihaz ayrıca (10 dk'da 15 → 15 dk). Yeniden okutma veya sayfa yenileme sınırı sıfırlamaz. 24 saatte ikinci bekletmede merkez yöneticilerine günde bir uyarı.
- Yetkili cihaz: tarayıcı WebCrypto ile dışa aktarılamayan ECDSA P-256 anahtarı üretir (IndexedDB). Sunucu her okutmada 60 sn'lik tek kullanımlık sınamanın imzasını doğrular. Çerez yalnız cihazı tanıtır; çerez kopyası anahtar olmadan işe yaramaz.
- Okutma → 3 dakikalık tek kullanımlık doğrulama isteği (cihaz, şube, müşteri, kart bağlı). Aynı tarama anahtarı (kamera kareleri, ağ tekrarı) aynı isteği döndürür; aynı deneme anahtarı aynı sonucu döndürür; eşzamanlı doğrulamalar satır kilidiyle sıralanır. Doğrulamadan önce kimlik gösterilmez (yalnız kartın son 4 karakteri).
- Ortak cihaz oturumu sunucu kaydıdır (`login_session`): şube ayarıyla ekran kilidi (varsayılan 2 dk, 1–30) ve kapanış (varsayılan 15 dk, 5–240). Kilitte yalnız PIN ile devam veya "Çıkış / Personel değiştir". Çıkış sunucu oturumunu kapatır, istemci önbelleğini temizler.
- Kart oturumunda şube yöneticisi izni kapalı gelir; parola veya geçiş anahtarıyla ek doğrulama açar, kilit veya çıkışla düşer.
- Şube personelinin geçiş anahtarıyla girişi (QR zorunlu şubede de) ve kart okutma, şube ayarı `quickLoginEnabled` açıkken çalışır; varsayılan kapalı. Merkez/finans/patron geçiş anahtarları yalnız ortam anahtarı `QUICK_LOGIN` ile yönetilir.
- Kart askıya alma acil işlem olduğundan merkez yöneticisinde kullanıcı yönetimi izni istemez; diğer kart ve cihaz işlemleri ister. Şube yöneticisi kendi ekibindeki kartı yalnız askıya alabilir (kayıp bildirimi).
- Personel pasife alınınca/ayrılınca kart kalıcı iptal (işten ayrıldı); hesap kapatılınca veya rol şube personeli dışına çıkınca kart iptal; yetki veya parola değişince açık oturumlar sunucuda kapanır; şube değişince kart oturumları kapanır.
- Giriş hareketleri sayaçları sunucu kayıtlarından: okutma = kabul edilen tekil tarama ("Uygulamada okutma"; dış kamera taramaları ölçülemez), başarılı kart girişi = kart sonrası yeni oturum (kilit açma hariç), başarısız doğrulama = her hatalı deneme, yarım kalan = vazgeçilen/süresi dolan/yeniden okutulan, reddedilen kart, tüm başarılı girişler (oturum başına bir kez). Dışa aktarım yok. Saklama süresi mevcut denetim kaydı politikasını izler; otomatik silme yok.
- Giriş girişleri puantaj, vardiya, kasa veya teslim kaydı oluşturmaz. Çevrimdışı kimlik doğrulama yok.
- Hız sınırı, cihaz sınamaları ve geçiş anahtarı sınamaları bellekte (tek API süreci). Birden çok süreçte paylaşılan depoya taşınmalı.
- Giriş hareketlerinde "Hatalı PIN" yalnız PIN hatalarıdır (giriş, kilit açma, PIN değiştirme); etkinleştirme kodu ve geçiş anahtarı hataları "Başarısız" içinde kalır. "Şüpheli giriş hareketleri" sabit, açıklanmış kurallardır (yapay zekâ veya puan yok); eşik aynı kartta dönemde 3 hatalı deneme. Parola girişindeki kapalı hesap denemeleri kart kuralına sayılmaz. Kart geçmişi dönemden bağımsız tüm yönetici işlemleridir.

## Ara paket 09.24–09.29 (2026-12-18)
- Kart okutma, giriş, kasa vardiyası ve mesai dört ayrı olaydır; mobil akışta biyometri, selfie, NFC, dinamik QR ve günlük PIN yok.
- Konum yalnız dokunuşta bir kez okunur; sunucu mesafeyi hesaplar, karar = mesafe ≤ yarıçap (hata payı eklenmez), doğruluk/yaş sınırı aşan ölçüm reddedilir. Saklanan: sonuç kodu ve yuvarlanmış mesafe; ham koordinat hiçbir tabloya, günlüğe veya önbelleğe yazılmaz.
- Telefon kimliği tarayıcıda üretilen anahtar (WebCrypto, ayrı "telefon" yuvası); sunucu açık anahtarı saklar. Cihaz kanıtı hatası 409 döner (401 girişe yönlendirdiği için).
- `wr_one_open` tekil kısıtı yalnız MOBILE kaynaklı kayıtlar için (canlıdaki eski yönetici kayıtları migration'ı bozmasın).
- Düzeltme talebi doğrudan mesai açmaz/kapatmaz; karar şube yöneticisi veya merkezde, kişi kendi talebine karar veremez.
- Dijitai Pass kartında ad/fotoğraf/PIN yok; devirde yeni sır, eski QR ve oturumlar kapanır. Logo yükleme yok (işletme adı ve rengi).
- Zimmet yalnız ad listesi; sorumluluklar yetki vermez. Sayım/fire için kaynak modül yok, görev metni olarak kalır.
- Beklenen teslimat mevcut mal kabulü kodunu kullanır (ikinci sistem yok); iptal teslimatı yeniden açar.
- Yeni özellikler şube bazında varsayılan kapalı (`staffMobileEnabled`, `geoClockEnabled`, `tasksEnabled`).

## Paket 09.30 (2026-12-18)
- Kasa işlemleri ayrı izin `branch_cash` (BRANCH_STAFF). Mesai herkese. Migration mevcut şube personeline verir; yeni hesaplarda varsayılan kapalı.
- Şube personeli geçiş anahtarı (biyometri) kullanmaz; merkez/yönetici akışı değişmedi.
- Konum: mesafe veya koordinat saklanmaz, yalnız sonuç kodu. Ölçüm sunucu sınamasından sonra alınmalı (eski ölçüm reddi).
- Çift mesai: kaynak ve şubeden bağımsız aralık çakışması veritabanında engellenir; açık kayıt 20 saat dolu sayılır.
- Dijitai Pass iki tür: QR (DP-, 09.23 korunur) ve NFC (DN-). NFC kartta numara/ad/QR yok. Logo yalnız PNG/JPEG/WEBP ≤256 KB (SVG yok); yazı kontrastı ≥4,5.
- NFC: UID kanıt değildir; imzalı + sayaçlı içerik + PIN. Hedef NTAG 424 DNA SUN (yazılmadı). Simülatör yalnız geliştirmede.
- Terminalde kimlik PIN'den sonra gösterilir; doğrulama 5 dk, tek kullanımlık, cihaza bağlı (sunucu belleğinde; tek süreç varsayımı).
- Sevkiyatın stok sahibi kayıtta sabitlenir: FINANS (tedarikçi → mal kabulü, stok bir kez) veya EXTERNAL (depo/HCM; burada stok/finans hareketi yok). Hasarlı ve fazla stoğa girmez.
- Ortak `Card` bileşeninde başlık kimliği `useId` ile üretilir (boşluklu başlıkların erişilebilir adı düzeldi).

## Paket 09.32 (2026-12-18)
- Unvan, departman, sistem yetkisi, sorumluluk, vardiya sorumluluğu ve geçici görevlendirme ayrı alanlardır; yalnız rol/izin yetki verir. Şube yöneticisi departman, kullanıcı ve izin uçlarına erişemez.
- Departman artık katalog (`department`); personel kartındaki serbest metin korunur ve katalogla eşlenir (büyük/küçük harf duyarsız).
- Asgari ihtiyaç görev veya departman içindir (ikisinden biri, DB kısıtı). Kişi aynı saat diliminde aynı hedef türünde bir kez sayılır.
- "Raporlu" (SICK_LEAVE) izinden ayrı vardiya türüdür. Geç kalma toleransı şube ayarı (varsayılan 10 dk). "Molada" gerçek kayıt olmadığından plana göredir.
- Uyarılar kayıt biriktirmez; her açılışta sabit anahtarla hesaplanır. "Gördüm" (şube, anahtar, gün) başına tek kayıt.
- İzin talebine talep eden ve izni alan karar veremez; şube yöneticisinin açtığı talebe merkez (CENTER_ADMIN veya bordro izni) karar verir. Çalışma vardiyası olan güne izin onayı reddedilir.
- Merkezden tanımlı 10 varsayılan şube sorumluluğu; açılış, kapanış, kasa ve vardiya sorumlusu kritik (merkez değiştirebilir).

## Paket 09.33 (2026-12-18)
- Mola ayrı tablo (`work_break`), mesai kaydına bağlı; konum istenmez, kayıtlı telefon imzası (`BREAK`) istenir. `work_record.breakMinutes` = kapanmış gerçek molaların toplamı; planlanan mola gerçekleşmiş sayılmaz. Aşım yalnız operasyonel uyarı.
- Açık molada mesai bitirme 409 `ACTIVE_BREAK` ile durur; onayla mola mesai sonunda kapanır (kaynak `SHIFT_END`).
- Unutulan mola mevcut `work_correction` akışıyla (tür `BREAK`); önceki/sonraki saat denetimde.
- İzin–vardiya çakışması: onay durur, yönetici açıkça "vardiyaları izne çevir" seçer; mesai kaydı veya başka şube vardiyası varsa onay yok. Onay modeli değişmedi (kendi talebi/izni ve yöneticinin açtığı talep merkeze).
- Sağlık raporu açıklaması ve belgesi yalnız merkez yöneticisi, bordro izni ve talep sahibi; belge ayrı tablo, içerik baytıyla tür doğrulama, ≤2 MB.
- Değişiklik bildiriminin tekrar anahtarı vardiyanın son durum özeti; değiş tokuş = iki satırı silip kişileri değiştirerek yeniden oluşturma (gerçekleşen kaydı varsa yok).
- Merkez kapsam kontrolü tek sorgu; önbellek ölçümsüz kurulmadı.

## 2026-12-19 — Paket 10
- Lisans sınırları yalnız yeni kayıt açmayı/etkinleştirmeyi durdurur; var olan kayıtlar asla kapatılmaz. Süre dolması yalnız uyarıdır. Değerler ticari karar olduğundan girilmedi (sınırsız).
- Sınırları uygulama değil, yalnız sahip rolüyle çalışan sunucu komutu değiştirir (uygulama rolü SELECT).
- Kota sayımında eşzamanlılık kilidi yok (en çok bir kayıt aşım riski kabul edildi).
- Felaket kurtarmada geri yükleme sahiplik ve haklarla yapılır (KEEP_OWNERSHIP=1); haftalık test sahipsiz kipte kalır.

## 2026-12-19 — Paket 10.1
- Paket 10'daki "kota sayımında kilit yok" kararı kaldırıldı: sınır tanımlıysa kontrol ve kayıt aynı işlemde, `pg_advisory_xact_lock(hashtext('quota:'||müşteri), kota_türü)` ile. Sınırsız müşteride kilit alınmaz.
- Paket 10'daki "felaket kurtarmada KEEP_OWNERSHIP=1" kararı düzeltildi: canlı yedekler `--no-privileges` ile alındığı için hak satırı içermiyordu. Bugünkü yedekler `DATA_ONLY=1` ile (kurulum betikleri + migration ile hazırlanan şemaya yalnız veri) açılır; yeni sürümden sonra yedek hakları da içerir. Hak satırı olmayan yedekte KEEP_OWNERSHIP durur.
- `finans_app` varsayılan tablo hakları kaldırıldı; her tablonun hakları migration'da açıkça verilir. Fazla haklar `20261231020000_paket_10_1_haklar` ile geri alınır; `deploy/sql/acl-check.sql` beklenen hakları denetler.
- Dosya alanı kotası aynı içeriği (sha256) bir kez sayar; belge, izin eki ve kart logosu dahil. Kaldırılmış belgeler alan kaplamaya devam eder (silme yok) ve ayrı gösterilir.
- Başarısız dosya yüklemeleri denetim kaydına neden koduyla yazılır; dosya adı yazılmaz.
- Kota dolduğunda kritik belgeler için ek pay ve eksik belge kuyruğu yalnız öneri; ticari kural kullanıcı onayı bekliyor. Lisansta merkez kullanıcısı sayacı da onay bekliyor.
- Gece yarısını geçen vardiya: dün başlayıp şu an süren vardiya ve açık mesai bugünün ekip merkezinde ve personel detayında görünür; ihtiyaç aralığı "şu an" karşılaştırması dakika bazında (22:45–01:45 desteklenir).

## 2026-12-24 — Dijitai Pass ↔ Adisyon bağlantısı (v1, yayında değil)
- Dijitai Pass, şube personelinin kimlik kartıdır (QR, ileride NFC + 6 haneli PIN). SSO veya müşteri sadakat uygulaması değildir.
- Adisyon sunucusu, merkez yöneticisinin ürettiği şube sınırlı anahtarla `POST /api/entegrasyon/adisyon/pass/dogrula` çağırır. Finans kimlik, ad, şube ve kasa/yönetici bayraklarını döner; oturum ve kayıt açmaz.
- Anahtar bir kez gösterilir ve yalnız özeti saklanır (integration_client). Arama SECURITY DEFINER `integration_client_lookup` ile yapılır, RLS korunur. Hatalı PIN, Finans'taki kart kilidine sayılır.
- NFC NOT_READY durumundadır (NTAG 424 yok). Sözleşme: docs/entegrasyon/ADISYON-DIJITAI-PASS-SOZLESMESI.md.

## 2026-12-25 — Uygulama simgesi (beklemede)
- Denenen df/F simgelerini (R1B, dF, df + halka grafik) kullanıcı onaylamadı. Kod, canlıdaki simgeye döndürüldü; yeni tasarım kullanıcı istediğinde ele alınacak.

## 2026-12-25 — Dijitai Pass sözleşmesi v2: personel ve Adisyon rolü Finans'tan
- Kullanıcı kararı: Pass'e bağlı şubelerde Adisyon personelini ve rolünü Finans belirler. v1'deki "Finans, Adisyon'daki yetkileri belirlemez" kuralı kalktı; Adisyon yalnız işletme sahibini yönetir.
- Rol şube başına (`employee_adisyon_role`): mudur, kasiyer, garson veya NULL (giremez). Varsayılan NULL; kasa/yönetici yetkisinden türetilmez. Yalnız "Kullanıcı yönetimi" izni olan merkez yöneticisi değiştirir, denetime yazılır.
- Rolü kaldırılan satır silinmez; kişi listede NULL rolle kalır. Böylece Adisyon boş liste (hata sayılır) görmeden erişimi kapatır.
- Ana şubesi değişen kişinin eski şubedeki rolü kendiliğinden NULL olur; yeni şubede rol elle seçilir.
- Listede `active`, kart doğrulamasıyla aynı kuralı izler: işten ayrılan, hesabı kapalı veya hesabı o şubede yetkisiz kişi `false`.

## 2026-12-25 — A7b Holy Cup Master gün cirosu kararları
- Yol Adisyon → Master → Finans; Master günü aktarım onayından sonra bir kez gönderir (kullanıcı kararı).
- Gelen ciro Z raporunun yerine geçer ve merkez onayına düşer; kendiliğinden deftere yazılmaz (kullanıcı kararı).
- Şube ve ödeme tipi eşlemesi Finans'ta yapılır; eşlenmemiş tip günü bekletir (kullanıcı kararı).
- Ayrı tablo (`external_day_revenue`): mevcut `DayEndReport` vardiya ve personel ister, dış kaynak için uygun değil.
- Karar sonrası gelen düzeltme defteri değiştirmez; inceleme açılır, elle kapatılır.
- Ciro brüt (KDV dahil) yazılır, mevcut gün sonu kuralıyla aynı; KDV hariç ve oran kırılımı bilgi olarak saklanır.
- Yemek kartı, F3'teki yemek kartı hesabına (bekleyen POS, MEAL_CARD kanalı) eşlenir; hesap tanımlı değilse "yalnız inceleme" seçilir.
