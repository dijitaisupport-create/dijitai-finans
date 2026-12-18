# Paket 09.33 — Personel Operasyonlarının Tamamlanması · Teslim raporu

- Tarih: 18.12.2026 (Europe/Istanbul)
- Dal: `claude/paket-09-33-personel-operasyon` (09.32 = `415083b` üstüne)
- Yayın durumu: **YAYINLANMADI.** Canlı sunucuya ve canlı veritabanına bağlanılmadı. Paket 10'a başlanmadı.
- Gerçek kullanıcı testi: **YAPILMADI.** Gerçek telefon, gerçek GPS ve gerçek NFC/QR okutma da denenmedi. Bu rapordaki tüm sonuçlar sentetik veriyle alınan otomatik test sonuçlarıdır.

## 1. Yapılan geliştirmeler

Yeni bir modül kurulmadı. Mevcut mesai kaydı, vardiya, izin talebi, uyarı ve ekip merkezi genişletildi.

### 1.1 Gerçek mola (istek §2)

- Yeni tablo `work_break` mesai kaydına (`work_record`) bağlıdır. Mola yalnız açık mesai varken başlar (`NO_OPEN_RECORD`).
- Aynı kişide aynı anda tek açık mola olabilir. Bu kural veritabanında `wb_one_open` ve çakışma engeli `wb_no_overlap` ile korunur. Kişi başına kilit ve tekrar anahtarı (`startKey`/`endKey`) da kullanılır.
- Bir vardiyada birden çok mola kullanılabilir. Gece yarısını geçen mola desteklenir; en uzun mola 12 saattir.
- Personel ekranında şunlar gösterilir: "Molaya çık" / "Molayı bitir", geçen dakika, bugünkü toplam mola, planlanan mola ve kalan hak. Moladayken ana eylem "Molayı bitir" olur ve durum rozeti "Molada" gösterir.
- Mola kayıtlı telefon imzası ister. Konum istenmez.
- Mola açıkken "Mesaiyi bitir"e basılırsa "Açık molanız var" onayı çıkar. Onaylanırsa mola mesai bitiş anında kapanır (`SHIFT_END`).
- Unutulan mola için Mesai kayıtlarım › Yardım iste › **Mola** düzeltme talebi açılır. Talep mevcut `work_correction` onay akışını kullanır; kişi kendi talebine karar veremez. Önceki ve sonraki saatler denetim kaydına yazılır.
- Planlanan mola (vardiyadaki `breakMinutes`) ile gerçekleşen mola (`work_break` toplamı) ayrı tutulur. Planlanan mola hiçbir yerde gerçekleşmiş sayılmaz. `work_record.breakMinutes` artık yalnız kapanmış gerçek molaların toplamıdır.
- Planı aşmak yalnız operasyonel uyarı üretir. Maaş kesintisi, bordro veya disiplin kaydı oluşmaz.
- Ekip merkezinde şunlar görünür: kim molada, ne zaman çıktı, kaç dakikadır molada, bugünkü toplam / plan, planı aşanlar ve mola nedeniyle eksik kalan departman. Şube ayarına "aynı anda en çok molada" sınırı (1–50) eklendi.

### 1.2 Personel mobil izin merkezi (istek §3)

- Sayfa `/sube/izin` ("İzinlerim"); uçları `/benim/izin` altındadır.
- İzin türleri: Yıllık, Haftalık, Mazeret, Ücretsiz, Sağlık raporu, Diğer. Saatlik izin yalnız Mazeret, Ücretsiz ve Diğer türlerinde ve tek gün için alınabilir.
- Talep durumları: Bekliyor, İnceleniyor, Onaylandı, Reddedildi, Geri çekildi. Personel, karar verilmemiş talebini geri çekebilir.
- Belge: talep başına bir PDF, JPEG veya PNG, en çok 2 MB. Dosya türü içerik baytlarından doğrulanır. Belge ayrı tabloda tutulur; denetim kaydına yalnız boyut ve tür yazılır.
- Sağlık raporu açıklaması ve belgesi şube yöneticisine gösterilmez. Bunları yalnız merkez yöneticisi, bordro izni olan kullanıcı ve talebin sahibi görür. Bu kural API'de uygulanır; finans çalışanının belge isteği 403 döner.
- Mevcut onay kuralı korundu:
  - Kişi kendi talebine karar veremez.
  - Şube yöneticisinin açtığı talebe ve şube yöneticisinin kendi iznine merkez karar verir (`CENTER_DECIDES`).
