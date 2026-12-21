# Paket 10.1 — SaaS dayanıklılığı, güvenlik ve yayın kabul kontrolleri

Teslim: 2026-12-19 · Dal `claude/paket-10-1-dayaniklilik` (760f971 üstüne) · **YAYINDA DEĞİL**
Canlı sürüm değişmedi: 71c4f20 (52 migration). Canlı sunucuya ve canlı veritabanına bağlanılmadı.

## 0. Önce okunması gereken düzeltme

Paket 10 raporu "yedekten yeni veritabanına geri yükleme yerelde denendi, veriler birebir aynı, uygulama çalıştı" diyordu. Bu deneme **yerelde `--no-privileges` olmadan alınmış** bir dökümle yapılmıştı. Canlıdaki `backup.sh` dökümü `--no-owner --no-privileges` ile alıyor. Bu pakette canlıyla aynı biçimde alınan dökümle yeniden denendi ve şu çıktı:

- Canlı biçimdeki yedekte **hiç GRANT/REVOKE satırı yok** (155 sahiplik satırı var, 0 hak satırı).
- Bu yedek Paket 10'daki `KEEP_OWNERSHIP=1` yoluyla açılırsa uygulama rolü (`finans_app`) hiçbir tabloya erişemez; uygulama çalışmaz.

Yani Paket 10'daki "felaket kurtarma doğrulandı" ifadesi **canlıdaki gerçek yedekler için doğru değildi**. Bu pakette iki yoldan düzeltildi (§4): bugünkü yedekler için `DATA_ONLY=1` geri yükleme yolu eklendi ve sınandı; yeni sürümle birlikte yedekler hakları da içerecek biçimde alınacak. `KEEP_OWNERSHIP=1` artık hak satırı olmayan bir yedekte açıkça durur (çıkış 6).

## 1. Kapatılan eksikler

| # | Konu | Sonuç |
|---|---|---|
| 1 | Eşzamanlı kota | Kota kontrolü ve kayıt oluşturma aynı işlemde, müşteri ve kota türüne özel kilitle. 24 eşzamanlı istekte sınır aşılmadı (§3) |
| 2 | Dosya alanı | Tüm müşteri dosyalarının envanteri, gerçek alan ölçümü (aynı dosya bir kez), başarısız yükleme kaydı, tutarlılık denetimi, Sistem durumu "Dosya alanı" kartı (§5) |
| 3 | İzolasyon | 445 uç taraması korundu. Üstüne içerik bazlı (isim, tutar, vergi no, dosya) 6.471 istekli tarama ve diğer müşterinin kayıt içeriği karması eklendi. 19 açık uç matrisi `docs/GUVENLIK-ACIK-UCLAR.md` (§2) |
| 4 | Tam sistem yedeği | Bileşen envanteri ve sentetik belge + veritabanı birlikte kurtarma tatbikatı (§4). Yedeklerin hak satırı içermediği bulundu ve düzeltildi |
| 5 | RPO/RTO | Alternatifler karşılaştırıldı, öneri `docs/RPO-RTO-ONERISI.md`. Canlı zamanlama değiştirilmedi (§6) |
| 6 | Sahip anahtarı | İkinci kopya ve doğrulama kılavuzu `docs/YEDEK-ANAHTARI-KILAVUZU.md`. Gerçek anahtara dokunulmadı |
| 7 | Sunucu ortamı | Belgelere göre Ubuntu 24.04.1, panelsiz. AlmaLinux/Plesk bu üründe geçmiyor. Bağımlılık listesi `docs/FELAKET-KURTARMA.md` §3 (§7) |
| 8 | Migration | Tarih açıklaması, 52→54 provası, eski kod 71c4f20 yeni şemada (§8) |
| 9 | Lisans | Pilot limitleri yalnız belge. Sayım analizi `docs/LISANS-MODELI-ANALIZI.md`. Kimsenin limiti değişmedi |
| 10 | Tam regresyon ve takvim | §9. Takvim denetimi gece yarısını geçen vardiyada **iki gerçek hata** buldu ve ikisi düzeltildi (aşağıda) |

## 2. Güvenlik sonuçları

**Bulunan ve düzeltilen iki sorun**

