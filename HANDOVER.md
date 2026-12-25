# Devir notu (HANDOVER)

## Güncel canlı durum (25.12.2026)
- Canlı: 87bf1cee7e6619b8a7d70b9fad51d152a3c26001 (dal `claude/zincir-finans-f3-f10-f4-f9`: A7b + Pass v2 + firma resmî bilgileri
  + kasa-şube bağı + faaliyet seçimi), 63 migration, 2026-12-25 23:37 TSİ. Ön kontrol GEÇTİ, yedek finans_finans_prod_20261225T203400Z
  (R2 doğrulandı). Hak denetimi ve veri karşılaştırması geçti. Geri dönüş release.sh 01c3910c2537ba54841b0078304a53e79e74d8df (yalnız kod).
- Önceki:
- Canlı: 01c3910c2537ba54841b0078304a53e79e74d8df (dal `claude/a7b-canli-2`: 8d1b208 + A7b Holy Cup gün cirosu), 61 migration,
  2026-12-25 ~09:50 TSİ. Ön kontrol GEÇTİ, yedeği finans_finans_prod_20261225T064750Z. Dışarıdan: saglik 200, giris 200, yeni uç anahtarsız 401.
  Oturum açılarak ekran denemesi yapılmadı. Anahtar ve eşleme girilmedi, Master gönderimi kapalı. Geri dönüş release.sh 8d1b208eeb3399385d8a759cfd606a9c311845d3 (yalnız kod).
- Önceki: 8d1b208 (F3/F10/F4/F9 + Adisyon Pass), 60 migration; yayın saati bu belgeye işlenmemiş, 25.12'de sunucuda canlı görüldü.
- Önceki:
- Canlı: e3d57d2a2a8f32bf718ffe85ce48008c7b5c6d6f (0c74317 + geri yükleme testi canlıyla migration/tablo/satır karşılaştırır),
  55 migration, 2026-12-22 18:13 TSİ. Yedek finans_finans_prod_20261222T151019Z. Elle restore-test geçti (55/55, 123/123,
  282/282 satır, 9 sn). Geri dönüş release.sh 0c74317. Saatlik yedek ilk 24 saat 26/26 başarılı; 48 saat silmesi 23.12'de bakılacak.
- Önceki:
- Canlı: 0c74317a1b22b669de07fa2e72b3b2d17be288c4 (44250b1 + oturum düşünce giriş ekranına dönüş), 55 migration,
  2026-12-22 00:02 TSİ. Yedek finans_finans_prod_20261221T205806Z (R2 doğrulandı). Geri dönüş release.sh 44250b1 (yalnız kod).
- 21.12 gece ayarları: OCR_ENABLED=on (okuma yöntemi "Sunucuda oku"), NOTIFY_TRANSPORT=live, SMTP bildirim@dijitai.tr
  (dijitai.tr:465), dışarı gönderim açık, VAPID üretildi. finans@dijitai.tr, Plesk'te info@dijitai.tr takma adı.
- Önceki:
- Canlı: 44250b1c591866ff9055bf71abe61dc724eb2238 (dal `claude/parola-sayaci`: Paket 10.2 + kalıcı parola sayacı + kritik
  izinleri yalnız merkez yöneticisi verir), 55 migration, 2026-12-21 17:44 TSİ. Ön kontrol 20261221T144001Z, yedek
  finans_finans_prod_20261221T144002Z (R2 doğrulandı). Saatlik yedek açık. Geri dönüş release.sh 9b1d961 (yalnız kod).
- Canlıda şube personeli hesabı 0; branch_cash 0, branch_manager 0, approve 1 hesap.
- Pilot plan: docs/pilot/PILOT-KURULUM-LISTESI.md ve docs/pilot/PILOT-ASAMALARI.md. Paket 11 kullanıcının kapsam talimatını bekler.

## Paket 10.2 (21.12.2026, YAYINDA 16:51 TSİ, 9b1d961)
- Dal `claude/paket-10-2-lisans-yedekleme` (3770696 üstüne). Kapsam: kritik belge kotası, ayrı lisans sayaçları, saatlik yedek, hız sınırı incelemesi, anahtar kılavuzu. Kendiliğinden yayın yok, Paket 11 yok.