- Vardiya çakışması:
  - Onaylanacak izin günlerinde çalışma vardiyası varsa onay `LEAVE_SHIFT_CONFLICT` ile durur ve çakışan vardiyalar listelenir.
  - Yönetici "Vardiyaları izne çevir ve onayla" seçeneğini açıkça seçer (`resolve: REPLACE_SHIFTS`). Vardiya sessizce silinmez.
  - O güne mesai kaydı varsa veya vardiya başka şubedeyse onay verilmez.

### 1.3 Vardiya yönetimi (istek §4)

- Vardiya grubu (Sabah, Ara, Akşam, Gece, Özel) başlangıç saatinden önerilir; yetkili kişi elle değiştirebilir (`work_shift.groupKind`). Düzenleme penceresinde "Otomatik (öneri)" seçeneği ve önerilen grup görünür.
- "Başka personelle değiştir": aynı gün iki çalışma vardiyasında kişiler yer değiştirir. Çakışma, izin ve başka şube kontrolleri korunur. Gerçekleşen kaydı olan vardiya değiştirilemez.
- Yayımlanmış haftada vardiya eklenir, değişir, silinir veya değiş tokuş yapılırsa ilgili kişiye bildirim gider. Tekrar anahtarı vardiyanın son durumunun özetidir; aynı değişiklik ikinci bildirim üretmez.
- Taslak ve yayımlama, geçen haftayı kopyalama, yarını hazırlama, geçici görevlendirme ve planlı mola saati düzenleme mevcut ekranlarda korundu.

### 1.4 Personel detayı (istek §5)

- Genel: ad, unvan, departman, ana şube, bugün çalıştığı şube, anlık durum.
- Mesai ve mola: planlanan/gerçekleşen giriş ve çıkış, planlanan/gerçekleşen mola, haftalık çalışma, geç kalma ve eksik mesai sayıları.
- Vardiya: bugün, hafta, gelecek yayımlı vardiyalar, geçici görevlendirmeler.
- Sorumluluk ve görev: kalıcı, günlük ve vardiya sorumlulukları; bekleyen ve tamamlanan görevler.
- İzin ve zimmet: izin günleri, talepler (açıklama yok), zimmetli ekipman, teslim ve iade geçmişi (yalnız ad).
- Mobilde dört sekmeye bölündü; ayrıntı ihtiyaç olunca açılır.
- Maaş, SGK, banka, kimlik ve iletişim bilgisi API yanıtında yoktur. Bu, testte yanıt metni taranarak doğrulandı.

### 1.5 Ekip merkezi düzeni (istek §6)

- Sıra: bugünkü ekip sayaçları → dikkat edilmesi gerekenler → vardiya ekipleri → departman yeterliliği ve moladakiler → sorumluluk dağılımı → günlük görevler → bekleyen işlemler → hızlı işlemler.
- Sayaçlar: Planlanan, Mesaide, Molada, Geç kalan, Gelmeyen, İzinli, Raporlu, Mesaisi tamamlanan (ek olarak Henüz başlamadı, Başka şubede, Geçici gelen). Her sayaç dokunulabilir bir düğmedir; dokununca filtreli kişi listesi açılır, listeden personel detayına geçilir.

### 1.6 Akıllı uyarılar (istek §7)