1. **Yedekte hak satırı yok** (yukarıda §0). `backup.sh` artık `--no-owner --no-privileges` kullanmıyor; `restore.sh` iki yolu da güvenli hale getirdi.
2. **Uygulama rolünde fazla hak (yalnız canlı benzeri kurulumda).** `deploy/sql/01-roles.sql` içindeki varsayılan haklar, sonradan oluşturulan her tabloda `finans_app`'e silme ve güncelleme hakkı veriyordu. Test ve geliştirme veritabanlarında bu varsayılan yok; bu yüzden önceki testler yakalamadı. Canlı kurulum betikleriyle hazırlanan 52 migration'lı veritabanında **81 tabloda** beklenenden fazla hak bulundu (61 tabloda DELETE, 14'te UPDATE+DELETE, 4'te UPDATE, `ocr_control`'de INSERT+DELETE, `tenant_plan`'da INSERT+UPDATE+DELETE). RLS müşteri ayrımı bundan etkilenmez (satır politikaları yine geçerli); ama "kesinleşen kayıt silinmez" kuralını veritabanı düzeyinde zayıflatıyordu. Canlıda gerçekten böyle olup olmadığı **doğrulanmadı** (canlıya bağlanılmadı); kurulum betikleri aynı olduğu için büyük olasılıkla öyle.
   - Düzeltme: yeni migration `20261231020000_paket_10_1_haklar` fazla hakları geri alır ve varsayılanı kaldırır. Yalnız hak değiştirir; tablo, veri, satır politikası değişmez.
   - Salt okunur denetim betiği `deploy/sql/acl-check.sql`: canlı benzeri 52 migration'da "81 FARK", migration sonrası "HAK DENETİMİ GEÇTİ".

**İzolasyon taraması (yeni, `test/paket101-izolasyon.test.ts`)**
- B müşterisine özel işaret metni işletme, şube, personel, kullanıcı ve hesap adlarına, cari vergi numarasına (9876501234), yevmiye tutarına (987.654,31) ve açıklamasına, belge adı ve içeriğine yerleştirildi.
- A müşterisinin merkez yöneticisi, finans çalışanı ve patronu: tüm GET uçları, arama parametreli istekler (q/ara/search), B kimlikli filtreler, parametreli uçlarda 9 B kimliği ve değişiklik yapan uçlarda B kimlikli gövdeler.
- Yanıt gövdesi ve başlıkları tarandı (isteğin kendi gönderdiği kimliğin yankısı hariç). Tarama sonunda B'nin tablo içerik karması (yalnız satır sayısı değil) değişmemiş olmalı.
- Sonuç: **6.471 istek, sızıntı 0, B'nin verisinde değişiklik 0.**
- Mevcut 445 uç taraması (`paket10-uc-taramasi`) aynen korunuyor ve geçiyor.

**Açık uçlar:** 19 oturumsuz uç için amaç, neden açık, doğrulama, hız sınırı, tekrar kullanım koruması ve veri kapsamı matrisi: `docs/GUVENLIK-ACIK-UCLAR.md`. Test: her uca 5 bozuk gövde gönderildi; 5xx yok, sır veya iç bilgi yok.

**Kart ve cihaz uçları:** eşleştirme, sınama, okutma, yanlış/doğru PIN, tekrar gönderilen doğrulama (reddedildi), tekrar kullanılan tek kullanımlık değer (reddedildi), vazgeç, cihaz, geçiş anahtarı seçenekleri, bilinmeyen kart ve cihazsız istek. Hiçbir yanıtta QR içeriği, etkinleştirme kodu, PIN, sır veya müşteri kimliği yok.

**Not:** hız sınırları süreç belleğinde tutuluyor; API yeniden başlarsa sayaçlar sıfırlanır. Tek API süreci olduğu sürece doğru çalışır (açık risk, §10).

## 3. Kota eşzamanlılık testleri

**Yaklaşım:** Kota kontrolü kaydı oluşturan işlemin içinde yapılıyor. Sınır tanımlıysa önce `pg_advisory_xact_lock(hashtext('quota:' || müşteri), kota_türü)` alınıyor, sonra sayılıyor, sonra kayıt yazılıyor. Kilit işlem bitince (onay veya geri alma) kendiliğinden bırakılıyor.
- Kilit müşteri ve kota türüne özel: farklı müşteriler ve aynı müşterinin farklı kota türleri birbirini beklemez.
- Sınırsız müşteride kilit hiç alınmıyor; davranış ve hız eskisiyle aynı.
- Pasif personeli etkinleştirme ve kullanıcıyı yeniden açma aynı kontrolden geçiyor.
- Kota reddi işlemi geri aldığı için yarım kayıt kalmıyor.