## Paket 10.1 — YAYINDA (37706969618ed4e726b9cbb88782eb808ef6ee30, 2026-12-21 14:14 TSİ, 54 migration; Paket 10 dahil)
- Önceki canlı 71c4f20. Geri dönüş `release.sh 71c4f20fba170becfe1a5ebccb0915b3028da45b` (yalnız kod). Yedekler öncesi T110806Z (DATA_ONLY prova geçti), sonrası T111504Z (KEEP_OWNERSHIP prova + hak denetimi GEÇTİ). Sunucu günlüğü /root/yayin-3770696.log.
- Uygulama adresleri: hesaplar `/hesaplar`, lisans `/api/kurulum/lisans`, vardiya Personel altında.
- Dal `claude/paket-10-1-dayaniklilik` (760f971 üstüne). Atomik kota, dosya alanı ölçümü ve kartı, içerik bazlı izolasyon taraması (6.471 istek), 19 açık uç matrisi, yedek hakları düzeltmesi (`backup.sh`, `restore.sh DATA_ONLY=1`, `acl-check.sql`), gece yarısını geçen vardiya düzeltmesi, RPO/RTO önerisi, sahip anahtarı kılavuzu, lisans analizi. +1 migration `20261231020000_paket_10_1_haklar` (canlı 52→54). Rapor `docs/PAKET-10.1-TESLIM-RAPORU.md`.
- Yayın öncesi canlıda salt okunur `deploy/sql/acl-check.sql` çalıştırılmalı. Bugünkü canlı yedeklerden kurtarma yalnız `DATA_ONLY=1` ile.
- Onay bekleyen: yayın, kota dolunca kritik belge kuralı, merkez kullanıcısı sayacı, RPO planı, sahip anahtarı ikinci kopyası.

## Paket 10 (19.12.2026, yayında değil)
- Dal `claude/paket-10-kurulum-dayaniklilik` (71c4f20 üstüne). Uç taraması, lisans/kota (varsayılan sınırsız), restore.sh KEEP_OWNERSHIP, felaket kurtarma kılavuzu. +1 migration (52→53). Rapor `docs/paket-10/PAKET-10-TESLIM-RAPORU.md`.

## Yayın hazırlığı 09.24–09.33 (18.12.2026)
- Dal `claude/yayin-hazirligi-09-24-09-33` (09.33 üstüne). Yayında değil. Yayın sırası, prova sonuçları, pilot açılış listesi ve bekleyen kararlar: `docs/yayin-09.24-09.33/YAYIN-HAZIRLIGI.md`.
- Paket 10 kapsamı hâlâ tanımsız; kullanıcıya seçenek kartı soruldu.
- YAYINDA 2026-12-18 23:37 TSİ: 71c4f20fba170becfe1a5ebccb0915b3028da45b (önceki 41a8b65), 52 migration. Yedekler finans_finans_prod_20261218T203403Z (ön kontrol) ve T203652Z (yayın), ikisi R2'de doğrulandı. Ön kontrol ve karşılaştırma geçti; şube özellik anahtarları kapalı (branch_setting boş), canlıda BRANCH_STAFF hesabı yok, NFC_SIMULATOR tanımsız, OCR off. Geri dönüş `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0` (yalnız kod; şema ekleyici).

## Paket 09.33 — personel operasyonlarının tamamlanması (dal `claude/paket-09-33-personel-operasyon`, 415083b üstüne) — YAYIN YOK
- Kapsam: gerçek mola (`work_break`, mesai kaydına bağlı, telefon imzası, açık molada mesai bitirme onayı, mola düzeltme talebi); personel izin merkezi `/sube/izin` (6 tür, saatlik, belge, geri çekme, İnceleniyor); izin–vardiya çakışmasında açık seçim (`resolve: REPLACE_SHIFTS`); vardiya grubu elle seçimi ve değiş tokuş; yayımlı haftada tekil değişiklik bildirimi; personel detayı 4 bölüm; ekip merkezi yeni sıra + dokunulabilir sayaçlar; uyarı seviyeleri Kritik/Dikkat/Bilgilendirme; merkez şube takibinde karşılaştırma. Kod: `apps/api/src/mobile/mobile.service.ts`, `apps/api/src/staff/team.*`, `packages/core/src/breaks.ts`, `apps/web/app/sube/{izin/page.tsx,team-center.tsx,mobile.tsx}`.
- +1 ekleyici migration `20261230010000_paket_0933` (bu dal yayınlanırsa canlı 48→52). Rapor `docs/paket-09.33/PAKET-09.33-TESLIM-RAPORU.md`; ekranlar `/mnt/project-files/paket-09.33/ekranlar/`.
- Performans: `PERF_0933=1 pnpm exec vitest run test/perf-0933.test.ts`. Merkez şube takibi şube başına ~29 sorgu (100 şubede ~0,7–1,3 sn); 30+ şubede toplu sorgu önerilir.
- Kalan: gerçek kullanıcı/telefon testi; mola için konum kontrolü yok (bilinçli); eşzamanlı mola sınırı şube ayarında girilmeli.