- Önem seviyeleri: Kritik, Dikkat, Bilgilendirme. Her seviye metin ve renkle gösterilir.
- Yeni uyarılar:
  - mola planını aşan
  - mola nedeniyle asgari ihtiyacın altına düşen departman
  - aynı anda çok kişi molada
  - unutulan aktif mola
  - mesaisi bittiği halde çıkış yapmayan
  - onay bekleyen izin
  - izin–vardiya çakışması
  - başka şubeye görevlendirilmiş kişinin giriş yapmaması
- Mevcut uyarılar korundu (giriş yapmayan, kritik sorumlu eksik, yarın hazır değil vb.).
- Her uyarının sabit anahtarı vardır, bu yüzden tekrar üretilmez. "Gördüm" kaydı (şube, anahtar, gün) başına tektir.
- Uyarı eylemleri: Personeli görüntüle, Vardiyayı düzenle, Sorumlu ata, İzin talebini incele, Mesai düzeltmesi oluştur.

### 1.7 Merkez şube takibi (istek §8)

- Tüm şubelerin toplamı gösterilir. Yeni sütunlar: aktif / molada, anlık ihtiyaç (çalışan/gereken), kritik sorumlu eksiği, geçici gelen / giden.
- Karşılaştırma sırası seçilebilir: önce kritik uyarı, önce eksik personel, doluluk oranı, önce bekleyen izin, şube adı.
- Şube ayrıntısında moladakiler listelenir.
- İzin kuyruğu Bekliyor ve İnceleniyor durumlarını birlikte gösterir. "İncelemeye al", çakışma çözümü ve yetkiliye belge bağlantısı eklendi.
- Patron rolü personel uçlarına erişemez; bu testle doğrulandı (403).

### 1.8 Dijitai Pass uyumu (istek §9)

Yeni NFC veya QR altyapısı kurulmadı. Mevcut mimaride kart oturumuyla (`ctx.via === 'CARD'`) şu kurallar geçerlidir:

- Personel uçları (mola, izin) kart oturumunu reddeder.
- Yönetici işlemlerinde `mgr()` kart oturumunu reddeder.
- Mola ve mesai, kart değil kayıtlı telefon imzası (tek kullanımlık sınama + cihaz anahtarı) ister.

İleride kartla mola veya mesai yapılırsa her işlemde kişi kimliği, işlem türü (`ProofAction`: START/END/BREAK/RECEIVE), şube, zaman ve sistem izni ayrı ayrı doğrulanmalıdır. Kart numarası tek başına kimlik doğrulama değildir; 09.30'daki imzalı NFC ve PIN kuralı geçerlidir. Kapsamlı entegrasyon sonraki pakete bırakıldı.

## 2. Değiştirilen ekranlar

| Ekran | Değişiklik |
|---|---|
| Şube › personel ana ekranı | Mola kartı, "Molada" durumu, aktif molada mesai bitirme onayı, "İzinlerim" bağlantısı |
| Şube › İzinlerim (yeni, `/sube/izin`) | Talep oluşturma (saatlik, belge), karar bekleyenler, geçmiş, geri çekme, belge ekleme |
| Şube › Mesai kayıtlarım › Yardım iste | "Mola" düzeltme türü |
| Şube › Ekip merkezi | Yeni sıra, dokunulabilir sayaçlar ve filtreli liste, uyarı seviyeleri ve eylemleri, departman yeterliliği + moladakiler |
| Şube › Personel detayı | Dört bölüm, hassas alan yok |
| Şube › İzin talepleri | 6 tür, saatlik, İncelemeye al, çakışma penceresi, merkez kararı rozeti |
| Şube › Haftalık vardiya › Değiştir | Vardiya grubu seçimi (öneriyle), başka personelle değiştirme |
| Merkez › Kim Nerede › Şube takip | Toplam satırı, karşılaştırma sırası, yeni sütunlar, ayrıntıda moladakiler, izin kuyruğu |