| Test (`test/paket101-kota-eszamanli.test.ts`, 24 eşzamanlı istek) | Sonuç |
|---|---|
| Şube: 1 boş yer | Tam 1 oluştu, 23 ret; şube–işletme bağı yalnız oluşana yazıldı |
| Şube: kota dolu | 24'ü de ret (422), yeni satır 0 |
| İşletme +2 ve kullanıcı +3 aynı anda | Tam 2 ve tam 3 |
| Pasif personel etkinleştirme, 2 boş yer | Tam 2 |
| Belge alanı 1 MB, ~400 KB dosyalar | Tam 2 kabul; retler "başarısız yükleme" olarak kaydedildi, kayıtta dosya adı yok |
| Farklı müşteri bekletmiyor | A'nın kilidi tutulurken B'nin isteği 1,5 sn içinde 201; A bekledi |
| Sınırsız müşteri | Kilit hiç alınmadı |

**Kontrol deneyi:** kilit satırı geçici olarak kaldırılınca 3 test başarısız oldu (sınır aşıldı). Yani test gerçekten yarışı yakalıyor.

## 4. Tam sistem kurtarma testi

**Envanter** (ayrıntı `docs/FELAKET-KURTARMA.md` §2): müşteri dosyalarının tamamı veritabanında (`document_content`, `leave_attachment`, `business.passLogo`). Kodda nesne deposu istemcisi ve dosya sistemine belge yazımı yok. R2'de **müşteri belgesi yok**; yalnız şifreli yedekler ve SECRETS_KEY kurtarma kopyası var. Bu yüzden bu üründe veritabanını belgelerle birlikte kurtarmak, dosyalar açısından tam kurtarma demektir. Yapılandırma dosyaları, JWT ve veritabanı parolaları, R2 erişim anahtarı ve TLS yedeklenmiyor; bunlar yeniden üretilir (belgede adım adım). DNS ve sahip anahtarı kullanıcı erişimi gerektirir.

**Tatbikat** (yerel, bağımsız PostgreSQL 16, sentetik veri; gerçek belge kopyalanmadı):
Sentetik belge: 204.887 bayt, sha256 `bf2ad65e…`, bir yevmiye kaydına bağlı.

| Adım | Sonuç |
|---|---|
| Canlı biçimde döküm (`--no-owner --no-privileges`) | 155 sahiplik, 0 hak satırı |
| Bu dökümle `KEEP_OWNERSHIP=1` | Çıkış 6, açık mesaj, yarım veritabanı silindi |
| Bu dökümle `DATA_ONLY=1` (kurulum betikleri + migration ile hazırlanmış boş veritabanına) | 1,17 sn. Satır politikaları, fonksiyonlar, tetikleyiciler aynı; 122 tabloda satır sayıları aynı; 4 belgenin içerik karması ve bağları aynı; uygulama rolü hak farkı 0 |
| Uygulama kontrolü (geri yüklenen veritabanına bağlı API) | Belge indirme 200, sha eşleşti, yevmiyeye bağlı; panel, hareketler, cariler 200; yazma 201 |
| Migration listesi farklı hedef | Çıkış 8, hiçbir şey yazılmadı |
| Yeni biçimde döküm (haklar dahil) ile `KEEP_OWNERSHIP=1` | 1,49 sn. Haklar ve varsayılanlar aynı; uygulama kontrolü geçti |
| Varsayılan geri yükleme testi modu | Çalışıyor |

**Gerçek ortamda yapılmadı:** gerçek sunucu kaybı, yeni sunucuya kurulum ve R2'den indirme süresi. Bu yüzden RTO hâlâ ölçülmemiş hedeftir.

## 5. Dosya depolama kapsamı

| Dosya türü | Nerede | Kotada |
|---|---|---|
| Fatura PDF/foto, fiş, Z raporu, POS belgesi, irsaliye, dekont, OCR için yüklenen görseller | `document_content` | Evet |
| İzin ve rapor ekleri | `leave_attachment` | Evet |
| Dijitai Pass kart logosu | `business.passLogo` | Evet |
| e-Fatura XML, CSV/XLSX aktarım dosyaları | Saklanmıyor (alanlar ve dosya özeti saklanır) | — |
| OCR Test Merkezi görselleri | Yalnız bellekte | — |
| Personel özlük ve zimmet belgeleri, şirket logosu dosyası | Bu sürümde yükleme yok | — |

