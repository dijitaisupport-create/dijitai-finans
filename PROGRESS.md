# İlerleme

Son güncelleme: 2026-12-11 (UTC). Çalışma dalı: `claude/ilk-surum`.

## 2026-12-25 — Firma kartı resmî bilgileri (yayında değil)
- İşletme ve şubeler ekranında firma başına resmî unvan, vergi numarası (sağlama hanesi denetimli), vergi dairesi, adres, e-posta. Aynı başlangıç tarihi = yazım düzeltmesi (önceki değer denetim kaydında), ileri tarih = tarihçeli yeni kayıt. "Doğrulandı" yalnız vergi numarası ve dairesi girilince, kullanıcının işaretiyle.
- Migration `20261231120000_firma_resmi_bilgi` (63., ekleyici). e-Fatura "bizim taraf" kontrolü artık tam numarayı kullanır.
- Testler: API 365 (3 atlandı), ilgili ekran testleri 21, tip ve hak denetimi temiz. Ekran testlerinin tamamı bu değişiklikten sonra koşulmadı; yayından önce koşulacak.
- Kurulum › Banka ve kasa hesapları formuna isteğe bağlı şube seçimi eklendi; sunucu, şubenin bağlı olmadığı firmada kasa açmayı reddeder. Canlı sürümde bu seçim yok, bu yüzden şube kasaları yayından sonra açılacak.
- Firmasız nakit birimi formuna faaliyet seçimi eklendi (otoparklar ortak Otopark faaliyetini kullanır). Canlıda yedi birim açıldı (Lunapark, Panshow, Atari, Sinema, Gölet, Şişme Balon, Kokoreç); beş otopark yayından sonra açılacak.
- Canlıda dört firma ve Kutsal Turizm'e bağlı iki şube (on-halic, on-macka) ekrandan açıldı; resmî bilgileri yayından sonra girilecek.

## 2026-12-25 — A7b gün cirosu + Dijitai Pass v2 birleşik sürümü (yayında değil)
- Canlı 01c3910 (A7b) ile Pass v2 birleştirildi. Canlıya göre tek yeni migration: `20261231110000_adisyon_rolu` (61→62, ekleyici).
- Testler: core 259, API 363 (3 atlandı), ekran 180. Ekran testlerinin ilk turunda 6 test düştü (birikmiş yerel veri ve üç zamanlama/seçici hassasiyeti); testler düzeltilip yerel veri sıfırlandıktan sonra ilgili dosyalar yeniden koşuldu ve geçti. Tip, lint ve hak denetimi temiz.
- Adisyon–Finans gerçek ortak denemesi bu birleşik sürümle henüz yapılmadı. Yayın: Master ve Adisyon ile birlikte, kullanıcının ayrıca onayıyla.

## Paket durumu (kullanıcının geliştirme sırası)

| # | Paket | Durum | Kanıt |
|---|---|---|---|
| 1 | Proje altyapısı ve bağımsız veritabanı | Tamam | Migration'lar, RLS, kısıtlı rol; güvenlik testleri |
| 2 | Dijitai Tasarım Dili ve ortak UI bileşenleri | Tamam (geçici tema) | `styles/tokens.css`, `components/ui`; DECISIONS §14–17 |
| 3 | Kullanıcı giriş ve yetkilendirme | Tamam (yerel sağlayıcı) | Kapsam, oturum geçersizleştirme, rol/izin testleri |
| 4 | Şirket, şube ve faaliyet yönetimi | Tamam | Çakışan şube bağı DB'de reddediliyor; hukuki eşleme doğrulama durumlu |
| 5 | Grup Finans Paneli | Tamam | Gerçek veri; bu ay/önceki ay aynı gün + tam ay; rakamdan kaynağa iniş |
| 6 | Patron Özeti | Tamam | `/api/ozet`; detay/dışa aktarım uçları kapalı; olumsuz testler |
| 7 | Gelir ve gider yönetimi | Tamam | Hareket formu (11 tür), ters kayıt |
| 8 | Banka ve kasa hareketleri | Tamam | Hesaplar, POS geçişi, kasa sayımı |
| 9 | Para transferleri | Tamam | İç transfer, işletmeler arası bağlı kayıt + doğrulama |
| 10 | Excel ve CSV aktarımı | Tamam (sentetik örnekle) | Ön izleme, eşleme önerisi, hatalı satır raporu, mükerrer engeli |
| 11 | Aylık karşılaştırmalar | Tamam | 12 aylık seri, eksik ay sıfırlanmaz |
| 12 | Finansal kontrol ve mutabakat altyapısı | Temel hazır | İnceleme kuyruğu, sorumlu atama, kasa sayım farkı, dönem kilidi |
| — | Yayın hazırlığı | Hazırlandı, yayın yok | DEPLOYMENT.md, `deploy/` |
| Z | Sistem zinciri F3, F10, F4, F9 (2026-12-24) | Kod tamam, yayında değil | Dal `claude/zincir-finans-f3-f10-f4-f9`, migration 56–59; rapor `docs/zincir/F3-F10-F4-F9-TESLIM-RAPORU.md`; core 259, API 358, e2e 174 |

## Test sonuçları (2026-12-11)

| Komut | Sonuç |
|---|---|
| `pnpm --filter @dijitai-finans/core test` | 41/41 geçti (2026-12-12) |
| `pnpm --filter @dijitai-finans/api test` (gerçek PostgreSQL 16, `finans_app` rolüyle) | 32/32 geçti (2026-12-12): §7 kabul 10/10, güvenlik/izolasyon 18/18, müşteri kurulumu 4/4 |
| `pnpm typecheck` / `pnpm lint` / `pnpm build` | Temiz / temiz / başarılı |
| `CHROME_PATH=/usr/bin/google-chrome pnpm test:e2e` | 12/12 geçti (6 akış × masaüstü 1440×900 + mobil 375×812) |
| Yedek → şifreli döküm → özet → geri yükleme testi (`deploy/scripts`, DRY_RUN, yerel) | Geçti: 14.139 yevmiye, dengesiz 0, çakışan bağ 0, ≈1 sn |

Masaüstü ve mobil ekran görüntüleri gözle kontrol edildi (panel, özet, hareketler, form, aktarım, hesaplar, transferler,
karşılaştırma, mutabakat, işletmeler): yatay taşma yok (otomatik kontrol), geniş tablolar kontrollü yatay kaydırmalı.

## Dijitai UX kabul listesi (ilk sürüm ekranları)

| Kriter | Durum |
|---|---|
| Ana görev ve sonraki adım anlaşılır, ana eylem görünür | Geçti (otomasyon ve inceleme; gerçek kullanıcı testi yapılmadı) |
| Gereksiz tekrar/tıklama azaltıldı | Geçti (varsayılan dönem, eşleme önerisi) |
| Öneri/ön doldurma gerekçeli, düzenlenebilir, uydurma yok | Geçti |
| Normal/boş/yükleme/hata/izin durumları | Geçti |
| Geçersiz giriş, mükerrer işlem, çakışma, kritik onay | Geçti (testli) |
| Veri, güvenlik, mahremiyet, yetki sınırları | Geçti (testli) |
| Klavye/odak/etiket/kontrast ve ekran boyutları | Kısmen: etiket ve boyutlar testli; kontrast ölçümü yalnız grafik paleti için yapıldı, ekran okuyucu ile elle test edilmedi |
| Testler çalıştırıldı, riskler bildirildi | Geçti |

Gerçek kullanıcı testi yapılmadı (otomasyonla yapılmış sayılmaz). **Yayın durumu: değerlendirilmedi** (sunucu ve kapasite ölçümü yok).

## 2026-12-12: sunucu ve kurulum hazırlığı

- Sunucu hazırlandı (SSH, güncelleme, güvenlik duvarı, fail2ban, host anahtarı yenileme, parola girişi kapalı). Ayrıntı DEPLOYMENT.md §3.
- İlk müşteri/yönetici betiği, `install-app.sh` adımları ve yerel kurulum provası (DEPLOYMENT.md §4). Provada 5 hata bulundu ve düzeltildi.
- Boş müşteride göstergeler artık "eksik" ve ilk adım ekranı gösteriliyor (masaüstü + mobil ekran görüntüsü kontrol edildi).

## Beklemedeki dış bağımlılıklar

- SSH erişimi kuruldu (2026-12-12, kullanıcının bilgisayarından `dijitai-deploy`), kapasite ölçüldü (DEPLOYMENT.md §3). Kurulum ve yayın onayı bekleniyor; DNS kaydı doğrulanmadı; kapasite ölçümü (`deploy/scripts/capacity-check.sh`), sunucu dışı yedek hedefi seçimi.
- Gerçek Luca, Genresman, banka ve e-Fatura örnek dosyaları (adaptörler şimdilik sentetik örnekle sınandı).
- Merkezi Dijitai kimlik sözleşmesi (şimdilik yerel sağlayıcı).
- Hukuki yapı doğrulaması (vergi kimliği, unvan, konsolidasyon kapsamı).

## Sonraki iş

1. Paket 3 (CLAUDE.md §6): kayıtlı aktarım şablonları, Luca/Genresman adaptör sözleşmeleri, cari ve borç/alacak yaşlandırma, eksik belge kuyruğu.
2. Paket 4: gün sonu POS/banka mutabakat ekranı, düzeltme geçmişi görünümü, dönem kapanış akışı.
3. İlk müşteri ve merkez yöneticisi hesabını üretimde oluşturan yönetim betiği.
4. Erişilebilirlik: axe ile otomatik tarama, koyu tema.
5. Kullanıcı yönetimi arayüzü (API hazır), bordro ekranı (API kuralı hazır).

## Yerel ortam notu

Geliştirme veritabanı: `pnpm --filter @dijitai-finans/api db:reset-dev` (yalnız localhost `*_dev`/`*_test`). Seed ≈ 90 sn.

### 2026-12-12 — Kurulum rehberi (/kurulum)
- API: `GET /api/kurulum/durum` (adım durumu yalnız gerçek kayıtlardan), `GET/POST /api/veri-kaynaklari` (kaynağın tam olduğu son gün beyanı; gelecek tarih 422, kapsam dışı 403, denetim kaydı). Faaliyet kodu addan üretilir (`activityCode`), aynı ada sahip ikinci faaliyet 409.
- Web: 9 adımlı rehber (işletme, şube, faaliyet, banka/kasa, açılış bakiyesi, kira, ilk aktarım, veri kaynakları, ekip/patron) satır içi formlarla; menüde "Kurulum rehberi"; boş panel buraya yönlendirir. Örnek CSV `apps/web/public/ornek/`.
- E2E için `apps/api/src/scripts/e2e-empty-tenant.ts` (yalnız localhost *_dev/_test) her çalıştırmada boş sentetik müşteri açar.
- Test: api 35/35, tip kontrolü ve lint temiz, Playwright 14/14 (masaüstü 1440 + mobil 375; yeni kurulum senaryosu dahil).
- Sıradaki: kurumsal görsel kimlik (logo dosyası bekleniyor), sunucuya yayın (kullanıcı onayıyla).

### 2026-12-12 — Dijitai tasarım notları uygulandı
- Kullanıcının ilettiği notlar `docs/DIJITAI_TASARIM_NOTLARI.md` olarak eklendi (uygulama durumu tablosu sonunda).
- Ortak bileşenler (`components/ui`): `SearchSelect` (10+ seçenekte arama, Türkçe küçük harf, çok kelimeli eşleşme, "X / Y seçenek", "Eşleşme yok; aramayı kısaltın."), `ProcedureNote`, `useConfirm` (sonuç + geri alma yolu + fiil+nesne düğme).
- `lib/api.ts`: aynı yöntem+adres+içerik sürerken ikinci istek gönderilmez; `html[data-saving]` gönder düğmelerini soluklaştırır.
- Kritik onay: aktarımı onayla/iptal et, dönemi kilitle, transferi doğrula/reddet, açılış bakiyesi. Buton metinleri: "Transferi doğrula/reddet", "İncelemeyi kapat".
- Süreç notu: aktarım, banka ve kasa, transferler, mutabakat.
- Test: tip kontrolü ve lint temiz; Playwright 14/14 (masaüstü + mobil; onay penceresinde vazgeç yolu dahil). SearchSelect'in arama kutusu sentetik veride 10 seçeneği aşan liste olmadığından tarayıcıda görülmedi (Test edilmedi).