## 3. Değiştirilen dosyalar

`git diff --stat 415083b`: 27 dosya, +2.732 / −278 satır (üretilen Prisma kodu hariç).

- Veritabanı: `apps/api/prisma/migrations/20261230010000_paket_0933/migration.sql`, `apps/api/prisma/schema.prisma`
- Çekirdek: `packages/core/src/breaks.ts` (yeni), `team-center.ts`, `staff-mobile.ts`, `index.ts`, testler `breaks.test.ts` (yeni), `team-center.test.ts`
- API:
  - `src/mobile/mobile.service.ts`, `mobile-staff.controller.ts`, `mobile-center.controller.ts`
  - `src/staff/team.service.ts`, `team.controller.ts`, `staff.service.ts`, `staff-branch.controller.ts`
  - Testler: `test/paket0933.test.ts` (yeni), `test/perf-0933.test.ts` (yeni, yalnız `PERF_0933=1`), `test/paket0932.test.ts` (çakışma çözümü parametresi)
- Web:
  - `app/sube/izin/page.tsx` (yeni), `app/sube/mobile.tsx`, `app/sube/mesai/page.tsx`, `app/sube/team-center.tsx`, `app/sube/staff.tsx`
  - `app/(merkez)/personel/kim-nerede/branch-board.tsx`, `styles/components.css`
  - E2E: `e2e/paket0933.spec.ts` (yeni), `e2e/paket0932.spec.ts` (başlık metni)

## 4. Yeni API uçları

| Uç | Kim |
|---|---|
| `POST /benim/mola/basla`, `POST /benim/mola/bitir`, `GET /benim/mola` | Personel (kayıtlı telefon imzası; kart oturumu kapalı) |
| `POST /benim/mesai/bitir` + `closeBreak` | Açık molada mesai bitirme onayı (`ACTIVE_BREAK` 409) |
| `POST /benim/mesai/duzeltme` `kind: BREAK` | Mola düzeltme talebi |
| `GET/POST /benim/izin`, `POST /benim/izin/:id/geri-cek`, `POST/GET /benim/izin/:id/belge` | Personel (yalnız kendi talebi) |
| `POST /sube/ekip-merkezi/izin-talepleri/:id/incele`, `GET …/:id/cakisma` | Şube yöneticisi (kendi şubesi) |
| `POST /sube/program/degistir` | Şube yöneticisi (vardiya değiş tokuşu) |
| `POST /personel/izin-talepleri/:id/incele`, `GET …/:id/cakisma`, `GET …/:id/belge` | Merkez (karar ve belge: merkez yöneticisi veya bordro izni) |
| `GET /personel/izin-talepleri?durum=OPEN` | Bekliyor + İnceleniyor birlikte |

Mevcut uçlarda yapılan değişiklikler:

- Karar ucuna `resolve: REPLACE_SHIFTS` eklendi.
- Vardiya ataması ve düzenlemesine `groupKind` eklendi.
- Ekip merkezi yanıtına `breaks` ve `people[].breakSince/breakMinutes/plannedBreak/breakOver` eklendi.
- Şube takip yanıtına molada, geçici, ihtiyaç ve kritik eksik alanları eklendi.
- Şube ayarlarına `maxConcurrentBreaks` eklendi.

## 5. Veritabanı ve migration

Tek migration var: `20261230010000_paket_0933`. Yalnız ekleme yapar ve geriye uyumludur. Toplam 51 → 52 migration (canlı 48 → 52).

- `work_break`:
  - Yeni tablo; RLS (`finans_current_tenant()`) ve bileşik yabancı anahtarlar.
  - Kısıtlar: tek açık mola, zaman aralığı çakışma engeli (tsrange EXCLUDE), sıra ve en çok 12 saat kontrolü.