- **Aynı dosya bir kez sayılır:** aynı içerik (sha256) birden fazla kayda bağlıysa kotaya bir kez girer. Kart "lisansta sayılan" ve "diskte kaplanan" değerleri ayrı gösterir.
- **Ayrı raporlananlar:** son 30 günde başarısız yüklemeler (neden koduna göre: dosya türü, mükerrer belge, kota dolu vb.), içeriği eksik belge, sahipsiz içerik, boyut uyuşmazlığı, kaldırılmış belgelerin alanı.
- **Kota dolunca:** mevcut belgeler silinmez ve indirilebilir (testle doğrulandı); finans kaydı girilebilir (testle doğrulandı); yükleme açık hata mesajıyla reddedilir ve kaydedilir; merkez yöneticisi %80'de "Sınıra yakın", dolunca uyarı görür.
- **Kritik belgeler için öneri (onay bekliyor, uygulanmadı):** `docs/LISANS-MODELI-ANALIZI.md` §4. %80 uyarısı, kritik belge türleri için %10 ek pay, kota dolunca belgesi yüklenemeyen kaydın eksik belge kuyruğuna düşmesi, hiçbir zaman otomatik silme yok.

## 6. RPO/RTO önerileri (özet; uygulanmadı)

Ayrıntı `docs/RPO-RTO-ONERISI.md`.
- **Kısa vade:** günlük yedek aynen kalır; üstüne 07:00–24:00 arası saatlik şifreli döküm, 48 saat saklanır. RPO ≈ 1 saat. Bugünkü veritabanı boyutunda yük ve maliyet çok düşük.
- **Orta vade:** pgBackRest ile WAL arşivi ve belirli ana geri dönüş, `archive_timeout` 300 sn. RPO ≈ 5 dk. PostgreSQL yeniden başlatması gerekir; Holy Cup'ın aynı PostgreSQL kümesini kullanıp kullanmadığı önce doğrulanmalı.
- **RTO:** geçici bir sunucuda gerçek kurtarma tatbikatıyla ölçülmeli.

## 7. Sunucu ortamı

Belgelere göre (DEPLOYMENT.md §3, 2026-12-12 salt okunur ölçüm): Ubuntu 24.04.1 LTS, panelsiz, Nginx 1.24, PostgreSQL 16.16, Node 22.24. AlmaLinux ve Plesk bu ürünün belgelerinde ve betiklerinde geçmiyor; başka Dijitai ürünlerine ait olabilirler, tahmin yürütülmedi. DEPLOYMENT.md'deki "sunucuda başka ürün yok" ifadesi artık güncel değil (aynı sunucuda Holy Cup servisleri var). Bu pakette canlıya bağlanılmadığı için bu bilgiler yeniden doğrulanmadı. Yeni sunucu bağımlılık listesi: `docs/FELAKET-KURTARMA.md` §3.

## 8. Migration bilgileri

- Bu dalda canlıya göre **iki** yeni migration var (52→54):
  - `20261231010000_paket_10_plan` (Paket 10, lisans planı tablosu)
  - `20261231020000_paket_10_1_haklar` (bu paket, yalnız haklar)