## Paket 09.32 — şube yöneticisi ve ekip yönetim merkezi (dal `claude/paket-09-32-ekip`, 4b4cc03 üstüne) — YAYIN YOK
- Kapsam: şube ana ekranında **Ekip merkezi** (planlanan/gerçekleşen sayaçlar, dikkat edilmesi gerekenler, sorumluluk dağılımı, bekleyenler, hızlı işlemler); vardiya grupları (bugün/yarın/hafta/tarih); departman kataloğu ve departman bazlı ihtiyaç; günlük/kalıcı sorumluluk; izin talebi (yönetici açar, merkez karar verir; onay vardiyaya işlenir); eksik personel bildirimi; akıllı uyarılar (sabit anahtar + günlük "Gördüm"); merkez Kim Nerede üstünde **Şube takip** + ayrıntı penceresi + izin/eksik personel kuyrukları. Kod: `apps/api/src/staff/team.*`, `packages/core/src/team-center.ts`, `apps/web/app/sube/team-center.tsx`, `apps/web/app/(merkez)/personel/kim-nerede/branch-board.tsx`.
- +1 ekleyici migration `20261229010000_paket_0932` (canlı 48→51 bu dal yayınlanırsa). Rapor `docs/paket-09.32/TESLIM-RAPORU.md`.
- Kalan: gerçek mola kaydı yok (molada = plana göre); personelin kendi izin talebi ekranı yok (uç `/benim/izin` hazır); şablon grubu elle seçme ekranı yok; gerçek kullanıcı testi yok.

## Paket 09.30 revizyon (aynı dal `claude/ara-09-24-09-29`) — YAYIN YOK (ayrı yazılı onay gerekir)
- Kapsam: personel paneli sadeleştirme ve ayrı **kasa izni** (`branch_cash`); personelde geçiş anahtarı/biyometri kaldırıldı (sunucu `STAFF_NO_PASSKEY`); ekran açılışında tek konum kontrolü, sınamadan sonra taze ölçüm; çift mesai veritabanı kuralı `wr_open_guard`; Dijitai Pass NFC kart türü (DN-), işletme logosu/renkleri/önizleme; NFC altyapısı (yalnız simülasyon, `NFC_SIMULATOR` üretimde kapalı); sevkiyat no + imzalı teslimat QR'ı, şube terminali `/sube/terminal` (kart + PIN), telefonla teslim (imzalı), teslim seçenekleri ve geçmiş; Holy Cup Master sözleşmesi, sayım/fire bağlantıları, NFC mimarisi. Rapor: `docs/paket-09.30/TESLIM-RAPORU.md`.
- +1 ekleyici migration `20261228010000_paket_0930` (canlı 48→50 bu dal yayınlanırsa). Mevcut şube personeline kasa izni verilir; yeni personelde varsayılan kapalı.
- Kalan: Kutsal Holding logosu, NTAG 424 DNA doğrulayıcısı ve gerçek okuyucu, doğrulama deposunun çok süreçli yapıya taşınması, HCM geri bildirim yöntemi, gerçek kullanıcı/cihaz testi.