- `leave_attachment`: yeni tablo, RLS; talep başına bir dosya, PDF/JPEG/PNG, ≤2 MB.
- `leave_request`:
  - İzin türleri 3'ten 6'ya çıktı; `IN_REVIEW` durumu eklendi.
  - Yeni kolonlar `startTime`, `endTime`, `reviewedById`, `reviewedAt`, `withdrawnAt`, `resolution`; saatlik izin kontrolü.
- `work_correction`: `BREAK` türü ve `breakId`.
- `work_shift.groupKind` ve `branch_setting.maxConcurrentBreaks`.
- `finans_app` ve `finans_backup` rollerine yetkiler verildi.

Prova (09.32 kodu ve verisiyle, `finans_prova_test`):

- 51 → 52 sorunsuz uygulandı.
- 20 vardiya, 20 mesai kaydı (toplam mola 600 dk) ve 4 durumdaki izin talepleri aynen korundu.
- Prova veritabanı silindi.

## 6. Yetki matrisi değişiklikleri

| İşlem | Personel | Şube yöneticisi | Finans çalışanı | Merkez yöneticisi / bordro | Patron |
|---|---|---|---|---|---|
| Mola başlat/bitir (kendi) | ✓ (telefon) | ✓ (kendi) | – | – | – |
| İzin talebi (kendi), geri çekme | ✓ | ✓ | – | – | – |
| İzin kararı | ✗ | ✓ kendi şubesinde; kendi talebi/izni ve kendi açtığı talep hariç | ✗ | ✓ (kendi talebi hariç) | ✗ |
| Sağlık açıklaması / belgesi | Kendi | ✗ | ✗ | ✓ | ✗ |
| Mola düzeltmesi kararı | ✗ (kendi) | ✓ | – | ✓ | ✗ |
| Vardiya grubu, değiş tokuş | ✗ | ✓ kendi şubesi | ✗ | (mevcut ekran) | ✗ |
| Personel detayı | ✗ | ✓ kendi şubesi + geçici gelenler | – | Şube ayrıntısı üzerinden | ✗ |
| Şube takip | ✗ | ✗ | Kapsamındaki şubeler | ✓ | ✗ (403) |

Unvan, departman ve sorumluluk hiçbir satırda yetki vermez. Rol ve izin modeli değişmedi.

## 7. Güvenlik testleri (otomatik)

- Mesai başlamadan mola yok (409). Aynı anda 5 eşzamanlı istekte yalnız 1 açık mola oluşur. Tekrar anahtarıyla gelen istek ikinci kayıt üretmez. Cihaz imzası olmadan mola reddedilir.
- Personel kendi izin talebine karar veremez (403). Şube yöneticisi kendi talebine ve kendi açtığı talebe karar veremez; bu talepler merkeze düşer.
- Sağlık raporu: şube yöneticisinin yanıtında açıklama yok, finans çalışanının belge isteği 403, merkez yöneticisi 200.
- Başka müşterinin izin talebi 404 döner. Başka şubenin personel detayı erişilemez.
- Personel detayı, ekip merkezi ve şube takip yanıtları maaş, SGK, IBAN, kimlik ve telefon alanları için tarandı; hiçbiri yok.
- Eşzamanlı izin talepleri çakışan iki kayıt üretmez.
- Yayımlı haftadaki değişiklik tek bildirim üretir. Uyarı anahtarları tekildir.
- Finans, kasa, stok ve bordro tablolarının satır sayıları işlemlerden önce ve sonra aynıdır.
- Patron `/personel/sube-takip` ve `/personel/izin-talepleri` uçlarına erişemez (403).

## 8. Test sonuçları (18.12.2026)