### 2026-12-12 — Kurumsal kimlik (Standart V1.0)
- Logo SVG (orijinal PDF'den, yeniden çizilmeden), lacivert + mor tokenlar, koyu tema ve tema seçici, Manrope/Inter yerel, gruplu lacivert menü, "Dijitai | Finans Kontrol Merkezi" adı, giriş ekranında logo, Patron Özeti üst çubuğu. Ayrıntı ve farklar DECISIONS.md.
- Test: tip kontrolü ve lint temiz; Playwright 14/14; ekran kontrolü 1440 ve 375/360 px, açık ve koyu tema, sayfada yatay taşma yok.
- Açık: onaylı koyu zemin logo varyantı (şimdilik beyaz plaka), Lucide ikonları, grafik paletinde mor ana seri.

### 2026-12-12 13:35 — Yayın 4142f6b
- Kullanıcı onayıyla (`yeni sürümü yayınla`) release.sh ile yayınlandı: kurulum rehberi, tasarım kalıpları, kurumsal kimlik. Migration yok. Servisler active, /giris ve /api/saglik 200.
- Yayın öncesi elle pg_dump sunucuda (/var/backups/dijitai-finans/); sunucu dışı kopya yok.
- Not: release.sh nginx ayarını güncellemez; ssl_stapling satırları sunucuda hâlâ duruyor (zararsız uyarı). systemd web/api birimlerine SuccessExitStatus=143 eklendi (sonraki kurulumda install-app `surum` adımıyla uygulanır).

### 2026-12-12 — Panel ve menü görünüm düzeltmeleri (kullanıcı geri bildirimi)
- Menü: logo dizilimi menüye sığar (96 px), "Finans Kontrol Merkezi" tekrarı kaldırıldı, kullanıcı/tema/çıkış tek açılır profil alanında, koyu kaydırma çubuğu.
- Panel: kurulum tamamlanmamış ve kayıt yokken 11 "Eksik" kartı yerine "Kuruluma başlayın" kartı (zorunlu adım ilerlemesi, sıradaki adım vurgulu); başlık düğmesi "Kuruluma devam et". Kurulum bitmiş ama filtre kapsamı boşsa sade boş durum mesajı, kart yok.
- Geniş ekranda içerik 1760 px'e kadar genişler.
- Test: tip/lint temiz, Playwright 14/14 (kurulum testi başlangıç kartını ve kart yokluğunu doğrular).

### 2026-12-12 13:50 — Yayın 95ebd8b
- install-app.sh surum ile (systemd birimleri de güncellendi). Migration yok, servisler active, günlükte uyarı yok. Geri dönüş: release.sh 4142f6b.

### 2026-12-12 — Sunucu dışı yedek (Cloudflare R2) açıldı
- `deploy/scripts/setup-offsite-r2.sh` ile rclone.conf (640 root:dijitai-finans-backup) ve OFFSITE_TARGET yazıldı; iki alıcılı age şifreleme (sahip + restore-test.key).
- Sahip özel anahtarı kullanıcının bilgisayarına kopyalandı (özet eşleşti), sunucudaki kopya güvenli silindi. Kullanıcıdan ikinci güvenli kopya istendi.
- `install-app.sh yedek`: ilk yedek ve .sha256 R2'de, rclone check 0 fark; zamanlayıcılar günlük 03:30, pazar 05:00. Elle geri yükleme testi geçti (dengesiz kayıt 0, çakışan bağ 0).
- Onay bekleyen: yayın öncesi iki şifresiz elle dökümün silinmesi, `claude/kurumsal-kimlik` dalının silinmesi, isteğe bağlı healthchecks.io izleme.
- Sıradaki: XLSX aktarımı, kayıtlı aktarım şablonları, cari hesaplar, borç/alacak.

### 2026-12-12 — Paket 3 (kısmi): XLSX, kayıtlı şablonlar, cariler, borç/alacak
- Veri modeli: `counterparty`, `import_template`, `journal.dueDate`, `journal_line.counterpartyId` (yalnız RECEIVABLE/PAYABLE, bileşik FK, RLS), aktarımda sayfa/başlık satırı/şablon. Migration `20261212150000_counterparty_templates` elle yazıldı.
- Motor: vadeli satış, FIFO yaşlandırma (`core/aging.ts`), başlık satırı bulma, cari adı normalleştirme.
- API: `/cariler` (liste, ekle, düzenle/pasif, ekstre+yaşlandırma), `/borc-alacak`, `/aktarim/sablonlar`, `/aktarim/:id/sablon`; önizlemede `templateId`, `sheet`, `headerRow`.
- Ekranlar: Cariler, cari kartı (ekstre, yaşlandırma, düzenle/pasife al), Borç ve alacak (toplam, vadesi geçen, cari + cari atanmamış), aktarımda şablon seçimi/kaydı, gelişmiş sayfa/başlık, cari sütunu eşleşme durumu; hareket formunda vadeli satış, cari ve vade.
- Test: core 49/49, API 41/41 (yeni 6: yaşlandırma, kira, kurallar, patron/kapsam/başka müşteri, XLSX+şablon, hatalı dosyalar), tip/lint temiz, Playwright masaüstü+mobil (yeni cariler senaryosu dahil).
- Gerçek Luca/Genresman/banka örneği yok: şablon ve başlık bulma sentetik XLSX/CSV ile sınandı.
- Sıradaki: Luca/Genresman adaptör sütun önerileri (gerçek örnekle), e-Fatura listesi, eksik belge kuyruğu.

### 2026-12-12 — Toparlama ve masraf kartları
- Sunucu: şifresiz elle dökümler silindi (R2 yedeği doğrulandı), nginx ayarı depoyla eşitlendi, `claude/kurumsal-kimlik` dalı silindi (not `docs/arsiv`'de).
- Migration `20261212170000_recurring_expenses`: `expense_category` (yönetilen kalemler), `recurring_expense` (masraf kartı), `journal.recurringExpenseId/recurringPeriod` + dönem tekilliği; RLS, bileşik FK, silme yetkisi yok.
- API: `/gider-kalemleri`, `/masraf-kartlari` (liste/ekle/düzenle), `/masraf-kartlari/takvim`, `/masraf-kartlari/:id/kaydet`. Hareket girişinde kalem listeden zorunlu.
- Ekranlar: Masraf kartları (ay takvimi, beklenen/gerçekleşen/fark, tek adımda fatura kaydı, kart ekle/düzenle/pasife al), Gider kalemleri; hareket formunda kalem seçici.
- Sentetik veri: şube elektrik/su/ödenen kira ve işletme muhasebe kartları, mevcut aylık kayıtlar kartlara bağlı.
- Test: core 51/51, API 45/45, Playwright 22/22 (masaüstü + mobil), tip ve lint temiz.

### 2026-12-12 — e-Fatura (UBL-TR) dosya aktarımı
- Migration `20261212190000_e_invoice`: `LedgerKind` + VAT, `e_invoice` (ETTN müşteri bazında tekil, bileşik FK, RLS, silme yetkisi yok, POSTED ⇔ journalId kısıtı).
- Çekirdek: `core/ubl.ts` (DOCTYPE/ENTITY reddi, TCKN saklanmaz), `purchaseInvoice` / `salesInvoice`.
- API: `/e-fatura/yukle` (XML/ZIP, boyut ve adet sınırı), `/e-fatura` liste, `/e-fatura/:id` (uyarılar, cari ve kalem önerisi, masraf kartı eşleşmesi), `/onayla`, `/yoksay`, `/geri-al`.
- Ekran: e-Fatura (yükleme, bekleyen/kaydedilen/yok sayılan, inceleme ve onay penceresi).
- Sentetik örnekler: `docs/ornek-dosyalar/e-fatura/` (elektrik, tevkifatlı temizlik).
- Test: core 55/55, API 49/49 (yeni 4: KDV ayrımı ve mükerrer, tevkifat, masraf kartı, yetki/kapsam/başka müşteri/döviz), Playwright 26/26 masaüstü + mobil, tip ve lint temiz.
- Beklemede (dış erişim): NetteFatura SOAP servis adaptörü — 212.21.100.124 IP eşlemesi, NetteFatura kullanan işletmeler/VKN'ler, İşNet arayüz dokümanları. Gerçek fatura örneğiyle henüz sınanmadı.

### 2026-12-12 — Kiralar ve personel
- Migration `20261212210000_lease_tracking`: `lease_contract.counterpartyId/note`, `journal.rentPeriod` + `salaryPeriod` (tekil, ters kayıt hariç), `employee.startDate/endDate/note`, silme yetkileri kaldırıldı, değişmezlik tetikleyicisi genişletildi. Mevcut kira tahakkukları ve kiracı carileri geriye dönük bağlanır.
- API: `/kiralar` (ay görünümü), `/kiralar/:id/tahakkuk`, `/kiralar/toplu-tahakkuk`, `/kiralar/:id/tahsilat`, `/kira-sozlesmeleri` (liste/ekle/düzenle; org denetleyicisinden taşındı), `/personel` (liste, ekle, düzenle), `/personel/:id/maas`.
- Ekranlar: Kiralar (aldığımız/ödediğimiz kiralar, sözleşmeler, tahsilat), Personel (işletmelere göre, maaş durumu, kart, maaş kaydı).
- Test: API 54/54 (yeni: kira 3, personel 2), Playwright 30/30 masaüstü + mobil, tip ve lint temiz.
- Sıradaki: avans/kesinti, kira artış kuralı, gecikmiş kira ve masrafların inceleme kuyruğuna düşmesi.

### 2026-12-12 — Kullanıcı yönetimi ekranı ve gecikme kontrolleri
- `/kullanicilar` ekranı: liste, hesap aç, ad/rol/kapsam/ek izin düzenle, geçici parola belirle (oturumlar kapanır), hesabı kapat/aç. API: kendi yöneticiliğini kaldırma/kapatma reddi (SELF_LOCKOUT), son etkin merkez yöneticisi korunur (LAST_ADMIN), patron rolü sabit, aynı e-posta 409, geçersiz kapsam reddi, `PUT /kullanicilar/:id/parola`.
- Kontrol ve mutabakat listesine anlık kontroller: geciken kira, vadesi geçip tahakkuk edilmemiş kira, girilmemiş masraf (bu ay + geçen ay), 3 günden uzun bekleyen e-Fatura; ilgili ekrana bağlantı.
- Test: API 55/55, Playwright 32/32, tip ve lint temiz.


### 2026-12-12 — Belge ve dekont ekleme, eksik belge listesi
- Migration `20261212230000_documents` (document + document_content, RLS, silme yetkisi yok). API: GET/POST /belgeler, GET /belgeler/:id/indir, POST /belgeler/:id/kaldir, GET /belgeler/eksik. Web: hareket ayrıntısında Belgeler kartı, Kontrol › Eksik belgeler ekranı, Kullanıcılar ekranında "Belgeler" izni.
- Testler: API 57/57 (vitest), Playwright 35/36 tam koşuda; belge testi tekrar koşuya dayanıklı hale getirildi ve ayrıca iki kez 4/4 geçti. Lint temiz, tip kontrolü ve derleme temiz.
- Sıradaki: e-Fatura ve kira sözleşmesi ekranlarına da belge kartı; dönem kapanışı ekranı; avans/kesinti.

### 2026-12-12 — Yayın 344521b, ay kapanışı ekranı, e-Fatura/kira belgeleri
- 344521b canlıya alındı (yayın öncesi şifreli yedek R2'de, 5 migration uygulandı, servisler ve sayfalar doğrulandı).
- GET /donemler/kapanis + Kontrol › Ay kapanışı ekranı (işletme başına açık işler, ayı kilitle). Eksik belge sorgusu `missingDocuments` yardımcısına taşındı. e-Fatura ayrıntısı ve kira sözleşmesi düzenleme penceresine Belgeler kartı. Eksik belgeler ekranı ?month= parametresini okur.
- Testler: API 58/58 (closing.test.ts yeni), Playwright 42/42 (kapanis.spec.ts yeni), lint/tip/derleme temiz. Bu değişiklikler yayında değil (migration yok).
- Sıradaki: avans/kesinti, düzenli ödemeler, nakit tahmini (paket 5).

### 2026-12-12 — Nakit tahmini, bağlantı stili
- Bağlantılar alt çizgisiz; üzerine gelince/klavye odağında çizilir (ee80fa3).
- core: `openQueue` (FIFO açık kalemler), `forecastCash`, `addDays` + testler. API GET /nakit-tahmini (kesin/tahmini ayrımı, eksik kaynak bildirimi, maaş yalnız bordro izniyle). Web: İşlemler › Nakit tahmini.
- Testler: core 57/57, API 59/59, Playwright 46/46, lint temiz. Yayında değil (migration yok).
- Sıradaki: personel avansı ve kesinti; kredi ve bütçe.

### 2026-12-12 — Personel avansı ve kesinti
- core: employeeAdvance, advanceRepayment, salaryPaid (kesintili maaş). API: POST /personel/:id/avans, /avans-iade, GET /personel/:id/avanslar, maaşta `deduction`; liste açık avansı (bordro izniyle) döner. Web: Personel ekranında Avans ver / Avans iadesi, maaş penceresinde avans kesintisi ve hesaptan çıkacak tutar.
- Testler: core 58/58, API 60/60, Playwright 46/46, lint temiz. Yayında değil (migration yok; LedgerKind ADVANCE zaten vardı).
- Sıradaki: kredi ve bütçe (paket 5 kalanı).

### 2026-12-12 — Krediler
- Migration `20261213010000_loans` (loan, loan_installment, journal.loanInstallmentId + tekil kısmi indeks, değişmezlik tetikleyicisi genişletildi, RLS). core: loanDisbursement, loanInstallmentPaid, loanOpening. API: GET/POST /krediler, GET /krediler/:id, POST /krediler/:id/taksit/:no/ode. Taksitler nakit tahmini (LOAN, kesin), ay kapanışı ve kontrol listesine (LOAN_OVERDUE) bağlandı. Web: İşlemler › Krediler (eşit taksit oluşturucu, satır düzenleme, anapara toplam denetimi, taksit ödeme). MoneyInput'a erişilebilir ad (label) eklendi.
- Testler: core 59/59, API 61/61, Playwright 48/48, lint temiz. Yayında değil; yeni migration var.
- Sıradaki: bütçe.

### 2026-12-12 — Bütçe
- Migration `20261213030000_budget` (budget_line, RLS). API: GET/PUT /butce, POST /butce/kopyala. Web: Genel bakış › Bütçe (giriş, kopyalama, fark, gerçekleşme, durum metni).
- Testler: API 62/62, Playwright 52/52, lint temiz. Yayında değil; yeni migration var.
- Paket 5 tamamlandı (personel/avans, düzenli ödemeler = masraf kartları, kredi, bütçe, 7/30/90 nakit tahmini). Sıradaki: paket 4 kalanı (gün sonu kasa/POS mutabakatı iyileştirmeleri) veya paket 6.

### 2026-12-12 — Yayın 9505afa; şube kârlılığı
- 9505afa canlıya alındı (yedek finans_finans_prod_20261212T144313Z.dump.age; loans + budget migration).
- core `allocate` (en büyük kalan, toplam korunur). Migration `20261213050000_allocation_rule`. API: GET/PUT /dagitim-kurali/:businessId, GET /sube-karliligi. Web: Genel bakış › Şube kârlılığı (dağıtım öncesi/sonrası, kural düzenleme).
- Testler: core 62/62, API 63/63, Playwright 54/54, lint temiz. Yayında değil; yeni migration var.
- Sıradaki: paket 4 kalanı — gün sonu kasa/POS/banka mutabakat ekranı, grup içi eşleştirme, düzeltme geçmişi görünümü.

### 2026-12-12 — Gün sonu mutabakatı ekranı
- API `GET /api/gun-sonu?date&businessId` (src/dayend): şube/gün bazında kasa (gün başı, giren, çıkan, beklenen, sayılan, fark, son 7 günün eksik sayım günleri), bekleyen POS (FIFO en eski bekleyen, 2 günden eskiyse gecikmiş), banka (ekstre kapsamı). Gelecek gün 422, kapsam dışı işletme 403, patron 403.
- Web `/gun-sonu` (Kontrol menüsü): özet kutuları, şube kartları "Gün kapandı / Açık", kasa sayımı ve POS geçişi aynı ekrandan; diyaloglar `components/cash-dialogs.tsx` ortak bileşenine taşındı (Banka ve kasa ekranı da bunu kullanıyor), varsayılan tarih Europe/Istanbul günü veya seçilen gün.
- Testler: API `test/dayend.test.ts` 2/2 (tam takım 65/65), e2e `e2e/gun-sonu.spec.ts` masaüstü+mobil 4/4, tam e2e 57/58 → başarısız olan belgeler.spec mobil testi tekrar çalıştırmada geçti (kararsız, kod değişikliğiyle ilgisiz). Lint temiz. Migration yok.
- Sıradaki: grup içi işlem eşleştirme ekranı, düzeltme geçmişi görünümü.

### 2026-12-12 — Grup içi işlemler ve eşleştirme
- Sorun: banka ekstresi aktarımında işletmeler arası virman bir tarafta gider/ödeme, diğer tarafta satış/tahsilat olarak düşüyor; grup toplamında sahte gelir ve gider oluşuyordu.
- API `src/interco`: `GET /grup-ici` (grup içi cari bakiyeleri ve fark, doğrulama bekleyen transferler, eşleştirme önerileri), `POST /grup-ici/eslestir` (onay izni; ters kayıt + her taraf kendi gününde transfer bacağı, VERIFIED transfer), `POST /grup-ici/ayir` (eşleşme değil). Core `intercoTransferLeg`. Migration `20261213070000_interco_dismissal` (yayında değil).
- Web `/grup-ici` (Kontrol menüsü): öneri kartları (neden, güçlü/kontrol edin, birden fazla aday), eşleştirme penceresi açıklama zorunlu, bakiye tablosu, doğrulama bekleyenler.
- Testler: core 63/63, API 67/67 (yeni `test/interco.test.ts` 2/2: gelir ve gider 20.000 düşer, banka bakiyeleri aynı, ara gün farkı görünür; tutar farkı 422, onay izni yok 403, kapsam dışı görünmez, patron 403), e2e 62/62 (yeni `e2e/grup-ici.spec.ts` masaüstü+mobil), lint temiz.
- Sıradaki: düzeltme geçmişi görünümü.

### 2026-12-12 — Düzeltme geçmişi
- API `GET /api/duzeltmeler?from&to&businessId&userId` (src/corrections): ters kayıtlar, gerekçe, düzelten kişi ve zaman, ilk kayıt (tür, tarih, giren, tutar), geç düzeltme işareti, kişi bazında sayım; bordro izni yoksa maaş kaydı ayrıntısı gizli. Migration yok.
- Web `/duzeltmeler` (Kontrol menüsü): özet kutuları, tarih/işletme/düzelten filtresi, ilk kayda ve ters kayda bağlantı.
- Testler: API 68/68 (yeni `test/corrections.test.ts`), e2e 66/66 (yeni `e2e/duzeltmeler.spec.ts`), lint temiz.
- Paket 4 tamam (gün sonu, grup içi, sorumlu atama, düzeltme geçmişi, dönem kapanışı). Sıradaki: paket 6 kalanı (depo/sevk/reçete/fire; Depo Operasyon ile sınır kararı kullanıcıda) veya paket 7 (kaynak gösteren öneriler, günlük yönetici özeti).

### 2026-12-13 — Banka ekstresinde satır bazında tür
- Kullanıcı ilk gerçek ekstreyi yüklemeden önce: satır başına tür (tahsilat, satış, borç ödemesi, gider + kalem, aktarma). Migration `20261214010000_import_row_classification` (import_row postAs/postCategory/postReason/postSource + CHECK; tüm müşterilere "Banka masrafı ve komisyon" OPEX kalemi). Yayın bekliyor.
- Çekirdek `suggestRowClass` (packages/core/src/import.ts) açıklamaya göre öneri; API `PUT /api/aktarim/:id/satirlar` (import izni, yalnız ön izleme, yön ve kalem denetimi, denetim kaydı `import.classify`); onay satır türünü kullanır, SKIP satırı `SKIPPED` olur.
- Web ön izleme: Tür sütunu (satır başına seçim, öneri/uyarı gerekçesi), onay kutularıyla toplu uygulama, Aktarılmayan sayısı.
- Test: core 68/68, API 71/71 (yeni test/import-classify.test.ts), e2e 76/76 (yeni e2e/aktarim-satir.spec.ts, masaüstü + mobil), lint temiz.
- Ek (aynı gece): satır türüne "Hesaplar arası transfer" + karşı hesap (migration `20261214030000_import_row_transfer`, import_row.postAccountId bileşik FK). Karşı ekstrede aynı transfer için Aktarma önerisi. Test: API 72/72, e2e 78/78.
- Açık: POS geçişini aktarımdan doğrudan "POS geçişi" olarak kapatma seçeneği (şimdilik uyarı + Gün sonu ekranı).

### 2026-12-12 — Günlük yönetici özeti
- API `GET /api/gunluk-ozet` (src/brief): panel, gün sonu, kontrol listesi, nakit tahmini, yaşlandırma, ay kapanışı, eksik belge ve grup içi uçlarını kendi kapsamında çağırır (sıralı, havuzu tüketmemek için); kurala dayalı konular (önem, neden, önerilen adım, kaynak, bağlantı) ve rakamlardan kurulan kısa özet. Migration yok.
- Web `/gunluk-ozet` (Genel bakış menüsünde ilk sırada): Kısaca, Rakamlar (KpiTile, kaynak kayıtlara bağlantı), Bugün ilgilenilecekler.
- Testler: API 69/69 (yeni `test/brief.test.ts`: rakamlar panelle aynı, kurallar tetiklenir, finans2 kapsamı, patron 403), core 63/63, e2e 70/70 (yeni `e2e/gunluk-ozet.spec.ts`), lint temiz. `belgeler.spec` kararsızlığının nedeni bulundu (yönlendirme sürerken yeni giriş → ERR_ABORTED), boş sayfaya çıkılarak düzeltildi, 3 tekrar 12/12.
- Sıradaki: paket 6 (depo/sevk/reçete; Depo Operasyon ile sınır kararı kullanıcıda) veya paket 8 hazırlıkları.

### 2026-12-13 — Yan menü sadeleştirme
- `app/(merkez)/layout.tsx`: 5 grup, sekmeli bölümler (layout sayfa üstünde `dj-tabs` gösterir), Ayarlar katlanır (localStorage `dj-nav-open`). Ayrıntı DECISIONS.md.
- Testler: yeni `e2e/menu.spec.ts` (gruplar, görünen bağlantı ≤ 16, Ayarlar hatırlanır, sekmeler, eski adres, finans2 yönetici bağlantılarını görmez); `grup-ici.spec` sekmeden gidecek şekilde, `kira-personel.spec` 'Ara' etiketi tam eşleşme ("Para" grubu ile çakışıyordu). Tam e2e 71/74 → düzeltmeler sonrası ilgili dosyalar 8/8, menü 4/4. Lint temiz.


### 2026-12-16 — Gayriresmi (belgesiz) kasalar ve kasa defteri
- Migration `20261216010000_cash_book`: `LedgerKind.OWNER`, `money_account.informal` (yalnız kasa), `journal.invoiceless` (değişmezlik tetikleyicisine eklendi), `expense_category.cashGroup` (ada göre dolduruldu), `income_source` tablosu (RLS, silinmez) + varsayılan kaynaklar.
- Core: `ownerDraw`, `ownerContribution`, `classifyCashLine`, `summarizeCashBook`, `suggestCashGroup` (test/cashbook.test.ts).
- API: `GET /api/kasa-defteri` (gruplar, bu ay/geçen ay aynı gün/geçen ay tam, satırlar, son sayım, tahmini ay sonu), `GET /api/kasa-defteri/gunluk-hazirlik`, `POST /api/kasa-defteri/gunluk` (tek işlem, tekrar güvenli), `GET/POST/PUT /api/gelir-kaynaklari`, `PUT /api/hesaplar/:id/belgesiz`, hareket türleri `OWNER_DRAW`/`OWNER_CONTRIBUTION`, `incomeSourceId`, `invoiceless`; izin `informal_cash`; Patron Özeti `cash` bölümü (yalnız toplam). Kasa sayımı `recordCashCount` ortak fonksiyonuna taşındı.
- Web: Para › Kasa defteri (sekmeler: Kasa defteri, Günlük kasa girişi), Banka ve kasa'da Belgesiz rozeti + işaretleme + Kasa defteri bağlantısı, hareket formunda patron türleri / gelir kaynağı / belge durumu, Gider kalemleri sayfasında kasa grubu ve Gelir kaynakları, Kullanıcılar'da "Belgesiz kasalar" izni, Patron Özeti'nde kasa kartı.
- Testler: core 71/71, API 75/75 (yeni `test/cashbook.test.ts` 3/3), e2e yeni `e2e/kasa-defteri.spec.ts` masaüstü + mobil 4/4, tam e2e 82/82 (masaüstü 1440 + mobil 375). Lint, tip kontrolü ve derleme temiz. Not: web derlemesi yenilenince eski `next start` süreci durdurulmazsa sayfa parçaları 500 verir (ilk tam koşudaki 2 hata buydu).
- Yayında değil; yeni migration var. Sıradaki: kullanıcı onayıyla yayın; isteğe bağlı saha girişi rolü, masraf kartına varsayılan ödeme hesabı.

### 2026-12-16 — Firmasız nakit birimleri ve kasa carisi
- Migration `20261216030000_standalone_unit`: `business.standalone`.
- API: `POST /api/nakit-birimleri` (birim + belgesiz kasa + gelir kaynağı + faaliyet, tek işlem; 409 aynı ad; finans çalışanı ve patron 403), `GET /isletmeler` ve `meta` `standalone` döner; kasa defteri satırlarında `balance` (kalan) ve `listOpening` (devreden); günlük giriş önerisi yeni birimde kendi kaynağını ve faaliyetini seçer.
- "Patrona teslim / Patrondan gelen" → "Elden nakit çıkışı / Elden nakit girişi" (core etiketleri, defter kategorisi, web).
- Web: İşletme ve şubeler sayfasında Firma ekle / Şube ekle / Firmasız nakit birimi ekle ve birim listesi; kasa defterinde "Hareketler ve kalan (cari)" tablosu, Kalan sütunu, Devreden satırı.
- Testler: core 71/71, API 77/77 (cashbook 4/4: yeni lunapark testi + kalan sütunu), e2e tam koşu 80/84 → 4 hata etiket seçicisiydi, düzeltilip kasa-defteri.spec 6/6 (masaüstü + mobil) geçti. Lint, tip kontrolü, derleme temiz.
- Yayında değil; iki yeni migration (cash_book, standalone_unit) yayın onayı bekliyor.

### 2026-12-16 — Faturalar ve masraflar, gider başlıkları, cari, personel maliyeti, kasa bilgi şeridi
- CSS: filtre satırı üstten hizalı (yardım metni olan alan kaymıyor), "Nasıl çalışır" kartı ile filtre kartı arası boşluk, odak halkası inceltildi, dosya seçici taşmıyor; sayfalardaki satır içi `maxWidth` kaldırıldı.
- Migration `20261217010000_headings_payroll_waybill`: yeni başlıklar (SGK, TAX, MAINT, FEES) + kalemlerin yeniden gruplanması, `employee.officialSalary` / `sgkMonthly`, `e_invoice.waybillNo` / `waybillDate`.
- Core: başlık etiketleri, `summarizeCashBook.expense`, UBL birim fiyatı + irsaliye + `priceChanges`, `salaryPaid` resmi/elden ayrımı, `openQueue` ref.
- API: `GET /api/gider-basliklari`, `GET /api/odenecekler` (yeni `src/bills`), e-Fatura fiyat karşılaştırması ve irsaliye, cari ayrıntısında aylık akış / sıradaki vade / faturalar, personel şube özeti (resmi, elden, SGK, toplam maliyet) ve bölünmüş maaş ödemesi, kasa defteri `todaySummary`, günlük özette fiyat uyarısı kuralı.
- Web: `/odenecekler`, `/gider-basliklari`, kasa defteri üst bilgi şeridi (Bugün / Bu ay / Şu an kasada), masraf kartları başlıklara göre gruplu, e-Fatura irsaliye alanları + fiyat tablosu + `?fatura=` bağlantısı, cari sayfasında özet kutuları ve Faturalar kartı, personel şube tablosu ve resmi/elden/SGK alanları, hareket formu ön doldurma, Gelir ve gider listesinde kalem filtresi.
- Testler: core 73/73; API 80/80 (yeni `test/bills.test.ts` 4/4, `cashbook.test` Temizlik → MAINT); tip kontrolü, lint, derleme temiz; e2e yeni `e2e/faturalar.spec.ts` + güncellenen `masraf`, `kira-personel` (masaüstü 1440 + mobil 375). Tam e2e 88/90; kalan 2 hata `kurulum.spec` yardımcısının Windows'ta `npx`i kabuksuz çağırmasıydı, düzeltildi, sonra 90/90.
- Yerel test için izole Docker PostgreSQL `dijitai-finans-pg-dev` (127.0.0.1:55440) kullanıldı; başka konteynere dokunulmadı.
- Yayında değil; yeni migration yayın onayı bekliyor.

## 2026-12-16 — Birleştirme: cihaz sürümü (80ddbec) + bulut eklemeleri
- Kullanıcı kararıyla cihazda geliştirilen "Faturalar ve masraflar" sürümü esas alındı; bulut sürümü ecbec76 (yayında değil) yerine geçti, migration'ları (expense_heads, employee_pay_split, 20261216090000_journal_document_no) bu dalda yok.
- Eklenenler: PWA (manifest, ikonlar), kasa defterinde elden maaş kısmının transfer değil maaş sayılması (core sınıflandırma), elle girişte/masraf kartında/e-Fatura onayında fatura no ve irsaliye no (migration 20261217030000_journal_document_no), cari ekstresinde numaralar.
- CSS: kasa defteri üst bantta tutarlar satır kırmıyor, e-Fatura dosya alanı tam satır, tablo düğmeleri tek satır.
- Test: core 75/75, API 81/81 (24 dosya), API lint, web tsc/eslint/build, e2e 90/90 (masaüstü+mobil), görsel kontrol.

## 2026-12-16 — Paket 03: finansal kontrol ve akıllı otomasyon (f843ff5 üzerine)
Yayın adayı f843ff5 korunuyor; yeni commit'ler aynı dalda (`claude/project-thread-ju701c`) üstüne eklendi. O tarihte canlı sürüm 0e8750f idi (tarihsel kayıt).

### 1 — Finansal doğruluk (5f7da24)
- Migration `20261217050000_journal_party_document`: `journal.counterpartyId` (bileşik FK) ve aynı işletme + cari + belge no için tekil indeks (ters kayıtlı olanlar hariç). Aynı fatura ikinci kez gider olamaz (409 `DUPLICATE_DOCUMENT`).
- Peşin ödenen gider/maliyet (EXPENSE_PAID, COST_PAID) cari seçilebilir; masraf kartı kaydı cariyi yazar.
- `test/dogruluk.test.ts`: mükerrer belge (büyük/küçük harf ve boşluk farkı dahil), eşzamanlı 3 istek → 1 kayıt, kısmi ödeme gider üretmez, ödeme ters kaydı borcu açar, transfer gelir/gider üretmez, eşzamanlı maaş → tek kayıt.

### 2 — Cari hesaplar (1d2ba0a)
- Para menüsünde "Cari hesaplar". Cari ayrıntısı 8 bölüm: genel bakış, ekstre, alınan ürünler, faturalar, irsaliyeler, ödemeler, fiyat geçmişi, belgeler (belge izni yoksa kapalı).
- Bakiye ve yürüyen bakiye firma bazında ayrı. Cari ayrıntısından "Ödeme kaydet / Tahsilat kaydet" (firma, tutar ve hesap ön dolu, fazla ödeme uyarısı).
- `test/cari-hesap.test.ts`, e2e `cariler.spec.ts`.

### 3 — Masraf kartları (fe4f5dc)
- Migration `20261217070000_expense_card_details`: alt gider kalemi (`parentId`), kart türü (genel/abonelik/sözleşme), sözleşme no ve bitişi, sorumlu, beklenen fatura günü, varsayılan ödeme hesabı.
- `GET /api/masraf-kartlari/analiz`: bu ay, geçen ay, son 3 ay ortalaması, 12 aylık seri, tahakkuk/ödenen/kalan, firma/şube kırılımı.
- Web: Bu ayın takvimi / Kartlar / Hareketler görünümü, kart ayrıntısında 12 ay grafiği, gider kalemlerinde "Üst kalem".
- `test/masraf-analiz.test.ts`, e2e `masraf.spec.ts`.

### 4 — Akıllı fatura analizi (9812434)
- Migration `20261217090000_control_setting`: müşteri bazında eşikler (varsayılan %15 birim fiyat, %30 toplam, %20 tahmin, 100 ₺ en küçük etki) ve bildirim zamanlaması.
- Core `analyzeInvoice`: birim dönüşümü (g↔kg, ml↔lt, düzine…), iskonto dahil etkin birim fiyat, aynı tedarikçi + aynı para biriminin son üç faturasının medyanı (önce aynı firma), fiyat etkisi ve miktar etkisi ayrımı (yalnız miktar artışı uyarı değil), geçen yıl ±31 gün, diğer tedarikçilerin son 180 gün fiyatı, geçmiş yoksa uyarı yok.
- API `GET/PUT /api/kontrol-ayarlari` (değişiklik yalnız merkez yöneticisi, denetim kaydı). Ödenecekler ve günlük özet eşikleri ayardan okur.
- Web: Ayarlar › Kontrol ve bildirim ayarları; e-Fatura ayrıntısında fiyat analizi tablosu; Ödenecekler'de fiyat ve miktar etkisi.
- Testler: core 82/82, API 91/91 (28 dosya), API ve web lint/tsc temiz; e2e kontrol-ayarlari, efatura, faturalar, menu 16/16. Görsel kontrol 1440 ve 360 px, taşma yok.

### 5 — Bildirim merkezi (98b882f)
- Migration `20261217110000_notifications`: bildirim, teslim kaydı (kuyruk, deneme sayısı, hata), telefon aboneliği.
- Vade 7/3/1/0 gün öncesi, gecikmede günlük, 3 gün gecikmede yöneticiye; beklenen fatura; kısmi ödemede kalan tutar; kapanınca bildirim sonlanır. `dedupKey` ile mükerrer yok. 09.00 yönetici özeti (saat ayarlı).
- Kanallar: uygulama içi, izinli PWA push, e-posta altyapısı. Test ortamında dış gönderim yapılmaz; dış mesajda tutar ve ad yok. Üretimde `NOTIFY_SCHEDULER=on` gerekir; SMTP/VAPID ayarı kullanıcıdan beklenir.

### 6 — Personel ve SGK (d39ad43)
- Migration `20261217130000_payroll_detail`: brüt, net, prim, yemek, yol, işçi/işveren SGK ayrı; maaş değişiklik geçmişi; elden teslim incelemesi.
- Personel ekranı bölümleri: Personel listesi, Şube maliyeti (maliyet/ciro, çalışan başına satış), SGK (tahakkuk/ödeme/kalan), Elden teslimler. Oran uydurulmaz; SGK tutarı bordrodan elle girilir. Bordro izni olmayan tutar görmez.

### 7 — Kasa defteri ve hızlı işlem (7a386db)
- Tarih aralığı, önceki eşit dönem / geçen yıl aynı dönem karşılaştırması, rakamdan filtreli hareket listesi, kategori dağılımı, sayım ve sayım farkı bağlantısı. Bugün / Bu ay bandı korundu.
- Mobil üst çubukta tek "+ İşlem" menüsü (7 işlem, mevcut ekranlara gider; ikinci giriş ekranı yok).
- Migration `20261217150000_journal_line_journal_idx`: 1 yıllık aralık 11,7 sn → 0,18 sn.

### 8 — Banka ve POS (32ae9fd)
- POS hesabına komisyon oranı (isteğe bağlı). Banka ekstresi aktarımında POS geçişi otomatik önerilir (en eski açık gün önce), brüt girilerek komisyon bir kez tanınır.
- Kontrol ve mutabakat'ta POS kartı: kart satışı, geçen brüt, komisyon, beklenen ve gerçek fark, 2 günden eski gelmeyen tahsilat. Oran yoksa fark üretilmez.
- Migration `20261217170000_pos_matching`. Aynı satır ikinci yüklemede tekrar kayıt üretmez.

### 9 — İrsaliye ve mal kabulü (028e099, f5e19d0)
- Migration `20261217190000_goods_receipt`: mal kabulü, irsaliye satırları, iade, fatura eşleştirme; temel stok hareketi.
- Faturalar ve masraflar › Mal kabulü: faturası beklenenler, giriş formu, depo ve stok, kabul ayrıntısı (kısmi iade, gerekçeli iptal). e-Fatura (alış) ayrıntısında irsaliye eşleştirme kartı: çoklu irsaliye, kısmi faturalama, miktar ve fiyat farkı.
- Mal kabulü para hareketi üretmez (gider faturadan). 7 günden uzun faturasız kabul bildirimi. Elle yazılan adet/kg/lt birimleri e-Fatura kodlarıyla eşleşir.
- Depo Operasyon: `docs/DEPO_OPERASYON_SOZLESME.md` (yalnız HTTP sözleşmesi, tekrar gönderimde ikinci kayıt yok, örnek verilerle sınandı). Diğer projelerin veritabanına bağlanılmaz.

### 11 — Gerçek kullanıma hazırlık (8ce55e2)
- Migration `20261217210000_go_live`: `control_setting.startDate`.
- Kurulum › Başlangıç kontrol listesi (işletme bazında firma, şube, kullanıcı, kasa, banka, açılış bakiyesi, cari, açık borç/alacak). Panelde yöneticiye eksik uyarısı. "(sentetik)" kayıt uyarısı.
- Açılıştaki açık borç/alacak (`OPENING_PAYABLE/RECEIVABLE`): gider/gelir üretmez, ödenecekler ve cari bakiyesine düşer.
- Çift sayım engeli (ledger): açılışı olan hesaba/cariye açılıştan önceki tarihli hareket girilemez (`BEFORE_OPENING`); hareketi olan hesaba sonraki tarihli açılış (`OPENING_AFTER_HISTORY`) ve ikinci açılış (`OPENING_EXISTS`) girilemez. Ters çevrilen kayıtlar sayılmaz.

### 10 — Tasarım ve son kontroller
- 360, 390, 768, 1440 px'te 14 ana ekranda yatay taşma ölçüldü; Ödenecekler fiyat satırındaki 360 px taşması düzeltildi. Tablolar kendi kutusunda kaydırılır.
- PWA: servis çalışanı yalnız push içindir, `fetch` dinlemez, önbellek tutmaz. API yanıtları `Cache-Control: private, no-store`; oturum çerezi httpOnly, sameSite=lax, üretimde secure. Bildirim izni yalnız kullanıcı düğmeye basınca istenir.
- Pakete ait eski e2e (faturalar.spec) personel bölümleri yeni düzene uyarlandı; kasa defteri filtre etiketi kısaltıldı (hizalama).

### Son test sonuçları (2026-12-16)
- Core 99/99, API 105/105 (34 dosya, gerçek PostgreSQL, RLS ve ikinci müşteri izolasyonu dahil), e2e 113/113 (masaüstü + mobil), API ve web lint + tsc temiz, web derlemesi başarılı.
- Gerçek kullanıcı testi yapılmadı (otomasyon yerine geçmez).

## 2026-12-16 — Paket 03 yayını ve Paket 04 (şube paneli, OCR, merkez onayı)
- Paket 03 (2bd07df) ~14:05 TSİ yayında: önce `deploy/scripts/preflight.sh` (yedek + geri yükleme + 11 migration provası, veri birebir), sonra release.sh. Ayrıntı HANDOVER.md ve DEPLOYMENT.md §9.
- Paket 04 ayrı dal `claude/paket-04-sube-ocr-onay`; YAYINDA DEĞİL, ayrı yazılı onay bekler.
  - 04/1 (389ef2d): SMTP/VAPID/belge okuma ayarları; sırlar AES-256-GCM; deneme e-postası yalnız yöneticiye.
  - 04/2 (519387a): şube personeli rolü, QR giriş, vardiya/kasa devri, şube masrafı + onay + geri ödeme, belge deposu, sınıflandırma, yerel OCR kuyruğu, benzer/mükerrer belge, şube ayarları ve performans API'leri.
  - 04/3: web — `/sube` (telefon öncelikli şube paneli), `/sube/giris`, merkezde Masraf onayları, Şube belgeleri, Şube performansı, Şube ayarları ve QR giriş (QR kod yazdır/indir), Kullanıcılar'da şube personeli.
  - Ortak düzeltme: `Dialog` başlık kimliği sabitti (`dj-dialog-title`); aynı sayfada birden çok pencerede erişilebilir ad yanlış pencereye bağlanıyordu. `useId` ile düzeltildi. Bildirim e2e testi önceki çalıştırmalardan kalan bildirimlere dayanıklı hale getirildi.
- Testler: core 107/107, API 113/113 (36 dosya; yeni `sube.test.ts` 6 senaryo: rol/QR, saatler, vardiya/devir, masraf/onay/iade, eşzamanlılık, OCR/belge/performans; `baglanti-ayarlari.test.ts`), e2e 115 geçti + 1 atlandı (yeni `sube-paneli.spec.ts` masaüstü + mobil), API/web lint + tsc temiz, web derlemesi başarılı.
- Görsel kontrol: şube paneli ve merkez ekranları 360/390/768/1440'ta yatay taşma yok (masraf onaylarındaki durum seçicisi 360'ta kaydırılır hale getirildi; performans tablosu sütunları birleştirildi).
- Gerçek kullanıcı testi yapılmadı. Gerçek fiş fotoğraflarıyla OCR doğruluğu ölçülmedi (yalnız sentetik görüntü).

## 2026-12-16 — Paket 05: gerçek kullanıma hazırlık (dal claude/paket-05-hazirlik, yayın yok)
- 1 Paket 04 eksik denetimi: docs/PAKET-04-DENETIM.md. 7 geri dönüş uyumluluğu: deploy/scripts/rollback-compat.sh, DEPLOYMENT.md §9.3 (izole DB'de gerçek şube rolüyle doğrulandı).
- 2 Fiş okuma alanları (core `extractReceipt`: firma, VKN sağlaması, belge no, tarih, satırlar, miktar/birim fiyat, iskonto, KDV, toplam, ödeme yöntemi; alan güveni), kategori/cari/ödeme önerisi, masraf taslağı ve düzeltme ekranı. Belgeden gelen masraf her zaman merkez onayına gider.
- 3 Sunucu bellek analizi (salt okunur) ve OCR bellek ölçümü (tek belge 134–227 MB, 3 eşzamanlı 258–528 MB); OCR ayrı süreçte, eşzamanlılık 1, zaman aşımı, bellek sınırı, boş bellek kontrolü, kuyruk.
- 4 Entegrasyon merkezi: işletme bazında NetteFatura, Luca, Genresman, banka, POS, yemek kartı, Depo Operasyon; doğrulanmış API başarısı olmadan "Bağlı" gösterilmez.
- 5 Veri sağlığı: işletme/şube bazında 11 kontrol; sonucu etkileyen eksik varsa kâr/zarar geçici (FINANCIAL_RULES §4v).
- 6 Gün sonu satışı merkez onayı, merkeze nakit teslimi, bekletilen kasa sayımı (Paket 04'teki sahte sayım farkı hatası düzeltildi) ve uçtan uca senaryo testi `gercek-senaryo.test.ts` (kurulum → QR → vardiya → 4 masraf → nakit teslimi → gün sonu → onaylar → kasa 580, merkez 600, POS 800, gelir 2.000, gider 520, sonuç 1.480 geçici; Patron Özeti aynı rakamlar, isim yok). Kendiliğinden onay koşulları FINANCIAL_RULES §4w.
- 8 Bildirim merkezi (/bildirimler): kullanıcı tercihleri (kanal ve tür), geçmiş (kanal teslim durumlarıyla), teslim durumu filtresi ve sayıları, başarısızı yeniden deneme, deneme yalnız kullanıcıya.
- 9 Rol bazlı UX: şube gün sonu tek formda (Z + kart + sayım), "bugünün gün sonu yapıldı" durumu, merkeze nakit gönder, ana ekrana ekleme önerisi (şube paneli ve Patron Özeti), panelde uzun eksik listeleri kısaltıldı.
- Testler: core 117/117, API 129/129, e2e 115 geçti + 1 atlandı, lint + tsc temiz. 360/390/1440 görsel kontrol yapıldı (yatay taşma yok).
- Gerçek kullanıcı testi ve gerçek fiş fotoğrafı doğruluk testi yapılmadı.

## 2026-12-16 — Paket 05 yayın öncesi finansal kontroller (istek 20:27 TSİ)
- 1 Fiziksel sayım kaydı değiştirilemez (physical_count + tetikleyiciler); 2–4 ertesi gün onayı, teslimsiz/kısmi teslim, ertesi gün satışı testleri (test/kasa-gun-kontrol.test.ts); 5 kasa farkı yalnız yetkili onayıyla deftere (POST /api/mutabakat/kasa-sayim/:id/onayla|reddet, Kontrol ve mutabakat ekranı); 8 kendiliğinden onay ana ayarı (PUT /api/sube-ayarlari/kendiliginden-onay, varsayılan kapalı).
- 6 Canlı 6fc1bc2 salt okunur incelendi: journal, shift, cash_count, review_item 0 satır; hatalı kayıt yok.
- 7 Atlanan e2e: kasa-defteri-aralik.spec.ts:44, yalnız masaüstünde atlanan mobil menü testi; kritik değil.
- Migration: 20261219090000_cash_count_control (ekleyici). Paket 05 toplam 5 migration.
- Testler: core 118/118, API 133/133 (42 dosya), e2e 117 geçti + 1 atlandı, lint/tsc temiz. Geri dönüş: 6fc1bc2 API paketi yeni şemada 113/113.

## 2026-12-16 — Paket 06: AI Finans Direktörü ve akıllı denetim (dal claude/paket-06-ai, yayın yok)
- A (52ba8dc, 86f85af): yedekte sunucu dışı kopya tekrar denemesi + karşı taraftan bayt doğrulaması, sunucu dışı yedekten günlük geri yükleme doğrulaması, durum dosyaları, yöneticiye sistem uyarısı, 5 dakikalık CPU/RAM/disk/hizmet geçmişi (yalnız bu ürünün hizmetleri), Sistem durumu ekranı, gerçek kullanıcı kabul testi ekranı (/kabul-testi), OCR performans ölçüm betiği (`pnpm --filter @dijitai-finans/api ocr:bench`; canlıda OCR kapalı). R2 ilk deneme 501 incelemesi: docs/YEDEKLEME-INCELEME.md.
- B–J Dijitai AI: menü Özet › Dijitai AI (/ai günlük yönetici özeti, /ai/asistan, /ai/bulgular, /ai/ajanlar, /ai/gecmis, /ai/kontrol yalnız yönetici). 8 kurala dayalı denetçi (Nakit Akışı, Gider, Satın Alma, Personel, Mutabakat, Belge, Kârlılık, Finans Direktörü) mevcut hesap motorunu `AiDataService` üzerinden çağırır; ikinci hesap motoru, serbest SQL veya modelin veritabanı erişimi yok. Bulgular parmak iziyle tekilleştirilir; durum/sorumlu/erteleme/not ve değiştirilemez geçmiş. Türkçe soru-cevap 10 örnek niyet; her yanıtta dönem, kapsam, güncellik, kaynak bağlantısı, yöntem. Günlük özet bildirimine açık öncelikli bulgu sayısı; patrona yalnız Patron Özeti toplamları.
- AI kontrol merkezi: sağlayıcı/model, şifreli anahtar (yalnız son 4 karakter görünür), bağlantı testi, günlük/aylık bütçe, işletme kotası, kişi başı günlük sınır, kullanım birimi, tahmini/gerçekleşen maliyet, önbellek tasarrufu, denetçi/kullanıcı/işletme kırılımı, test modu, acil kapatma, hata geçmişi. Başlangıçta harici çağrı KAPALI; gerçek sağlayıcı istemcisi bu sürümde yok (gerçek mod açılamaz). Test modu yerel ve ücretsizdir.
- Düzeltme: bildirim çalıştırması, aynı çalıştırmada oluşan teslimleri de gönderir (zaman damgası kayıttan sonra alınır).
- Migration: 20261220010000_ops_uat, 20261220030000_dijitai_ai (ekleyici). Yeni ortam değişkeni AI_SCHEDULE (varsayılan on; günlük özetle birlikte analiz).
- Testler (2026-12-16): core 118/118, API 145/145 (45 dosya), e2e 121 geçti + 1 atlandı (menü testi yeni öğe için 17 bağlantıya güncellendi), typecheck + lint temiz. Yeni API `test/dijitai-ai.test.ts` 7 senaryo (doğruluk, tekilleştirme, durum kuralları, yetki/kapsam/müşteri, soru-cevap + talimat içeren cari adı, günlük özet + patron bildirimi, kontrol merkezi: anahtar, test modu, önbellek, kota, bütçe, acil kapatma, hata; veri asgarileştirme). e2e `dijitai-ai.spec.ts` (masaüstü + mobil). Görsel: /ai ekranları 360/390/768/1440'ta yatay taşma yok.
- Ertelenen (gerçek anahtar gerektirir): gerçek sağlayıcı istemcisi ve canlı bağlantı testi. Gerçek kullanıcı testi yapılmadı.

## 2026-12-16 — Paket 06 yayını (istek 22:33 TSİ)
- Canlı 5fbb530 (~23:05 TSİ). Ön kontrol yedeği finans_finans_prod_20261216T195542Z, geri yükleme provası birebir, 2 migration provası; release.sh EXIT 0; 37 migration; `install-app.sh izleme` kuruldu. Yayın sonrası: servisler active, finansal tablolar değişmedi (dengesiz 0), oturumsuz istek 401, Holy Cup portları aynı, RAM kullanılabilir ~2,5 GB, disk %10. ai_setting yok (harici AI kapalı), OCR off.
- Yedek 501 kök nedeni: rclone 1.60.1 yüklemeden sonra `HEAD ?versionId=` gönderiyor, R2 bunu desteklemiyor (501). Resmî rclone v1.76.1 (SHA256SUMS doğrulandı) `/opt/rclone-v1.76.1`'e kuruldu, yalnız `/etc/dijitai-finans/backup.env` içindeki PATH ile finans yedeği kullanıyor. Yükleme, indirme, bütünlük ve geri yükleme testleri geçti; yayın sonrası yedek tek denemede doğrulandı. Sistem rclone'u ve Holy Cup (pgbackrest) değişmedi. Ayrıntı docs/YEDEKLEME-INCELEME.md.

## 2026-12-16 — Paket 07: finansal planlama ve yönetim (dal claude/paket-07-planlama, yayın yok)
- 1 Grup Finans Paneli "Gerçekleşen ve beklenen": ay başından bugüne gelen/harcanan (faaliyet ve finansman ayrı; açılış ve hesaplar arası transfer hariç), ay sonuna kadar beklenen giriş/çıkış (kesin ve tahmini ayrı), vadesi geçmiş, mevcut nakit, tahmini dönem sonu nakit (yalnız kesinlerle / tahminlerle). `GET /api/planlama/durum`.
- 2 Finansal takvim (/finansal-takvim): gün/hafta/ay; maaş, kira, SGK, vergi, tedarikçi, kredi, kredi kartı, POS, kira geliri, tahsilat; her gün tahmini kapanış, nakit açığı günleri ve ilk açık tarihi. `GET /api/planlama/takvim`.
- 3 Başa baş (/basabas): şirket/şube; sabit/değişken (kalem bazında ayarlanabilir maliyet davranışı), katkı payı, başa baş cirosu, günlük/aylık hedef; maliyet eksikse "geçici", kesin sonuç yok.
- 4 Bütçe: şube bütçesi, yıllık görünüm ve yıllık giriş (12 aya eşit veya aylık), kalan, aşım, ay sonu beklenen ve yıl sonu beklentisi.
- 5 Senaryolar (/senaryolar): maaş (yalnız bordro izniyle), kira, satış adedi, fiyat, yatırım, yeni şube, şube kapatma; en çok 6 senaryo karşılaştırması; gerçek kayıt yazılmaz (test: journal sayısı değişmez).
- 6 Ortaklar ve sermaye (/ortaklar, izin `partners`): ortak kartı, sermaye, ortak cari (borç/alacak), para yatırma/çekme, kâr dağıtımı. Hareketler EQUITY/PARTNER hesap türlerine gider, faaliyet sonucuna girmez. Ortak adı açıklamaya yazılmaz; izinsiz kullanıcı ortak hareketinin ayrıntısını ve ters kaydını göremez.
- 7 Gelişmiş karşılaştırma (/karsilastirma/gelismis): bugün, dün, hafta, ay, geçen yıl aynı dönem, son 3/6/12 ay, özel aralık; şirket veya şube yan yana; önceki dönemde veri yoksa veya birim dönem içinde başladıysa yüzde yok; satış günü farklıysa günlük ortalama.
- 8 Asistan: 20 örnek soru, 9 yeni niyet (gelir, gider, kâr, karşılaştırma, başa baş, bütçe, dönem sonu nakit, beklenen tahsilat, en çok satan şube); Türkçe tarih ifadeleri (dün, geçen hafta, geçen ay, ocak ayı, son 3 ay, 2026 yılı, önümüzdeki 10 gün...), şirket/şube/kalem adıyla filtre. Anthropic bağdaştırıcısı yalnız `AI_PROVIDER_CLIENTS=on` ile kayıtlı; varsayılan kapalı, ücretli çağrı yapılmadı.
- 9 Patron Özeti "Bu ay ve önümüzdeki günler" (`GET /api/ozet/plan`): gerçekleşen, beklenen, nakit riski, 30 gün takvim özeti (maaş/SGK/vergi birleşik), hedef gerçekleşme, şube performansı; yalnız toplamlar.
- Migration'lar (ekleyici): 20261221010000_partner_kinds, 20261221030000_planning.
- Testler (2026-12-16): core 147/147, API 184/184 (48 dosya), e2e 133 geçti + 1 atlandı (masaüstü + mobil; yeni `planlama.spec.ts` 6 senaryo × 2), tsc + lint temiz (core lint'teki kullanılmayan değişken giderildi). Görsel: yeni ekranlar 360/390/768/1440'ta sayfa taşması yok. Gerçek kullanıcı testi yapılmadı.

## 2026-12-16 — Paket 07 son kontroller (istek 23:38 TSİ)
- Doğrulama testi `apps/api/test/planlama-kontrol.test.ts` (6 senaryo): açılış gelir değil, bekleyen POS nakitte değil, işletmeler arası transfer grup akışını şişirmez (tek işletmede finansman), ortak yatırma/çekme kârı değiştirmez; takvimde kısmi ödeme kalanı, ters kayıtla iptal, masraf kartı kaydı tahmini tekrar saymaz, vadesi geçmiş ayrı kalır, kapanış = ertesi gün açılışı, ilk açık tarihi; bütçe gerçekleşen/kalan/aşım/ay sonu; çoklu değişkenli senaryo, kayıt/bakiye değişmez; Patron planında kişi, maaş, kalem, açıklama, belge yok.
- Düzeltmeler: başa baş günlük hedefi gerçek çalışma gününe (satış günü) göre, sabit gider yoksa hedef yok; tek işletme görünümünde işletmeler arası transfer finansman satırında; bugüne vadeli tahmini kalemler tahmini satırında; senaryo tablosunda mevcut duruma göre fark; ifadeler birleştirildi ("Şimdiye kadar gelen/harcanan", "Gelmesi beklenen", "Ödenmesi gereken", "Tahmini ay sonu nakit"); takvim sayfasındaki tekrar özet kartı kaldırıldı; büyük tutarlar dar kartta konteyner sorgusuyla küçülür (Patron Özeti 1024 px taşması giderildi); mobil "+ İşlem" testi yalnız mobil projede çalışır (atlama yok).
- Testler: core 148/148, API 190/190 (49 dosya), e2e 133/133 (atlanan yok), tsc + lint temiz. Görsel: 360/390/768/1024/1440'ta taşma yok.
- Geri dönüş provası (5fbb530 kodu + yeni migration'lar): ilk denemede eski sürümün bütçe kaydı 500 verdi (budget_line benzersiz anahtarı değişmişti). Şube bütçesi ayrı `budget_branch_line` tablosuna alındı; prova 145/145. Gece yarısı TSİ/UTC tarih kaymasına duyarlı iki test (bills, sube) TSİ gününe göre düzeltildi. Son durum: API 190/190, e2e 133/133.

## 2026-12-17 — Paket 08: şube paneli, nakit, POS ve OCR (dal claude/paket-08-sube-pos-ocr, yayın yok)
- Gün sonu sihirbazı (/sube › "Gün sonu gir", telefon öncelikli): 1 Satışlar (nakit + her aktif POS cihazı ayrı, cihaz adı ve terminalin son 4 hanesi, "Bugün işlem yok", boş ≠ 0, ikinci kapanış, yemek kartı/havale/veresiye/online, iade-ikram-indirim ayrı; canlı toplam), 2 Belgeler (Z raporu, POS kapanış raporu, yemek kartı raporu; kamera, galeri, PDF; eksik belge gerekçesi; OCR kapalıyken de tamamlanır), 3 Kör sayım (beklenen gösterilmez), 4 Kontrol ve tek gönderi (idempotent; düzeltme gerekçeli, önceki sürüm saklanır). Gün sonu şube + iş günü başına tektir; ikinci vardiya yalnız sayımla kapanır.
- POS cihaz tanımları (Ayarlar › Şube ayarları): banka, cihaz adı, terminal, hedef hesap, komisyon, valör, aktiflik dönemi. Kart satışları cihaz bazında Bekleyen POS'a; komisyon banka geçişinde bir kez.
- Merkez (Kontrol › Şube gün sonları): günde tek satır özet, Bekleyenler filtresi, ayrıntı (satışlar, cihazlar, kaynak karşılaştırması, sayım, sayım öncesi/sonrası teslim ve masraflar, belgeler, düzeltme geçmişi), satış kararı (yaz / doğrula / atla; başka kaynak varsa çift yazım engeli), eksik belge yalnız gerekçeyle kapanır.
- Şube ana ekranı sadeleştirildi: sıradaki iş kartı yalnız gerektiğinde (vardiya aç, devir, kapanış saati), işlemler tek ızgarada (Fiş çek, Fişsiz masraf gir, Nakit teslim et, Vardiyayı devret, Belge ekle, Gün sonu gir), aynı düğme iki kez gösterilmez; "Gönderilerim" (gün sonu, masraf, nakit). Önce/sonra görüntüleri `artifacts/once-sonra/` (390 px).
- OCR: gerçek durum `docs/SUBE-OCR-DURUM.md`. Z/POS raporu okuma (tarih, saat, terminal son 4, rapor no, brüt, iade, net, işlem adedi; kümülatif toplamlar hariç, brüt − iade = net denetimi), fişte saat, "&" ile okunan KDV, tr tutar biçimleri (1.250,00 / 1250,00 / 1.250), belge türüne göre yönlendirme (fiş → masraf taslağı, malzeme faturası → mal kabul, irsaliye → teslim, Z → gün sonu, POS/banka slipi → ödeme kanıtı). Okunan değer yalnız öneri: terminal otomatik atanmaz, girilen tutarın üstüne yazılmaz.
- Masraf ödeme kaynağı: Şube kasasından / Şirket kartıyla / Kendi cebimden / Veresiye. Yalnız kasa kaynağı şube kasasını düşürür; veresiye onayında cari zorunlu. OCR kaynaklı masraf her zaman merkez onayına gider (otomatik onay kapalı).
- Migration'lar (ekleyici): 20261222010000_day_end_pos, 20261222030000_expense_paid_from.
- Ölçüm (sentetik, yerel tesseract): 6 belge 43/43 alan; 1 belge medyan 453 ms, en çok 494 ms, ~126 MB; 3 eşzamanlı 628 ms, toplam ~373 MB. Gerçek belge doğruluğu ÖLÇÜLMEDİ.
- Dokunma sayısı (gün sonu, 2 POS cihazı): eski akış 2 dokunma + 3 alan (nakit, kart toplamı, sayım; cihaz ayrımı ve belge adımı yoktu); yeni akış "Gün sonu gir" + 3 × "Devam et" + "Günü kapat ve gönder" = 5 dokunma + nakit, cihaz başına tutar, belge veya gerekçe, sayım. Fazla adımlar cihaz bazında mutabakat ve kör sayım için bilinçli.
- Kabul senaryosu (4 rol, bir gün): `docs/PAKET-08-KABUL-SENARYOSU.md`. Gerçek kullanıcı testi yapılmadı.

## 2026-12-17 — Paket 09: şube operasyonu, OCR iyileştirme, personel ve vardiya (dal claude/paket-09-sube-personel, YAYIN YOK)
- 09.1 Denetim UX: 9 bulgu + 2 ek düzeltme (Türkçe doğrulama iletileri, yarım kalan gün sonunu sürdürme). Tablo ve önce/sonra: `docs/paket-09/09.1-UX-ONCE-SONRA.md`, görüntüler `/mnt/project-files/paket-09/once-sonra/`.
- 09.2 OCR ön işleme (Tesseract.js 7 + Türkçe korunur, ücretli/harici hizmet yok): döndürme, eğiklik, belge sınırı ve kırpma, perspektif, gölge/kontrast, soluk termal, gürültü, uzun fiş dilimleme, kalite kontrolü; orijinal korunur, işlem kopyası ayrı; birden çok yöntem puanlanıp en iyisi seçilir. Ölçüm (SENTETİK): eski orta %89 → %92, zor %75 → %86, yan çevrilmiş %0 → %97; süre ~0,5 sn → ~1,4 sn, tepe ~150 → ~205–245 MB. `docs/paket-09/OCR-OLCUM.md`.
- 09.3 Alan doğrulama: 17 alan için güven + doğrulama sonucu; çapraz kontroller (ara toplam/KDV/indirim/genel toplam, satır toplamı, nakit+kart−para üstü, tarih, VKN sağlama hanesi, irsaliye/fatura no ayrımı, çoklu KDV). Regresyon: KDV 16,77→26,37 ve tarih 17→11. Şüpheli alan sarı; okunamayan tutar sıfır sayılmaz.
- 09.4 PDF (metinli → doğrudan metin; taranmış → OCR; çok sayfa ≤5), HEIC → JPEG, e-Fatura XML önceliği, PDF/XML/fotoğraf çapraz benzer belge işareti; tür, boyut, sayfa, bellek, süre sınırları.
- 09.5 Ayarlar › Sistem › Belge Okuma ve OCR Test Merkezi (yalnız merkez yöneticisi, `OCR_LAB_ENABLED`): orijinal/iyileştirilmiş görüntü, metin, tür, alanlar, güven, şüpheli değerler, öneriler, süre, bellek; gerçek değerle karşılaştırma ve belge türüne göre doğruluk raporu. Finansal kayıt oluşturan servislerden izole (test: journal/kasa/masraf/fatura/stok sayıları değişmez); belge geçici işlenir, içerik günlüğe yazılmaz. Acil durdurma buradadır.
- 09.6 Z raporu (işletme, tarih, Z no, toplam, nakit, kart, yemek kartı, iade, indirim, KDV dağılımı) ve POS raporu (banka, terminal, üye işyeri son 4, tarih, adet, satış, iade, net); şube POS cihazıyla eşleşme; gün sonu sihirbazında "Okunanı kullan" önerisi; aynı cihazın birden çok raporu toplanır; Z/POS/manuel fark merkez incelemesine (DAY_END_SOURCE_DIFF), satış iki kez yazılmaz.
- 09.7 Ürün satırları kalıcı (`branch_expense_line`); çok başlıklı fiş kasadan bir kez düşer, gider başlık başına ayrı satır; masraf kartı önerisi (abone no, VKN, firma, şube, önceki eşleşme) ve kart + dönem için tek kayıt; malzeme satırı stok kalemine yalnız birebir adla bağlanır.
- 09.8 Personel kartı: işveren, ana şube, departman, görev + ek görevler (merkezden yönetilen 12 varsayılan görev, yeni görev eklenir), bağlı yönetici, giriş/çıkış, aktif/pasif, haftalık hedef, varsayılan vardiya, izin günü tercihleri, sistem erişimi (var olan hesaba bağlantı; kart hesap açmaz). Şube/görev/departman tarihçesi (`employee_assignment`), ücret tarihçesi mevcut bordro geçmişinde.
- 09.9 Şube Yöneticisi profili (`branch_manager` izni, yalnız şube personeline): ekip, vardiya, izin, gerçekleşen çalışma, operasyon ve gün sonu. Maaş, başka şube, kullanıcı yetkisi, merkez onayı yok; kendi masrafı her zaman merkez onayına gider. Sunucu ve veri katmanında uygulanır.
- 09.10 Haftalık vardiya (/sube › Şube yönetimi › Programı aç): masaüstü kişi × gün tablosu + toplam; mobil gün sekmeleri, Sabah/Ara/Akşam, izinli, planlanmamış; şube bazında şablonlar; geçen haftayı kopyala, toplu atama, değiştir, görev, mola, bölünmüş vardiya, taslak/yayımla, yazdır/PDF, uygulama içi bildirim; gece yarısı, şubeler arası çakışma (veritabanı EXCLUDE kısıtı), izinli güne vardiya açık onay ister, geçici görevlendirme (işveren değişmez).
- 09.11 Merkez Personel › Kim Nerede: şube bazında personel, bugün/şu an planlı, teyit edildi/edilmedi, izinli, planlanmadı, gelen/giden geçici, vardiyası hazırlanmamış şube, eksik; filtreler şirket, şube, personel durumu, görev, departman, tarih, saat. Planlanan ≠ gerçekleşen.
- 09.12 Puantaj (Personel › Puantaj): planlanan/gerçek başlangıç-bitiş, mola, net, geç kalma, erken çıkış, hedef üstü, izin, devamsızlık, açıklama, yönetici teyidi, merkez kontrolü (kontrol edilen kayıt şubede kilitlenir). Bordro hareketi, kesinti ve yasal fazla mesai hesabı YOK; kasa vardiyası çalışma kaydı sayılmaz.
- 09.13 Şube ana ekranı role ve saate göre: personelde Vardiyam; yöneticide "Şube yönetimi" kartı (bugünün ekibi, haftalık vardiya, personel durumları, bekleyen işlemler, eksik belgeler, gün sonu kontrolü). Sabah vardiyam/ekip öne, gün içi masraf/belge, akşam gün sonu.
- 09.14 OCR: sunucu genelinde tek okuma (veritabanı kirası), kuyruk, boyut/çözünürlük/sayfa/süre/bellek sınırları, kontrollü yeniden deneme, hata geçmişi, alt süreçte işleme, acil durdurma; ayrı okuma servisi (`OCR_MODE=worker`, `deploy/systemd/dijitai-finans-ocr.service`, kurulmaz) ve karşılaştırma `docs/paket-09/OCR-KAYNAK.md`. Sunucuda değişiklik yapılmadı, canlıda OCR açılmadı.
- Migration'lar (ekleyici): 20261223010000_ocr_reading, 20261223030000_ocr_test_run, 20261223050000_ocr_control, 20261224010000_expense_lines, 20261224030000_staff_schedule.
- Testler (2026-12-17): core 192/192 (24 dosya), API 230/230 (57 dosya; yeni paket09-ocr, paket09-zpos, paket09-masraf, paket09-vardiya), lint + typecheck temiz, web derlemesi başarılı; e2e 136/136 (masaüstü + mobil, 3,7 dk; yeni `vardiya.spec.ts`). Ekran görüntüleri 360/390/768/1024/1440: `/mnt/project-files/paket-09/vardiya/`. Gerçek belge doğruluğu ve gerçek kullanıcı testi YAPILMADI.

## 2026-12-17 — Paket 09 son tamamlamalar 09.16–09.22 (istek 18:56 TSİ; aynı dal, YAYIN YOK, OCR kapalı, Paket 10 yok)
- 09.16 Cari: her para hareketine karşı taraf türü (tedarikçi, müşteri, personel, ortak, banka, kamu kurumu, grup şirketi, diğer; iç transfer "İç transfer", cari açılmaz). Cari kartında "İşlemler ve ödeme durumu" (toplam, ödenen, kalan, vade, son ödeme, hesap, yöntem, fatura, irsaliye, belge, kaydeden) ve "Aylık ve yıllık" (alış, ödeme, satış, tahsilat, borç/alacak). Ödeme durumu (ödendi/kısmi/ödenmedi) gerçekleşen ödemelerden FIFO ile, vade durumu ayrı. Peşin alış bakiyesi 0 olsa da geçmişte kalır. Gelir ve gider listesine "Karşı taraf" sütunu; cariye "Kurum türü".
- 09.17 Ortaklar: 10 işlem türü (çekiş, yatırma, ortağa borç geri ödemesi, ortak adına ödeme, ortağın şirket adına ödemesi, masraf iadesi, avans, sermaye, kâr dağıtım kararı, kâr payı ödemesi), nakit etkisi grupları (doğrudan / ortak adına üçüncü kişiye / gelen / nakitsiz). Ortak kartında türe göre toplamlar. "Para çıkışı raporu" günlük/aylık/yıllık/özel aralık, ortak ve işletme bazında. Grup Finans Panelinde yalnız `partners` izniyle "Ortak para hareketleri" (ortaklara ödeme, ortaklardan gelen, net çıkış; isim yok).
- 09.18 Personel ihtiyacı: şube yöneticisi görev × saat × kişi tanımlar (hafta içi, hafta sonu, belirli gün, özel tarih; özel tarih > gün > hafta içi/sonu). Vardiyada gün başlığında "N kişi eksik", gün ayrıntısında eksik/plansız/fazla aralıklar, mola kaynaklı eksik ayrı; mola başlangıcı girilebilir (boşsa ortada sayılır). Bir kişi aynı anda tek görev. Tanım yoksa uyarı yok.
- 09.19 Personel kartından hesap: "Sisteme giriş yetkisi ver" (e-posta, yetki profili, şube yöneticisi, kapsam, izinler; davet bağlantısı veya geçici parola). Hesap + kart bağlantısı tek işlemde; aynı karta/e-postaya ikinci hesap yok; şube yöneticisi ve finans çalışanı açamaz. Davet 72 saat, tek kullanımlık, yalnız özeti saklanır; `/davet/<anahtar>` sayfasında parola belirlenir. "Var olan hesaba bağla" korunur.
- 09.20 Kim Nerede telefonda önce şube özetleri (aktif, bugün/şu an planlı, teyit, izinli, eksik personel, planlanmamış vardiya), dokununca personel; tüm şubelerde isimle arama; masaüstü tabloları korunur. "Eksik" artık tanımlı ihtiyaca göre.
- 09.21 OCR Test Merkezi: karşılaştırmada "Gerçek/Sentetik" seçimi zorunlu, alan bazında okunan/doğru/sonuç (doğru, hatalı, boş), süre, bellek; rapor gerçek ve sentetik ayrı bölüm. Canlı açılış kontrol listesi `docs/paket-09/OCR-TEST-MERKEZI-CANLI-KONTROL.md`. Canlı OCR kapalı, eşzamanlılık 1.
- Migration (ekleyici): 20261225010000_paket09_son (counterparty.partyClass, staffing_need, work_shift.breakStart, user_invite + user_invite_lookup, ocr_test_run.sampleOrigin).
- Testler (2026-12-17 ~19:45 TSİ): core 206/206, API 235/235 (58 dosya; yeni paket09-son), e2e 142/142 (masaüstü + mobil; yeni paket09-son.spec.ts), lint + typecheck temiz, web derlemesi başarılı. Ekran görüntüleri 360/390/768/1024/1440: `/mnt/project-files/paket-09/son/` (yatay taşma yok). Gerçek belge doğruluğu ve gerçek kullanıcı testi YAPILMADI.


## 2026-12-17 — Paket 09.23: kişisel QR kart ve hızlı giriş (istek 20:53 TSİ; aynı dal, YAYIN YOK, OCR kapalı)
- Ekli 09.23 dosyası bize ulaşmadı; kapsam kullanıcının mesajından alındı (kart, kısa PIN, yetkili şube cihazı, geçiş anahtarı, kart yönetimi, giriş istatistikleri, personel ve vardiya bütünleşmesi, yazdırılabilir kart). Dosya gelince güvenlik ve test senaryoları ona göre tamamlanacak.
- Kişisel QR kart: Personel › Giriş kartları. Seçilen personele toplu kart üretimi (en çok 100), mevcut etkin kart varsa yenisiyle değiştirilir. Kart yalnız şube personeli hesabına verilir; hesabı olmayan personel için yalnız açık seçenekle "yalnız kartla giriş yapabilen" şube personeli hesabı açılır (rastgele parola, izinsiz, ana şube kapsamı). Kartta ad, şube, kart no (DK-XXXX-XX) ve QR; anahtar yalnız sha256 özetiyle saklanır.
- İlk kullanım: kâğıttaki 6 haneli etkinleştirme kodu (14 gün) + kişinin belirlediği 4–6 haneli PIN. Kolay PIN'ler (1111, 1234, 1212, 19xx/20xx yılları) reddedilir. PIN ve etkinleştirme kodu scrypt + tuz ile saklanır.
- Yetkili şube cihazı: merkez cihaz ekler, 15 dakikalık tek kullanımlık eşleştirme QR'ı açılır, cihaz şubeye bağlanır (httpOnly çerez, yalnız özet saklanır). Kart yalnız kendi şubesinin yetkili cihazında çalışır; QR zorunlu şubede yetkili cihaz QR bağlantısının yerini tutar. Cihaz iptal edilince o cihazdaki oturumlar düşer.
- Kilit: 5. hatada 15 dk, 10. hatadan itibaren her 5 hatada 60 dk; merkez kilidi açabilir, PIN'i sıfırlayabilir (yeni etkinleştirme kodu), kartı iptal eder veya kayıp bildirir; şube yöneticisi kendi şubesindeki kartı kayıp bildirebilir. İptal/kayıp/yenileme o kartla açılmış oturumları hemen sonlandırır.
- Vardiya bütünleşmesi: şube ayarında "Kartla giriş yalnız vardiya saatinde" (varsayılan kapalı). Açıkken yalnız yayımlanmış vardiyanın 60 dk öncesi–60 dk sonrası arasında kartla giriş. Girişte kişinin bugünkü vardiyası gösterilir; istatistikte vardiya dışı giriş sayılır. Ekip görünümünde kart durumu.
- Ortak cihazda 10 dk hareketsizlikte otomatik çıkış; ortak cihazda geçiş anahtarı eklenemez. Şube personeli "Hesabım" bölümünden PIN'ini değiştirir.
- Geçiş anahtarı (WebAuthn, @simplewebauthn, kullanıcı doğrulaması zorunlu): merkez, finans ve patron hesapları kendi cihazlarına ekler (Hesabım › Geçiş anahtarlarım; Patron Özeti › Geçiş anahtarı) ve parolasız giriş yapar. Yanlış köken, tekrar kullanılan sınama, sayaç geri dönüşü, kapalı hesap reddedilir.
- Giriş istatistikleri: yönteme göre başarı/hata, hata oranı, ortanca süre, parolasız giriş payı (payda yoksa gösterilmez), şube bazında, vardiya dışı, hata nedenleri, kilitlenmeler, günlük dağılım, son 50 giriş. IP, PIN veya anahtar saklanmaz. İstatistik bu sürümden itibaren toplanır.
- Yazdırma: Dijitai kurumsal tasarımında 85,6 × 54 mm personel kartı (A4'e 2 sütun, kesim payı) ve ayrı etkinleştirme kâğıdı; yazıcıda %100 ölçek uyarısı.
- Migration (ekleyici): 20261226010000_quick_login. Yeni ortam değişkenleri DEPLOYMENT §9.9.
- Testler (2026-12-17 ~21:50 TSİ): core 214/214 (yeni quick-login 8), API 244/244 (59 dosya; yeni paket09-kart 9 test: cihaz eşleştirme tek kullanım/süre/iptal, kart + etkinleştirme + zayıf PIN + kilit + kilit açma + PIN değiştirme/sıfırlama, iptal/kayıp/yenileme oturum düşürme, başka şube cihazı, başka müşteri, pasif personel, finans/patron 403, sınırlı kapsamlı yönetici, şube yöneticisi kayıp bildirimi, vardiya zorunluluğu, QR zorunlu şube + yetkili cihaz, geçiş anahtarı yanlış köken/sınama tekrarı/sayaç geri dönüşü/UV/kapalı hesap/kaldırma; yanıt ve denetim kaydında sır yok), e2e 146/146 (masaüstü + mobil; yeni paket09-kart.spec.ts, geçiş anahtarı tarayıcının sanal doğrulayıcısıyla), lint + typecheck temiz, web derlemesi başarılı. 360/390/768/1024/1440'ta yatay taşma yok; görüntüler `/mnt/project-files/paket-09/kart/`. Gerçek telefon kamerasıyla QR okuma, gerçek yazıcı çıktısı ve gerçek kullanıcı testi YAPILMADI.

## 2026-12-18 — Paket 09.23 kullanıcı dosyasına göre yeniden düzenleme (YAYIN YOK)
- Dosya 01:25 TSİ ulaştı (`docs/paket-09/09.23-QR-GIRIS-ISTEK.md`). 6942e52'deki ilk sürüm dosyaya göre değiştirildi; kararlar DECISIONS "Paket 09.23".
- Sunucu: sürümlü opak QR (`DJF1.`), tek kullanımlık 3 dk doğrulama isteği, cihaz anahtarı (WebCrypto ECDSA) ile imzalı okutma, 6 haneli PIN, 10 dk'da 5 hata → 15 dk (kart+hesap; cihaz 15), merkeze tekrar uyarısı, sunucu oturum kaydı (kilit/kapanış/çıkış), kart oturumunda yönetici ek doğrulaması, şube bazlı özellik anahtarı (varsayılan kapalı), kart durumları (askı, süresi doldu, iptal nedenleri), personel ayrılma/hesap kapama/rol-yetki değişikliğiyle kart ve oturum kapanışı, Giriş hareketleri (6 sayaç, filtreler, kişi özeti, yönetici işlemleri).
- Ekranlar: Personel › Hızlı giriş (Kartlar / Yetkili cihazlar / Şube ayarları / Giriş hareketleri), A4 kesim çizgili kart baskısı (kısa ad, son 4 karakter, QR; şube ve PIN yok) ve ayrı etkinleştirme kâğıdı, şube cihazı eşleştirme (anahtar üretimi), kart okut → PIN/etkinleştirme → vazgeç ve süre sayacı, kilit ekranı (PIN ile devam, "Çıkış / Personel değiştir"), yönetici ek doğrulaması, "Bu telefonda hızlı giriş ayarla", kart + geçiş anahtarı, personel kartında "Hızlı giriş" bölümü. `/sube/kart` kaldırıldı.
- Migration `20261226010000_quick_login` yerinde yeniden yazıldı (hiç yayınlanmadı): +login_session, +quick_login_request; login_event olay türleriyle; branch_setting'e quickLoginEnabled, terminalLockMinutes, terminalCloseMinutes.
- Testler: core quick-login 10 test; API paket09-kart 14 test (kabul senaryoları 1–7), tüm API 249/249; e2e pilot (1 şube, 1 cihaz, 2 personel, 1 yönetici; masaüstü + mobil) ve tam e2e regresyonu (sonuç teslim raporu §11). Gerçek kamera, gerçek yazıcı, gerçek telefon/WebAuthn ve gerçek personelle deneme YAPILMADI.


## 2026-12-18 — Paket 09.23 son kontroller (08:59 TSİ isteği)
- Merkez › Hızlı giriş › Giriş hareketleri kişi ve kart bazında denetlendi. Eklenenler: kişi özetinde hatalı PIN, başarılı giriş (kart + diğer), son giriş şubesi/cihazı, kullanılan cihaz sayısı; yeni **Kart özeti** (QR okutma, başarılı, başarısız, hatalı PIN, reddedilen, son giriş, şube/cihaz, oluşturma/iptal tarihi ve tüm zamanların kart geçmişi: üretim, yenileme, askı, iptal, PIN sıfırlama, kilit açma); yeni **Şüpheli giriş hareketleri** (sabit kurallar: deneme sınırı, tekrarlanan kilit, iptal/askıdaki kart, başka şube/müşteri/tanınmayan kart, şube personeli olmayan/kapalı hesap kartı, aynı kartta dönemde 3+ hatalı deneme, vardiya dışı kart girişi, yönetici doğrulaması başarısız). Bugün/hafta/ay/özel aralık filtresi zaten vardı. Mobilde tablolar ilk 10 satır + "Tümünü göster".
- Bağımsızlık testi: yalnız okutma oturum açmaz; parola girişi okutma yazmaz; oturum kapanışı okutma ve çalışma kaydını değiştirmez; kart girişi çalışma/kasa/teslim/yevmiye kaydı oluşturmaz (API paket09-kart senaryo 7).
- Ara sıra bozulan `paket09-zpos` testi: okuma belge satırı okunduktan hemen sonra bitince öneri boş ama "okundu" görünüyordu. `withReading` artık bu durumda "okunuyor" der; ekran bir sonraki yoklamada öneriyi alır (6/6 tekrar geçti).
- Mobil pilot e2e'nin arka arkaya çok çalıştırmada bozulması: IP başına dakikada 120 hızlı giriş isteği sınırı (beklenen davranış; sunucu nginx arkasında gerçek istemci IP'sini kullanıyor). Sınır yükseltilerek 5/5 geçti; tek tam koşuda sorun yok.
- Testler: core 218, API 249/249, e2e 146/146, lint/tsc/derleme temiz; 360–1440 taşma yok.

## Ara paket 09.24–09.29 (2026-12-18, dal claude/ara-09-24-09-29, YAYIN YOK)
- Mobil personel paneli (kayıtlı kişisel telefon: merkez onayı veya 24 saatlik tek kullanımlık kod, kişi başı bir telefon), konum kontrollü mesai (sunucu kararı, mesafe ≤ yarıçap, ham koordinat saklanmaz, idempotent), düzeltme talebi (kendi talebine karar yok), Dijitai Pass envanteri/atama/baskı/iade/devir, sorumluluk şablonları + kişiye özel + zimmet ad listesi, günlük görevler (tek sefer/haftalık, Tamamla/Sorun bildir), beklenen teslimat → mal kabulü (fark incelemeye, stok bir kez, finans yok).
- Testler: core 226, API 264 (61 dosya; 15 yeni kabul testi 01–16), e2e 150/150, lint/tsc/derleme temiz; eski kod 41a8b65 yeni şemada 249/249; dolu eski şemada migration 48→49 provası geçti. 57 ekran görüntüsü (360–1440).
- Düzeltilenler: DEVICE_PROOF 401→409; çok kısa mobil kayıt ekip ekranını çökertiyordu (core `workedMinutes`); tamamlanan görev dikkat listesine düşüyordu; "Bugün: –"; merkez telefon listesi varsayılan olarak yalnız talep/telefonu olanlar.
- Yapılmayan: gerçek cihaz/PWA, iç mekân GPS, gerçek kart baskısı ve kamera, gerçek kullanıcı testi. Sayım/fire kaynak modülü yok. Rapor docs/ara-09-24-09-29/TESLIM-RAPORU.md.

## Paket 09.30 revizyon (2026-12-18, dal claude/ara-09-24-09-29, YAYIN YOK)
- İstek 11:55 TSİ: personel ana ekranı (mesai ana eylem, kasa vardiyası yalnız kasa yetkilisine), personelde biyometri yok, ekran açılışında konum kontrolü, çift mesai senaryoları, Dijitai Pass NFC kart tasarımı ve altyapısı, sevkiyat QR ve teslim doğrulaması, teslim seçenekleri ve geçmişi, Holy Cup Master sözleşmesi, sayım/fire belgesi.
- Testler: core 233, API 278 (62 dosya), e2e tam koşu (rapora bakın), eski kod 41a8b65 yeni şemada, migration provası 48→50 (eski kodla doldurulmuş veritabanı).
- Ekranlar `/mnt/project-files/paket-09.30/ekranlar/`. Rapor `docs/paket-09.30/TESLIM-RAPORU.md`.

## Paket 09.32 şube yöneticisi ve ekip yönetim merkezi (2026-12-18, dal claude/paket-09-32-ekip, YAYIN YOK)
- İstek 14:36 TSİ: unvan ≠ yetki, ekip merkezi sayaçları, vardiya grupları, departman ihtiyacı, sorumluluk dağılımı, personel detayı (hassas alan yok), hızlı işlemler, merkez şube takibi, akıllı uyarılar, sade mobil ekran.
- Testler: core 244, API 285 (63 dosya; paket0932 7 kabul testi), e2e 154/154, eski kod 41a8b65 51 migration'lı şemada 249/249, migration provası 50→51 (4b4cc03 sentetik verisiyle). Lint/tsc/derleme temiz; 360–1440 taşma yok.
- Ekranlar `/mnt/project-files/paket-09.32/ekranlar/`. Rapor `docs/paket-09.32/TESLIM-RAPORU.md`.

## Paket 09.33 personel operasyonlarının tamamlanması (2026-12-18, dal claude/paket-09-33-personel-operasyon, YAYIN YOK)
- İstek 17:26 TSİ: gerçek mola, mobil izin merkezi, vardiya grubu/değiş tokuş/bildirim, personel detayı, ekip merkezi düzeni, uyarı seviyeleri, merkez takibi, Dijitai Pass uyumu (yeni altyapı yok), performans 10/70–30/300–100/1000.
- Testler: core 253, API 298 (paket0933 13 kabul testi), e2e 156/156, eski kod 41a8b65 52 migration'lı şemada 249/249, migration provası 51→52 (415083b verisiyle). Lint/tsc/derleme temiz.
- Performans: şube kapsam kontrolündeki N+1 giderildi; şube takibi şube sayısıyla doğrusal (rapor §9).
- Ekranlar `/mnt/project-files/paket-09.33/ekranlar/` (105). Rapor `docs/paket-09.33/PAKET-09.33-TESLIM-RAPORU.md`. Gerçek kullanıcı testi yapılmadı.

## Yayın hazırlığı 09.24–09.33 (18.12.2026, yayında değil)
- Kullanıcı "sıradaki aşamaya geç" dedi; Paket 10 kapsamı tanımlı olmadığından seçenek kartı soruldu, önerilen yayın hazırlığı yapıldı.
- 48→52 yerel prova: `compare-snapshot.sh` GEÇTİ, eski tablo sayıları ve finans karmaları aynı; eski ve yeni kod duman testi geçti. Ayrıntı `docs/yayin-09.24-09.33/YAYIN-HAZIRLIGI.md`.
- Merkez Şube ayarlarına geç kalma toleransı ve aynı anda mola sınırı eklendi. API 299 geçti (3 atlandı), ilgili e2e 6/6.
- YAYINDA 2026-12-18 23:37 TSİ (71c4f20, 52 migration); geri dönüş release.sh 41a8b65.

## Paket 10 — müşteri kurulumu, uç taraması, lisans/kota, felaket kurtarma (19.12.2026, yayında değil)
- Kullanıcı "sıradaki aşamaya geç"; kapsam CLAUDE.md §6 adım 8'den seçildi (Paket 10 tanımı projede yoktu).
- 445 uçluk otomatik yetki ve müşteri ayrımı taraması (`paket10-uc-taramasi`); logo/renk uçlarında 500 düzeltildi; P2025 artık 404.
- `tenant_plan` + `assertQuota` + plan-cli + Sistem durumu "Lisans ve kullanım" kartı; varsayılan sınırsız.
- `restore.sh KEEP_OWNERSHIP=1`; yerel felaket kurtarma provası geçti; `docs/FELAKET-KURTARMA.md`.
- Testler: core 253, API 309 (+3 atlandı), e2e 158 (iki saate/güne bağlı test düzeltildi). Rapor `docs/paket-10/PAKET-10-TESLIM-RAPORU.md`.

## Paket 10.1 — SaaS dayanıklılığı, güvenlik ve yayın kabul kontrolleri (19.12.2026; YAYINDA 2026-12-21 14:14 TSİ, 3770696, 54 migration)
- Dal `claude/paket-10-1-dayaniklilik` (760f971 üstüne). +1 migration `20261231020000_paket_10_1_haklar` (canlı 52→54).
- Atomik kota (advisory xact lock, 24 eşzamanlı istek testi + kontrol deneyi); dosya alanı ölçümü (sha256 tekil), başarısız yükleme kaydı, Sistem durumu "Dosya alanı" kartı.
- İçerik bazlı izolasyon taraması 6.471 istek; 19 açık uç matrisi `docs/GUVENLIK-ACIK-UCLAR.md`; kart/cihaz sır testi.
- Bulgu: canlı yedeklerde hak satırı yok ve canlı benzeri kurulumda `finans_app` 81 tabloda fazla haklı. Düzeltme: backup.sh, restore.sh `DATA_ONLY=1`, 01-roles.sql, hak migration'ı, `deploy/sql/acl-check.sql`. Sentetik belge + veritabanı kurtarma tatbikatı geçti.
- Takvim denetimi: gece yarısını geçen ihtiyaç aralığı ve dünden süren vardiya hataları düzeltildi (`team.service.ts`, `staffing.ts`), kalıcı test.
- Testler: core 255; API 323 (+3 atlandı) × 4 koşu (varsayılan, cumartesi New York, pazar 23:57, pazartesi 00:40 UTC); e2e 160 (1 test verisi çakışması düzeltildi, 2/2 yeniden geçti); tsc, lint, derleme geçti; eski kod 71c4f20 54 migration'lı şemada 299 geçti.
- Belgeler: `docs/PAKET-10.1-TESLIM-RAPORU.md`, `FELAKET-KURTARMA.md` (yeniden yazıldı), `RPO-RTO-ONERISI.md`, `YEDEK-ANAHTARI-KILAVUZU.md`, `LISANS-MODELI-ANALIZI.md`.

## Paket 10.2 — kritik belge kotası, lisans sayaçları, saatlik yedek (21.12.2026; YAYINDA 16:51 TSİ, 9b1d961, 55 migration; saatlik yedek açık)
- Dal `claude/paket-10-2-lisans-yedekleme` (3770696 üstüne). +1 ekleyici migration `20261231030000_paket_10_2_belge_eksigi` (canlı 54→55, `document_gap`).
- A: kritik belge (gider belgesi, Z raporu, POS gün sonu, ödeme dekontu) sunucuda kayda göre sınıflanır; %10 ek alan; %80/%100/ek alan dolu bildirimleri; ek alan da doluysa kayıt korunur, eksik belge açılır, aynı kayda yüklenince kapanır.
- B: ayrı lisans sayaçları yalnız bilgi (merkez, patron, etkin personel kişi bir kez, etkin şube, şirket — firmasız kasa hariç, belge alanı).
- C: saatlik şifreli yedek (`BACKUP_KIND=hourly`, ayrı klasör, 48 saat), ortak `flock`, kurtarma noktası kartı ve uyarısı; zamanlayıcı yalnız `install-app.sh saatlik-yedek` ile açılır.
- D: `docs/HIZ-SINIRI-INCELEMESI.md` (öneri; kod değişmedi). E: anahtar kılavuzunda tam dosya doğrulaması.
- Testler: core 255, API 334 (+3 atlanan performans), hak denetimi 55 migration GEÇTİ. Rapor `docs/PAKET-10.2-TESLIM-RAPORU.md`.

## 2026-12-25 — A7b Holy Cup Master gün cirosu (`claude/a7b-canli-2`, taban 8d1b208; 01c3910 ile 25.12 yayında)
- Alıcı uç `POST /api/entegrasyon/holy-cup-master/gun-cirosu` (makine anahtarı, sha256), merkez ekranı `/holy-cup-master` (bekleyen gün cirosu, karar, düzeltme kapatma, anahtar, şube ve ödeme eşlemesi).
- Tekrar koruması: eventId, revizyon, `ext-day:<id>:<kod>` yevmiye anahtarı, aynı güne başka kaynaktan satış varsa yazma yok.
- Testler: holy-cup-gun-cirosu 1/1; API 356 geçti, 5 OCR ortam hatası (bkz. HANDOVER); web tsc ve eslint temiz.