## Ara paket 09.24–09.29 (dal `claude/ara-09-24-09-29`, 255ce85 üstüne) — YAYIN YOK (ayrı yazılı onay gerekir)
- Kapsam: mobil personel paneli ve kayıtlı telefon, konum kontrollü mesai (ham koordinat saklanmaz), Dijitai Pass kart envanteri ve devri, sorumluluk şablonları ve zimmet ad listesi, günlük görevler, beklenen teslimat ile mal kabulü bağlantısı. Rapor: `docs/ara-09-24-09-29/TESLIM-RAPORU.md`.
- +1 ekleyici migration `20261227010000_ara_0924_0929` (canlı 48→49). Şube ayarları `staffMobileEnabled`, `geoClockEnabled`, `tasksEnabled` varsayılan KAPALI. Yeni ortam değişkeni ve bağımlılık yok.
- Testler: core 226, API 264 (61 dosya), e2e 150/150; eski kod (41a8b65) yeni şemada 249/249; dolu eski şemada migration provası geçti.
- Gerçek cihaz/PWA, iç mekân GPS, gerçek kart baskısı ve kamera, gerçek kullanıcı testi YAPILMADI.
- Bekleyen kararlar: pilot şube ve koordinatı; mobil panel açık şubede 09.23 geçiş anahtarı kutusunun gizlenmesi; sayım/fire modülü (Paket 10'a bağlı).
- Geri dönüş (yayından sonra): `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0`; mobil kaynaklı açık mesai varsa önce kapatılmalı.

## A7b Holy Cup Master gün cirosu (dal `claude/a7b-canli-2`, canlı 8d1b208 üstüne) — YAYINDA (01c3910, 2026-12-25)
- Kullanıcı kararı (2026-12-25): önce yalnız yerel; aynı gün A7b yayını istendi. Canlı anahtar, eşleme ve Master gönderimi ayrı onay.
- Yeni migration `20261231100000_external_day_revenue` (ekleyici, 4 tablo, RLS, `external_key_lookup`). Uç ve işleyiş: `docs/HOLY_CUP_MASTER_GUN_CIROSU_SOZLESME.md`.
- Ekran: Şube operasyonu › Holy Cup gün cirosu (`/holy-cup-master`).
- Testler (8d1b208 tabanında, 25.12): API 356 geçti, 5 geçmedi, 3 atlandı (80 dosya); geçmeyen 5 testin hepsi bu bilgisayardaki OCR ortamına bağlı (ocr-runner 3, ocr-bench 1, ocr-test-merkezi 1). API ve web tsc, eslint temiz.
- Yerel uçtan uca: Master gönderici → yerel Finans 4 kayıt (bir revizyon güncellemesi), ekrandan şube ve ödeme eşlemesi, karşılaştır kararı (sentetik veride aynı güne satış vardı → inceleme).

## Paket 09.23 — YAYINDA (41a8b65, 2026-12-18 ~09:39 TSİ; kullanıcı yazılı isteği 08:59)
- Önceki canlı ffba06f. Ön kontrol GEÇTİ: yedek finans_finans_prod_20261218T063306Z.dump.age (R2 kopyası doğrulandı), geçici veritabanına geri yükleme birebir aynı, yeni migration geçici kopyada uygulandı, bakiye/karma 6 satır aynı. Kayıtlar: /root/dijitai-finans-preflight/20261218T063305Z/.
- Migration 48/48, hatalı 0, son 20261226010000_quick_login. Yayın sonrası snapshot karşılaştırması GEÇTİ (bakiye/karma aynı, ana tablolarda sayı aynı, dengesiz 0; yalnız 6 yeni tablo eklendi, hepsi boş).
- Hızlı giriş açık şube 0 (varsayılan kapalı). app_user önce/sonra aynı. API günlüğünde 15 dk içinde hata 0, 401 0. OCR_ENABLED=off, ocr servisi yok. Holy Cup servisleri ve diğer PostgreSQL kümeleri active, dokunulmadı.
- Geri dönüş: `sudo /opt/dijitai-finans/current/deploy/scripts/release.sh ffba06fdf6d4d4b84f225f40bf1441690642a967` (şema ekleyici, veritabanına dokunulmaz).
- Gerçek kart baskısı, fiziksel kamera, gerçek telefon/WebAuthn ve gerçek personel denemesi yapılmadı; mevcut hesapla canlı oturum açma denemesi de yapılmadı (canlıya kayıt yazılmadı).

## Paket 07 (dal `claude/paket-07-planlama`, 5fbb530 üstüne) — YAYIN YOK (ayrı onay gerekir)
- Kapsam ve kararlar: PROGRESS.md, DECISIONS.md "Paket 07", FINANCIAL_RULES §4z. Yayın bekleyen 2 ekleyici migration (DEPLOYMENT §9.7).
- Yeni izin `partners` (yalnız merkez yöneticisi varsayılan). Patron yalnız `/api/ozet/plan` toplamlarını görür.
- Harici AI hâlâ kapalı; Anthropic bağdaştırıcısı `AI_PROVIDER_CLIENTS=on` olmadan kayıtlı değil.

## Paket 06 — YAYINDA (5fbb530, 2026-12-16 ~23:05 TSİ)
- Yedekler finans_finans_prod_20261216T195542Z (ön kontrol), T200334Z (yayın sonrası, tek denemede doğrulandı). İzleme kurulu. Geri dönüş `release.sh 766a816c2cff9c08705572f008bb48e3fde4ab44`.
- Yedek artık resmî rclone v1.76.1 ile (DEPLOYMENT §9.6.1); 501 çözüldü.

## Paket 06 (dal `claude/paket-06-ai`, 766a816 üstüne) — YAYIN YOK
- Canlı 766a816 korunur. Kod: A yedek güvencesi/izleme/kabul testi/OCR ölçümü, B–J Dijitai AI (ayrıntı PROGRESS.md ve DECISIONS.md).
- Yayın bekleyen migration'lar (ekleyici): 20261220010000_ops_uat, 20261220030000_dijitai_ai. Yayında `install-app.sh izleme` adımı ayrıca çalıştırılmalı (DEPLOYMENT §9.5).
- Harici AI çağrısı kapalı; gerçek sağlayıcı istemcisi yok. Gerçek anahtarla bağlantı ayrı sürüm ve kullanıcı onayı ister.
- Yedek 501 için öneriler kullanıcı onayı bekliyor: test önekinde `-vv --dump headers` tanısı ve resmî rclone paketine yükseltme (docs/YEDEKLEME-INCELEME.md).

## Paket 05 yayın öncesi kontroller (2026-12-16 20:27 TSİ isteği)
- Fiziksel sayım değiştirilemez; kasa sayım farkı yetkili onayına kadar deftere yazılmaz (Kontrol ve mutabakat › Son kasa sayımları); kendiliğinden masraf onayı ana ayarı varsayılan kapalı (Ayarlar › Şube ayarları). Ayrıntı FINANCIAL_RULES §4x.
- Beşinci migration 20261219090000_cash_count_control. Canlıda hatalı kasa farkı kaydı yoktu (finansal tablolar boş).

## Paket 05 (dal `claude/paket-05-hazirlik`, e29c92a üstüne) — YAYIN YOK
- İstek 2026-12-16 18:08 TSİ. Canlı 6fc1bc2 korunur; canlı veritabanına kayıt yok; SECRETS_KEY ve yedek sistemi değişmedi; OCR canlıda kapalı.
- Commitler: 1+7 denetim ve geri dönüş, b11eb54 (2+3 OCR alanları, taslak, kontrollü kuyruk, bellek analizi), 289c762 (4 entegrasyon merkezi), 1b54b06 (5 veri sağlığı), 323ae19 (6 gün sonu satışı + merkeze nakit + senaryo), 8 bildirim merkezi, 9 PWA/rol düzeltmeleri.
- Yayın bekleyen migration'lar (hepsi ekleyici): 20261219010000_expense_draft (doc_one_target gevşetildi), 20261219030000_integration_connection, 20261219050000_branch_sales_remittance (shift satış kolonları + cash_remittance), 20261219070000_notification_preference.
- **Önemli bulgu (Paket 04 canlıda):** şube gün sonunda kasa sayımı satışlar deftere yazılmadan kaydediliyor; günün nakit satışı sahte "kasa sayım farkı" kaydı oluyordu. Canlıda henüz şube kullanımı yok (journal 0). Paket 05'te düzeltildi: Z raporu girilen gün sonunda satış merkez onayına gider, sayım satış kararı ve o güne ait nakit teslimi tamamlanınca kaydedilir. Pilot şube Paket 05 yayınlanmadan gün sonu yapmamalı veya gün sonundan önce merkez satışları girmeli.
- Yeni ekranlar: Kontrol › Şube operasyonu › Gün sonu ve nakit (/sube-gun-sonlari); Ayarlar › Kontrol ve bildirim ayarları › Bildirim merkezi (/bildirimler); Ayarlar › Entegrasyonlar (/entegrasyonlar); Panel › Veri tamlığı ve güvenilirlik; şube panelinde Fişle masraf gir, Merkeze nakit gönder, ana ekrana ekleme önerisi.
- Sunucu: kullanılabilir RAM ~2,4 GB; ~6,3 GB VMware balonu KANITLI (docs/SUNUCU-BELLEK-ANALIZI.md). Sağlayıcıdan bellek rezervasyonu istenmeli. Sunucuda holycup-master-web/worker ve postgresql@16-master da çalışıyor (dokunulmadı; kullanıcı kararı).
- Testler (2026-12-16): core 117/117, API 129/129 (41 dosya), e2e 115 geçti + 1 atlandı (masaüstü + mobil), lint/tsc temiz. Gerçek kullanıcı ve gerçek fiş testi yapılmadı.

Son güncelleme: 2026-12-16 — Paket 04 YAYINDA (6fc1bc2, ~15:46 TSİ, kontrollü pilot; kullanıcı yazılı onayı 15:28). OCR_ENABLED=off.

## Canlı durum (6fc1bc2)
- Önceki 2bd07df. Ön kontrol yedeği finans_finans_prod_20261216T124328Z.dump.age; release yedeği finans_finans_prod_20261216T124524Z.dump.age. 30 migration, hatalı 0. Veri özeti önce/sonra aynı (journal 0, app_user 1, document 0).
- SECRETS_KEY sunucuda üretildi (değer hiçbir yere yazılmadı); kurtarma kopyası R2 dijitai-finans-yedek/anahtar/anahtar-secrets_key-20261216T124241Z.age (age, yedek alıcıları; test anahtarıyla doğrulandı). api.env yedeği api.env.bak-20261216T124241Z. YENİDEN ÜRETİLMEZ.
- Kaynak: 5 vCPU (yük 0,16), kullanılabilir RAM ~2,5 GB (VM'de görünen 9,9 GB'ın ~6 GB'ı balon sürücüsüyle alınmış), swap 1,9 GB (neredeyse boş), disk %10. API 199 MB (sınır 768), web 43 MB (sınır 512), PG 11 MB, 6/100 bağlantı.
- Oturumlu canlı kontrol (giriş, şube paneli, kasa, masraf, onay) yapılmadı: canlıda kayıt oluşturulmadı. Kullanıcı pilot şubeyle denemeli.
- OCR açılmadan önce: sağlayıcıyla bellek (balon) netleştirilmeli, sunucuda okuma sırasında bellek ölçülmeli, gerçek belge doğruluk testi.

## Paket 04 (dal `claude/paket-04-sube-ocr-onay`, f8a9898 üstüne) — onaysız yayın YOK
- Kullanıcı isteği (13:51 TSİ): Şube Paneli, OCR ve Merkez Onay Sistemi + 10 ek madde, SMTP/VAPID yönetim ekranı. "Paket 04'ü ayrıca onay almadan yayınlama."
- Yayın bekleyen migration'lar: 20261218010000_integration_setting, 20261218030000_branch_staff_role (enum değeri; tek başına işlemde), 20261218050000_branch_ops. Hepsi ekleyici; `document.doc_one_target` kısıtı gevşetildi (yeni hedefler: şube masrafı, vardiya).
- Yayında üretim `api.env`'e `SECRETS_KEY` (openssl rand -base64 32) eklenmeli; yoksa JWT_SECRET'tan türetilir (sonra eklenirse ekrandaki SMTP parolası/VAPID yeniden girilir).
- Belge okuma (tesseract.js, yerel) varsayılan kapalı. Açılmadan önce sunucuda bellek ölçülmeli (işçi ~150–250 MB); zamanlayıcı `NOTIFY_SCHEDULER=on` iken 20 sn'de bir kuyruğa bakar.

| Madde | Durum |
|---|---|
| Şube paneli `/sube` + QR giriş `/sube/giris?b=` | Tamam |
| 1 Vardiya açılış ve kasa devri | Tamam (kör sayım; fark incelemeye) |
| 2 Personeller arası kasa teslim doğrulaması | Tamam (iki taraflı sayım, kabul/farklı, geri alma) |
| 3 Ayarlanabilir şube masraf onay limitleri | Tamam (tek, günlük, belge sınırı; merkez onayı) |
| 4 Otomatik belge sınıflandırma | Tamam (fiş, fatura, irsaliye, Z, POS slipi, dekont; anahtar kelime + okunan metin) |
| 5 Şube operasyon performans ekranı | Tamam |
| 6 Şubeye özel güvenli QR giriş | Tamam (özet saklanır, süreli, iptal, QR zorunlu seçeneği) |
| 7 OCR maliyet ve kullanım takibi | Tamam (aylık sınır, sayfa başı iç maliyet, Şube belgeleri ekranı) |
| 8 Şube bazlı çalışma/kapanış saatleri | Tamam (gece yarısını geçen kapanış, geç açılış/gün sonu) |
| 9 Personel cebinden masraf geri ödemesi | Tamam (gider + borç; geri ödeme borç ödemesi, kısmi) |
| 10 Eksik ve mükerrer belge tespiti | Tamam (aynı dosya reddi, benzer belge incelemesi, eksik listesi) |
| SMTP/VAPID yönetim ekranı | Tamam (şifreli sır, deneme e-postası yalnız yöneticiye, VAPID üret) |

Ekranlar: Kontrol › Şube operasyonu (Masraf onayları, Şube belgeleri, Şube performansı); Ayarlar › İşletme ve şubeler › Şube ayarları ve QR giriş; Ayarlar › Kontrol ve bildirim ayarları › Bağlantılar; Kullanıcılar'da "Şube personeli" rolü.

## Paket 03 yayın notları (tarihçe)
- Canlı: 0e8750f (2026-12-16 09:01 TSİ). Yayın adayı f843ff5 korunuyor; Paket 03 commit'leri üstünde, aynı dalda: `claude/project-thread-ju701c` (son 8ce55e2 ve belge commit'i).
- Canlıya yayın kullanıcının yazılı onayı ("yeni sürümü yayınla") olmadan yapılmaz. Paket 03 isteği yayın yapılmamasını açıkça söylüyor.
- Yayında olmayan migration'lar (sırayla): 20261217010000_headings_payroll_waybill, 20261217030000_journal_document_no, 20261217050000_journal_party_document, 20261217070000_expense_card_details, 20261217090000_control_setting, 20261217110000_notifications, 20261217130000_payroll_detail, 20261217150000_journal_line_journal_idx, 20261217170000_pos_matching, 20261217190000_goods_receipt, 20261217210000_go_live.
- Yayın öncesi: `deploy/scripts/preflight.sh 2bd07df` (yedek, geri yükleme, migration provası, bakiye karşılaştırması; DEPLOYMENT.md §9.1). Geri dönüş planı DEPLOYMENT.md §9.2: kod 0e8750f'ye döner, şema ekleyici olduğu için veritabanına dokunulmaz.
- Üretim `api.env`: `NOTIFY_SCHEDULER=on`, `NOTIFY_TRANSPORT=capture` (dışarı gönderim yok; SMTP/VAPID Paket 04'te yönetim ekranından tanımlanacak).
- `journal_document_uq` (050000) çakışma riski yok: `documentNo` sütunu 030000 ile yeni ekleniyor, canlıda tüm değerler boş.
- Yerel prova sonucu: 0e8750f verisine (14 755 yevmiye) 11 migration 1,5 sn; tutar/karma satırları birebir aynı; yalnız `expense_category` 36→42 ve yeni `employee_pay_history` doldurması.

## Paket 03 ilerleme
| Madde | Durum |
|---|---|
| 1 Finansal doğruluk | Tamam (5f7da24) |
| 2 Cari hesaplar | Tamam (1d2ba0a) |
| 3 Masraf kartları | Tamam (fe4f5dc) |
| 4 Akıllı fatura analizi | Tamam (9812434) |
| 5 Bildirim merkezi | Tamam (98b882f); SMTP/VAPID bekliyor |
| 6 Personel ve SGK | Tamam (d39ad43) |
| 7 Kasa defteri ve hızlı işlem | Tamam (7a386db) |
| 8 Banka ve POS | Tamam (32ae9fd); gerçek ekstre örneği bekliyor |
| 9 İrsaliye ve mal kabulü | Tamam (028e099, f5e19d0); Depo Operasyon yalnız sözleşme |
| 10 Tasarım kontrolleri | 360/390/768/1440 taşma yok; PWA önbelleksiz |
| 11 Gerçek kullanıma hazırlık | Tamam (8ce55e2) |

## Kullanıcıya bırakılan kararlar / bilinen sınırlar
- Başlangıç tarihi henüz kaydedilmedi (öneri 2027-01-01); merkez yöneticisi Kurulum ekranından kaydeder.
- Aralık 2026'da gerçek giriş yapılan hesaplarda açılış başlangıç tarihinden önce olabilir; kontrol listesi bunu "kontrol edin" olarak gösterir, engel değildir.
- Stok yalnız mal kabulü ve iadeden; satış/tüketim düşümü Depo Operasyon veya reçete ile (ileride).

## Yerel çalışma
- PG: `sudo pg_ctlcluster 16 main start`. API ortamı: `cd apps/api && set -a && . ./.env && set +a`.
- Migration'lar elle yazılır; `prisma migrate dev` kullanılmaz (bileşik FK'leri siler). Uygulama: `pnpm exec prisma migrate deploy && pnpm exec prisma generate`.
- Testler: `pnpm --filter @dijitai-finans/core test`, `cd apps/api && pnpm test`, e2e `CHROME_PATH=/opt/pw-browsers/chromium pnpm exec playwright test --trace off` (web derlenip 3000'de çalışırken).
- Web derlemesinde `NODE_ENV` ortamdan gelmemeli (`env -u NODE_ENV pnpm build`).

## Bekleyen dış bağımlılıklar
- E-posta (SMTP) ve telefon bildirimi (VAPID anahtarı) sunucu ayarı; tanımlanana kadar bildirim yalnız uygulama içi.
- Depo Operasyon entegrasyonu: yalnız sözleşme; doğrudan veritabanı bağlantısı yok.
- Gerçek banka/POS ekstresi örnekleri, Luca/Genresman örnekleri.

## Paket 08 (dal `claude/paket-08-sube-pos-ocr`, 9f01fe6 üstüne) — YAYIN YOK (ayrı onay gerekir)
- Kapsam: PROGRESS.md "Paket 08", kararlar DECISIONS.md "Paket 08", kurallar FINANCIAL_RULES §4aa, OCR durumu docs/SUBE-OCR-DURUM.md, kabul senaryosu docs/PAKET-08-KABUL-SENARYOSU.md.
- Yayın bekleyen 2 ekleyici migration (DEPLOYMENT §9.8). Canlıda OCR kapalı kalır; otomatik masraf onayı kapalı kalır.
- Yayından önce: merkez yöneticisi her şubenin POS cihazlarını tanımlamalı (tanım yoksa sihirbaz yalnız nakit ve "diğer tahsilatlar" ister). Pilotta önce bir şube.
- Açık: gerçek Z/POS/fiş görüntüleriyle doğruluk ölçümü (en az 20 belge), 3–5 kişiyle gerçek kullanıcı testi, sunucuda OCR açmadan önce bellek (VMware balonu) netleşmeli.

## Paket 09 (dal `claude/paket-09-sube-personel`, 5f3fbf4 + denetim raporu üstüne) — YAYIN YOK (ayrı onay gerekir)
- Kapsam: PROGRESS.md "Paket 09", kararlar DECISIONS.md "Paket 09", kurallar FINANCIAL_RULES §4ab, OCR `docs/paket-09/OCR-OLCUM.md` ve `OCR-KAYNAK.md`, UX `docs/paket-09/09.1-UX-ONCE-SONRA.md`.
- Yayın bekleyen 5 ekleyici migration ve yeni yerel bağımlılıklar: DEPLOYMENT §9.9. Canlıda OCR kapalı, `OCR_LAB_ENABLED` kapalı, otomatik masraf onayı kapalı kalır.
- Yayından sonra yapılacaklar: şube yöneticisi hesaplarına "Şube yöneticisi" işareti (Kullanıcılar), personel kartlarına görev ve hesap bağlantısı (Personel › Görev ve vardiya kartı), bir pilot şubede bir haftalık vardiya.
- Son tamamlamalar 09.16–09.21 (PROGRESS "Paket 09 son tamamlamalar"): +1 ekleyici migration `20261225010000_paket09_son` (Paket 09 toplam 6; canlı 41 → 47). Teslim raporu `/mnt/project-files/paket-09/TESLIM-RAPORU.md` (son bölüm).
- Yayından sonra ek: şubelerin görev × saat personel ihtiyacı (şube yöneticisi, Haftalık vardiya › Personel ihtiyacı), mevcut carilere Kurum türü (kamu, banka, diğer), OCR Test Merkezi için `docs/paket-09/OCR-TEST-MERKEZI-CANLI-KONTROL.md`.
- Açık: gerçek belgeyle OCR doğruluğu (Test Merkezi açıldıktan sonra en az 20 "Gerçek" belge), şube yöneticisi + personel + merkez ile gerçek kullanıcı testi, pilot şubelerin personel ihtiyacı tanımı, yasal fazla mesai kuralları (doğrulanmadı, hesaplanmıyor), davet bağlantısı e-postayla gönderilmez (yönetici iletir).
- 09.23 kişisel QR kart ve hızlı giriş (PROGRESS "Paket 09.23" ve 2026-12-18 düzenlemesi; kullanıcı dosyası docs/paket-09/09.23-QR-GIRIS-ISTEK.md): +1 ekleyici migration `20261226010000_quick_login` (Paket 09 toplam 7; canlı 47 → 48). YAYINDA DEĞİL. Hızlı giriş her şubede varsayılan kapalı. Yayından sonra pilot: Personel › Hızlı giriş › Şube ayarları'ndan bir şubeyi aç, Yetkili cihazlar'dan bir tableti eşleştir (https gerekir; cihaz kendi anahtarını üretir), 2 personel + 1 yöneticiye kart bas. Bellekteki hız sınırı ve sınamalar tek API süreci varsayar.

## Canlı kayıt — Paket 10.2 (21.12.2026)

- 16:51 TSİ yayında: 9b1d9614a4f6c6655f0d4d76d6a2538df2d1aaa6 (önceki 3770696), 55 migration. Ön kontrol
  /root/dijitai-finans-preflight/20261221T131742Z GEÇTİ; yedek finans_finans_prod_20261221T131743Z, R2 doğrulandı.
  Hak denetimi önce/sonra GEÇTİ, compare-snapshot GEÇTİ, tenant_plan 0, OCR off, branch_setting 0, document_gap 0.
- Saatlik yedek açık (16:52, ilk elle çalışma 4 sn, R2 saatlik/ doğrulandı); zamanlayıcı her saat :15, günlük 03:30 sürüyor.
  Kapatma: `systemctl disable --now dijitai-finans-backup-hourly.timer` (DEPLOYMENT.md §7.1).
- Geri dönüş: release.sh 37706969618ed4e726b9cbb88782eb808ef6ee30 (yalnız kod).
- Ayrı dal claude/parola-sayaci (236f54b): kalıcı parola sayacı, YAYINDA DEĞİL; rapor docs/guvenlik/PAROLA-SAYACI-TEST-RAPORU.md.
- Pilot kurulum listesi docs/pilot/PILOT-KURULUM-LISTESI.md; pilot şube kullanıcı kararı. Paket 11 için kullanıcının planı beklenir.