| Paket | Komut | Sonuç |
|---|---|---|
| Çekirdek | `cd packages/core && pnpm exec vitest run` | **253/253 geçti** (30 dosya) |
| API (gerçek PostgreSQL) | `cd apps/api && pnpm exec vitest run` | **298/298 geçti**, 3 atlandı (performans ve OCR ölçümleri yalnız ortam değişkeniyle) |
| Paket 09.33 API | `test/paket0933.test.ts` | 13/13 geçti (istek §12 kabul senaryoları) |
| Uçtan uca (masaüstü + mobil) | `pnpm exec playwright test` (temiz geliştirme veritabanı) | **156/156 geçti** (`paket0933.spec.ts` dahil) |
| Regresyon (canlıdaki kod) | `41a8b65` API testleri, yeni 52 migration'lı şemada | **249/249 geçti** |
| Tip kontrolü, lint, derleme | api `tsc` + `pnpm lint`, web `tsc` + `eslint`, `next build` | Temiz |

İstek §12 kabul senaryolarının eşleşmesi:

- **API testleriyle:** mola kuralları; süre hesabı; gece yarısı molası ve vardiyası; planlanan molanın sayılmaması; kendi talebine karar verememe; izin–vardiya tutarlılığı; vardiya grubu değişimi; geçici görevlendirme; şube ve müşteri izolasyonu; hassas alanlar; mükerrer uyarı ve bildirim; eşzamanlılık; finans, stok ve bordro tablolarının değişmemesi.
- **Uçtan uca testle:** personelin telefondan izin talebi oluşturması; personel detayının masaüstü ve mobilde açılması.
- **Regresyon:** tüm önceki paket testleri.

## 9. Performans ölçümü (sentetik, yerel geliştirme makinesi)

Komut: `cd apps/api && PERF_0933=1 pnpm exec vitest run test/perf-0933.test.ts`. Her uç 3 kez çağrıldı. Sorgu sayısı BEGIN/COMMIT ve bağlam ayarı dahildir. Personelin %80'i mesaide, bunların %10'u molada.

| Ölçek | Uç | Medyan ms | En kötü ms | Sorgu | Yanıt KB |
|---|---|---:|---:|---:|---:|
| 10 şube / 70 personel | Merkez şube takibi | 167 | 229 | 304 | 5 |
| 10 şube / 70 personel | Şube ekip merkezi | 28 | 30 | 43 | 14 |
| 30 şube / 300 personel | Merkez şube takibi | 496 | 604 | 884 | 14 |
| 30 şube / 300 personel | Şube ekip merkezi | 27 | 29 | 43 | 22 |
| 100 şube / 1.000 personel | Merkez şube takibi | 742 | 1.343 | 2.914 | 47 |
| 100 şube / 1.000 personel | Şube ekip merkezi | 30 | 33 | 43 | 25 |

Bulunan ve düzeltilen darboğaz: Merkez kapsam kontrolü her şube için ayrı sorgu atıyordu (N+1). Bu tek sorguya indirildi. Sonuçta şube ayrıntısı 100 şubede 142 → 43 sorguya düştü ve şube sayısından bağımsız hale geldi.

Kalan darboğaz: Merkez şube takibi her şube için ekip merkezi hesabını ayrı çalıştırıyor (şube başına yaklaşık 29 sorgu). Pilot ölçeğinde (10 şube) 0,2 saniye, 100 şubede yaklaşık 0,7–1,3 saniye. Önbellek kurulmadı. 30 şubeyi aşan müşteride şubeler arası toplu sorgu yazılması önerilir.

Bu değerler canlı sunucu ölçümü değildir.

## 10. Ekran görüntüleri

Konum: `/mnt/project-files/paket-09.33/ekranlar/` (105 dosya).

- Gerçekçi sentetik veri kullanıldı: Kafe Pasaj, 16 personel, dört vardiya grubu, molada, geç kalan, izinli, raporlu, geçici gelen ve giden kişiler, departman ihtiyacı.
- Açık temada 360, 390, 768, 1024 ve 1440 px; koyu temada 390 ve 1440 px çekildi.
- Yatay taşma kontrolü 105 ekranın hiçbirinde taşma bulmadı.