- **Tarihin ileri olma nedeni:** Migration'lar ad sırasıyla uygulanıyor. Önceki paketler de sıralamayı korumak için ileri tarihli adlar kullanmıştı (son yayındaki `20261230010000_paket_0933`). Yeni ad bunun arkasına düşsün diye 20261231 seçildi. Ad yalnız sıra belirler; takvim anlamı yok. Sıra doğru olduğu için risk yok. Paylaşılmış geçmiş yeniden adlandırılmadı.
- **Prova** (canlı biçimde kurulmuş 52 migration'lı veritabanı, 71c4f20 tohum verisi, 14.858 yevmiye): hak denetimi önce 81 fark; migrate 1,37 sn; finans karşılaştırma anlık görüntüsü GEÇTİ (57 ölçü); hak denetimi sonra GEÇTİ; 54 migration kayıtlı.
- **Eski kod 71c4f20, 54 migration'lı şemada:** 64 test dosyası geçti (1 atlandı), 299 test geçti (3 atlandı). Yani kod geri alınırsa eski sürüm yeni şemayla çalışır.

## 9. Tam regresyon sonuçları

Tüm düzeltmelerden sonra her paket baştan çalıştırıldı.

| Paket | Komut | Sonuç |
|---|---|---|
| Çekirdek (birim) | `packages/core: pnpm exec vitest run` | 31 dosya, **255/255** |
| API + gerçek PostgreSQL (varsayılan, İstanbul) | `apps/api: pnpm exec vitest run` | 69 dosya, **323 geçti**, 3 atlandı |
| API — hafta sonu, gerçek cumartesi saati, `TZ=America/New_York` | aynı | **323 geçti**, 3 atlandı |
| API — pazar 23:57 (`TEST_NOW`) | aynı | **323 geçti**, 3 atlandı |
| API — pazartesi 00:40 (`TEST_NOW`), `TZ=UTC` | aynı | **323 geçti**, 3 atlandı |
| Uçtan uca (Playwright, masaüstü + mobil) | `apps/web: pnpm exec playwright test` | 160 test: 159 geçti, 1 kaldı → düzeltildi, yeniden çalıştırıldı 2/2 geçti (aşağıda) |
| Tip kontrolü | core, api, web `tsc --noEmit` | Geçti |
| Lint | api, web | Geçti |
| Üretim derlemesi | core + api + web `pnpm build` | Geçti; yerel sunucular derlenmiş sürümle çalıştı |

API koşularının içinde güvenlik ve izolasyon (`paket10-uc-taramasi`, `paket101-izolasyon`, `security`, `isolation`), kota eşzamanlılık (`paket101-kota-eszamanli`), dosya alanı (`paket101-depolama`) ve kart/cihaz testleri var. Yedekleme ve geri yükleme betikleri §4'teki tatbikatla (gerçek `backup.sh`/`restore.sh`, yerel PostgreSQL) sınandı.

**Kalan uçtan uca test:** `paket0930` (masaüstü) kart rengini rastgele seçiyordu; seçilen renk veritabanındaki kayıtlı renkle aynı çıkınca "Renkleri kaydet" düğmesi görünmüyor ve test zaman aşımına uğruyordu. Ürün hatası değil, test verisi çakışması. Test artık kayıtlı renkten farklı renk seçiyor; masaüstü ve mobil 2/2 geçti.

**Takvim denetiminde bulunan iki gerçek hata (düzeltildi)**
1. **Gece yarısını geçen ihtiyaç aralığı.** Ekip merkezinde "şu an" ihtiyacı ve plan açığı uyarısı saatleri metin olarak karşılaştırıyordu. 22:45–01:45 gibi bir aralık 23:57'de "şu an" sayılmıyor, eksik personel uyarısı çıkmıyordu. Artık dakika bazında karşılaştırılıyor (`inNeedRange`, `needRangeNotEnded`). Kim Nerede açık sayısı da aynı düzeltmeyi kullanıyor.
2. **Dünden süren vardiya.** Saat 00:40'ta, dün 22:00'de başlayıp hâlâ süren vardiya ve açık mesai ekip merkezinde ve personel detayında "Planlanmadı" görünüyordu. Artık dün başlayıp şu an süren vardiya ve açık mesai bugünün ekranında görünüyor; biten dünkü vardiya görünmüyor. Personelin kendi telefonundan mesai bitirmesi bundan etkilenmiyordu (açık mesai tarihten bağımsız aranıyor).
   - Kalıcı test: saati 00:40'a alan test (`paket0933`, "Paket 10.1: gece yarısını geçen vardiya"). Düzeltme geri alınınca test kalıyor (kontrol deneyi yapıldı).
   - Puantaj, bordro ve finans hesapları değişmedi; yalnız ekranın kimi gösterdiği değişti.

**Takvim determinizmi:** testler süreç saatini kaydırarak (`TEST_NOW`) ve farklı saat dilimlerinde (`TZ`) çalıştırıldı. Çekirdek: 6 an (pazar 23:59:30, pazartesi 00:00:30, cumartesi 02:30, 31 Aralık 23:59:50, 1 Ocak 00:00:30, cumartesi 12:00 İstanbul) × 4 saat dilimi (İstanbul, UTC, New York, Kiritimati) = 24 koşu, her biri 253/253. Not: veritabanı saati kaydırılamıyor; API koşularında yalnız uygulama saati kaydırıldı. Bu yüzden uygulama saati gerçek saatten **geriye** kaydırıldığında (ör. cumartesi 02:30 denemesi), kart eşleştirme bağlantısının süresi veritabanında dolmuş görünüyor ve 18 Dijitai Pass testi yalnız bu yüzden kalıyor (hepsi `PAIR_INVALID`). Gerçek sunucuda uygulama ve veritabanı aynı saati kullandığı için bu bir ürün hatası değil; aynı testler gerçek saatte New York saat diliminde 31/31 geçti. Hafta sonu senaryosu bu yüzden gerçek cumartesi saatiyle (bugün) koşuldu.

**Atlanan testler**
- API: 1 dosya, 3 test, `test/perf-0933.test.ts` (10/70, 30/300, 100/1.000 performans ölçümü). Uzun sürdüğü ve sonuç makineye bağlı olduğu için yalnız `PERF_0933=1` ile çalışır. Bu pakette performans kodu değişmedi.
- Bunun dışında atlanan test yok.

## 10. Açık riskler

1. Canlıdaki gerçek hak durumu doğrulanmadı. Yayından önce `acl-check.sql` salt okunur çalıştırılmalı.
2. Yeni sürüm yayınlanana kadar alınan yedekler hak satırı içermiyor; bunlardan kurtarma yalnız `DATA_ONLY=1` yoluyla yapılabilir (sınandı).
3. RTO ölçülmedi; gerçek sunucuda kurtarma tatbikatı yok.
4. Sahip anahtarının tek kopyası var.
5. Hız sınırları süreç belleğinde.
6. Holy Cup'ın aynı PostgreSQL kümesini kullanıp kullanmadığı bilinmiyor (WAL önerisini ve geri yüklemeyi etkiler).
7. Gerçek kullanıcı testi yapılmadı.

## 11. Yayın öncesi kontrol listesi

1. Kullanıcıdan açık "yeni sürümü yayınla".
2. Canlıda salt okunur `psql -f deploy/sql/acl-check.sql`; beklenen: fark listesi (81 civarı) veya GEÇTİ.
3. `preflight.sh` dalın son commit kimliğiyle (§13): şifreli yedek, R2 doğrulaması, migration provası.
4. `release.sh` ile yayın (52→54).
5. Yayın sonrası: `acl-check.sql` → GEÇTİ; sürüm; OCR kapalı; şube özellikleri kapalı; lisans "sınırsız"; Sistem durumu "Dosya alanı" kartı; Holy Cup çalışıyor.
6. İlk gece yedeğinden sonra: yedekte hak satırı var mı (`pg_restore -l | grep -c ' ACL '` > 0).

## 12. Geri dönüş planı

- Kod: `release.sh 71c4f20fba170becfe1a5ebccb0915b3028da45b`. Eski kod 54 migration'lı şemada test edildi.
- Migration 53 ve 54 geri alınmaz; ikisi de eski kodla uyumlu. Hak migration'ının etkisinin geri alınması gerekmez (eski kod silme yapmıyor; testler geçti).
- Gerekirse veritabanı: yayın öncesi yedekten `DATA_ONLY=1` ile (`docs/FELAKET-KURTARMA.md` §5).

## 13. Değiştirilen dosyalar

- Dal: `claude/paket-10-1-dayaniklilik` (temel 760f971, Paket 10)
- Commitler: `6ebc0e8` (kota, dosya alanı, izolasyon, yedek hakları ve kurtarma), `5678718` (gece yarısı düzeltmesi, takvim testleri, regresyon, rapor) ve bu bilgiyi ekleyen belge commit'i. Yayın için dalın son commit'i kullanılır (`git ls-remote origin claude/paket-10-1-dayaniklilik`).
- Canlı: `71c4f20` (değişmedi).

Kod: `apps/api/src/staff/team.service.ts`, `apps/api/src/staff/staff.service.ts`, `packages/core/src/staffing.ts` (gece yarısı düzeltmesi), `apps/api/src/common/quota.ts`, `apps/api/src/common/storage.ts` (yeni), `apps/api/src/common/upload-failure.interceptor.ts` (yeni), `apps/api/src/app.module.ts`, `apps/api/src/setup/golive.controller.ts`, `apps/web/app/(merkez)/sistem-durumu/page.tsx`.
Veritabanı: `apps/api/prisma/migrations/20261231020000_paket_10_1_haklar/` (yeni).
Yayın betikleri: `deploy/scripts/backup.sh`, `deploy/scripts/restore.sh`, `deploy/sql/01-roles.sql`, `deploy/sql/acl-check.sql` (yeni).
Testler: `apps/api/test/paket101-kota-eszamanli.test.ts`, `paket101-depolama.test.ts`, `paket101-izolasyon.test.ts` (yeni), `paket09-kart.test.ts`, `apps/web/e2e/paket10.spec.ts`, `packages/core/test/clock-shift.ts` (yeni), `packages/core/test/paket101-takvim.test.ts` (yeni), `apps/api/test/paket0932.test.ts`, `apps/api/test/paket0933.test.ts`, `packages/core/vitest.config.ts` (yeni), `apps/api/vitest.config.mts`.
Belgeler: `docs/FELAKET-KURTARMA.md`, `docs/GUVENLIK-ACIK-UCLAR.md`, `docs/RPO-RTO-ONERISI.md`, `docs/YEDEK-ANAHTARI-KILAVUZU.md`, `docs/LISANS-MODELI-ANALIZI.md` (yeni), `DEPLOYMENT.md` §9.14, bu rapor, PROGRESS/DECISIONS/HANDOVER.

## 14. Onay bekleyen kararlar

1. Yayın (52→54, hak migration'ı dahil).
2. Kota dolduğunda kritik belgeler için güvenli davranış önerisi (§5).
3. Lisansta merkez kullanıcısı sayacı (`maxCenterUsers`); bugünkü sayaç tüm rolleri sayıyor, 10 merkez kullanıcısı limiti bu yüzden henüz uygulanamaz.
4. RPO planı (saatlik döküm, sonra WAL).
5. Sahip anahtarının ikinci kopyası.

## 15. Yayın onayı sonrası ek kontroller (2026-12-21)

- **Uçtan uca, tek sefer:** 18d2399 üzerinde 160 testin tamamı tek komutla çalıştırıldı: **160/160 geçti** (6,3 dk, masaüstü + mobil).
- **Performans testleri** (`PERF_0933=1`, yerel geliştirme kabı, sentetik veri; gerçek sunucu ölçümü değildir):

| Ölçek | Uç | Medyan ms | En kötü ms | Sorgu | Yanıt KB |
|---|---|---:|---:|---:|---:|
| 10 şube / 70 personel | Merkez şube takibi | 303 | 362 | 304 | 5 |
| 10 şube / 70 personel | Şube ekip merkezi (bir şube) | 46 | 48 | 43 | 13 |
| 30 şube / 300 personel | Merkez şube takibi | 719 | 741 | 884 | 14 |
| 30 şube / 300 personel | Şube ekip merkezi (bir şube) | 38 | 41 | 43 | 20 |
| 100 şube / 1.000 personel | Merkez şube takibi | 2.148 | 2.156 | 2.901 | 47 |
| 100 şube / 1.000 personel | Şube ekip merkezi (bir şube) | 37 | 40 | 43 | 22 |

  Sorgu sayıları Paket 09.33 ölçümüyle aynı (304 / 884 / 2.901). Süreler 09.33 raporundakinin yaklaşık iki katı; aynı ölçüm gece yarısı düzeltmesinden önceki kodla bu kapta da çalıştırıldı ve aynı süreler çıktı (100 şubede 2.099 ms). Fark kodun değil, bu ölçüm makinesinin. Şube ekranı her ölçekte 50 ms altında. 30 şubeyi aşan müşteride merkez şube takibi için toplu sorgu önerisi geçerli.
- **Hak denetimi referansı:** `deploy/sql/acl-expected-52.txt`: 52 migration'lı canlı kurulum benzeri veritabanında `acl-check.sql` çıktısı (81 fark: 80 tabloda fazla hak + henüz olmayan `tenant_plan`). Canlıdaki yayın öncesi çıktı bununla karşılaştırılır; fazladan veya farklı satır açıklanamayan fark sayılır ve yayını durdurur.