| Dosya öneki | Ekran |
|---|---|
| `01-ekip-merkezi` | Şube ekip merkezi |
| `01b-sayac-molada` | Sayaca dokununca filtreli liste (Molada) |
| `02-aktif-mola` | Personel aktif mola ekranı |
| `03-izin-merkezi` | Personel mobil izin merkezi |
| `04-izin-talebi-olustur` | İzin talebi oluşturma (saatlik mazeret) |
| `05-haftalik-vardiya`, `05b-vardiya-duzenle-grup` | Haftalık vardiya; grup seçimi ve değiş tokuş |
| `06-personel-detayi`, `06b-personel-detayi-vardiya` | Personel detayı |
| `07-departman-ihtiyaci` | Departman personel yeterliliği ve moladakiler |
| `08-merkez-sube-takip`, `08b-merkez-sube-ayrinti` | Merkezi şube takip ekranı ve şube ayrıntısı |
| `09-akilli-uyarilar` | Akıllı uyarılar |
| `10-gecici-gorevlendirme` | Geçici görevlendirme (Başka şubede listesi) |
| `11-izin-kararlari` | Şube yöneticisi izin kararları |

Görsel kontrolde bulunan ve düzeltilen iki kusur:

- Moladaki personelin rozeti "Çalışıyor" gösteriyordu; artık "Molada" gösteriyor.
- Dar ekranda departman tablosunun son sütunu kesiliyordu; sütunlar sadeleştirildi.

## 11. Kalan eksikler ve riskler

- Gerçek kullanıcı testi, gerçek telefon/GPS ve gerçek kart okutma yapılmadı.
- Personelin "İzinlerim" ekranından izin belgesi yükleme masaüstü ve mobil emülasyonda denendi; gerçek telefon kamerasıyla denenmedi.
- Merkez şube takibi şube sayısıyla doğrusal büyüyor (§9).
- Şube yöneticisi sağlık raporu belgesini görmez. Raporu doğrulama merkezdedir; bu, mevcut güvenlik modelinin sürdürülmesidir.
- Mola için konum kontrolü yok (yalnız kayıtlı telefon imzası). Mola şube dışında başlatılabilir; bu bilinçli bir sadelik kararıdır.
- "Aynı anda çok kişi molada" uyarısı yalnız şube ayarında sınır girilirse çalışır. Varsayılan sınır yok; yönetici ayarlamalıdır.
- Yasal mola süresi hesabı yapılmaz; planlanan mola vardiyadan gelir.

## 12. Geri dönüş planı

- Kod: `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0` (canlı sürüm) veya `415083b` (09.32).
- Migration yalnız ekleme yapar. Eski kod yeni şemada 249/249 test geçti; şema geri alınmadan kod geri dönebilir.
- Geri dönüşten önce şu durumlar değerlendirilmeli:
  - Yeni izin türleriyle (Haftalık, Mazeret, Ücretsiz) veya İnceleniyor durumuyla açılmış talepler eski ekranda ham kodla görünebilir.
  - Mola tabloları eski kodda okunmaz; eski kod `work_record.breakMinutes` toplamını kullanmaya devam eder.
- Yayın öncesi yedek ve ön kontrol DEPLOYMENT.md §9'daki sırayla yapılmalı.

## 13. Git

- Dal: `claude/paket-09-33-personel-operasyon`
- Commitler: `b786642` (sunucu ve testler), `4ab811f` (ekranlar, e2e, performans), son commit (görsel düzeltmeler ve belgeler).
- 09.24–09.32 değişikliklerini de içerir; bunların hiçbiri yayında değildir.

## 14. Yayın durumu

**Yayınlanmadı.** Yayın için açık "yeni sürümü yayınla" onayı gerekir. Yayın tek seferde 09.24–09.33'ü birlikte canlıya alır (48 → 52 migration).
