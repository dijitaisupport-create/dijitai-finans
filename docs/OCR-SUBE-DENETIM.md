# OCR ve şube paneli denetimi

Tarih: 17.12.2026. Canlı sürüm 5f3fbf4. Bu belge yalnız incelemedir. Canlıya dokunulmadı, OCR açılmadı, ücretli
hizmet kullanılmadı ve yeni geliştirme yapılmadı. Kanıtlar kaynak kod satırları, otomatik testler ve yerel ölçümlerdir.

Durum ölçeği:
- **Tam çalışıyor:** kod var, gerçek akışta uçtan uca çalışıyor, testleri geçiyor. Gerçek belge gerektirmez.
- **Kısmen çalışıyor:** bir parçası var, bir parçası eksik.
- **Sadece sentetik test yapıldı:** kod var ve sentetik belgelerle geçti, ama gerçek belgeyle ölçülmedi.
- **Geliştirilmedi:** kodda yok.
- **Gerçek belge testi gerekiyor:** sentetik testler yetersiz kaldı veya hata gösterdi, karar için gerçek belge şart.

## 1. Kısa cevaplar (sorular 1–5)

| # | Soru | Cevap | Kanıt |
|---|---|---|---|
| 1 | Hangi OCR motoru? | **tesseract.js 7.0.0** (Tesseract'ın WebAssembly sürümü, açık kaynak, Apache 2.0) | `apps/api/package.json` (`tesseract.js: 7.0.0`), `apps/api/src/documents/ocr-runner.ts` `childScript()` |
| 2 | Sunucuda mı, tarayıcıda mı? | **Sunucuda.** Her belge API sunucusunda ayrı bir Node alt sürecinde okunur. Tarayıcı yalnız fotoğrafı yükler | `ocr-runner.ts` `spawnOnce()` (`spawn(process.execPath, …)`); web tarafında tesseract bağımlılığı yok (`apps/web/package.json`) |
| 3 | Harici API veya ücretli hizmet? | **Hayır.** Motor ve Türkçe dil verisi npm paketiyle sunucuya kurulur. Alt süreç yalnız `PATH` ortam değişkeniyle başlar, dil verisi yerel klasörden okunur (`cacheMethod: 'none'`). Belge dışarı gönderilmez | `ocr-runner.ts` satır 82–89 ve `env: { PATH }`; `ocr.service.ts` başlık yorumu |
| 4 | Türkçe desteği? | **Var.** `@tesseract.js-data/tur` 1.0.0, `4.0.0_best_int` modeli (`createWorker('tur', …)`). Okuma kuralları Türkçe karakterleri normalleştirir (İ/ı, Ş, Ğ) | `apps/api/package.json`; `ocr-runner.ts` 83, 89; `packages/core/src/branch.ts` `normText` |
| 5 | Gerçek fotoğraftan metin çıkarabilir mi? | **Motor çıkarabilir, ama gerçek fotoğrafla doğruluk ölçülmedi.** Fotoğraf benzetimi testi (aşağıda §4) orta koşulda alanların %89'unu, zor koşulda %75'ini doğru okudu ve bazı alanlarda **yanlış değer** üretti. Durum: **Gerçek belge testi gerekiyor** | §4; `apps/api/test/ocr-runner.test.ts` › "gerçek okuma motoru sentetik fişten alanları çıkarır" |

Ek sınırlar (koddan):
- **PDF okunmaz.** PDF yüklenebilir ama okuma işi "PDF belgeler okunmaz" diye atlanır (`doc-store.ts` satır 78–83). e-Fatura PDF'leri okunmaz.
- **Sınırlar:** tek seferde 1 okuma (`OCR_CONCURRENCY=1`), belge başına 60 sn süre, süreç başına 400 MB bellek tavanı, sunucuda 700 MB'tan az boş bellek varsa okuma ertelenir, en çok 16 megapiksel (`apps/api/src/config.ts` satır 20–26).
- **Açmak için iki şart birlikte gerekir:** ortamda `OCR_ENABLED=on` ve Ayarlar › Bağlantılar'da okuma sağlayıcısı "yerel" (`ocr.service.ts` `processTenant`). Canlıda ikisi de kapalı.

## 2. Alan bazında durum (soru 6)

Fiş/fatura alanları `packages/core/src/ocr-receipt.ts` `extractReceipt`; Z/POS alanları `packages/core/src/ocr-zpos.ts` `extractZPos`.
"Sentetik" sütunu temiz sentetik görüntüde (`apps/api/test/fixtures/sentetik`) gerçek motorla sonuç, "Fotoğraf benzetimi"
sütunu aynı belgelerin eğik, gölgeli, solgun ve bulanık hâlidir (§4).

| Alan | Otomatik dolduruluyor mu? | Sentetik | Fotoğraf benzetimi (orta / zor) | Durum |
|---|---|---|---|---|
| Firma adı | Evet, ilk satırlardaki unvandan (Ltd., Şti.). Unvan yoksa düşük güvenle ilk satır | 2/2 | 2/2 / 2/2 | Sadece sentetik test yapıldı |
| Vergi numarası (VKN) | Evet, "VKN/Vergi No" etiketli 10 hane, sağlama hanesi kontrolüyle. TCKN okunmaz | 2/2 | 2/2 / **0/2 (boş kaldı)** | Gerçek belge testi gerekiyor |
| Fiş numarası | Evet, "Fiş No" | 2/2 | 2/2 / 2/2 | Sadece sentetik test yapıldı |
| Fatura numarası | Evet, aynı alana (e-Fatura 16 hanelik numara biçimi dahil). Fiş ve fatura numarası ayrı alan değil | 2/2 | 2/2 / **1/2 (son hane eksik okundu)** | Gerçek belge testi gerekiyor |
| Tarih | Evet | 6/6 | 6/6 / **5/6 (POS raporunda 17 → 11 okundu)** | Gerçek belge testi gerekiyor |
| Saat | Evet (yalnız bilgi, kayda yazılmaz) | 5/5 | 5/5 / 5/5 | Sadece sentetik test yapıldı |
| Genel toplam | Evet; satır toplamıyla çapraz kontrol, okunamazsa boş bırakılır | 4/4 | 4/4 / 4/4 | Sadece sentetik test yapıldı |
| KDV tutarları | Evet, oran satırları ve toplam KDV | 2/2 | **0/2 (biri boş, biri yanlış: 16,77 yerine 26,37)** / 0/2 (boş) | Gerçek belge testi gerekiyor |
| Ürün isimleri | Evet, satır olarak okunur ve taslakta "okunan diğer bilgiler" altında gösterilir. Deftere satır olarak yazılmaz | core testi geçti | ölçülmedi | Kısmen çalışıyor |
| Ürün miktarları | Evet (miktar × birim fiyat kontrolü) | core testi geçti | ölçülmedi | Kısmen çalışıyor (yalnız gösterim) |
| Birim fiyatlar | Evet (aynı) | core testi geçti | ölçülmedi | Kısmen çalışıyor (yalnız gösterim) |
| Ödeme yöntemi | Evet: nakit, kart, yemek kartı. Nakitse "Şube kasasından" önerilir; kartta kullanıcı şirket kartı mı kendi kartı mı seçer | 2/2 | 2/2 / 2/2 | Sadece sentetik test yapıldı |
| Masraf kategorisi | Öneri: önce aynı VKN geçmişi, sonra satıcı adı ve ürün sözcükleri | core testi geçti | ölçülmedi | Sadece sentetik test yapıldı |
| Cari eşleştirme | Öneri: VKN birebir (yüksek güven) veya ad benzerliği. %80 altı kendiliğinden işaretlenmez | core testi geçti | ölçülmedi | Sadece sentetik test yapıldı |
| Z raporu toplamı | Evet: brüt, iade, net, fiş adedi, rapor no; kümülatif toplamlar hariç; brüt − iade = net kontrolü | 7/7 | net 1/1, iade **0/1**, rapor no 1/1 / net 1/1, brüt **0/1**, iade **0/1**, rapor no **0/1** | Gerçek belge testi gerekiyor |
| POS terminal numarası | Evet, yalnız son 4 hane (tam numara saklanmaz). Cihaza otomatik atanmaz, uyuşmazsa uyarı verir | 1/1 | 1/1 / 1/1 | Sadece sentetik test yapıldı |
| POS gün sonu toplamı | Evet: brüt, iade, net, işlem adedi | 6/6 | net 1/1, adet **0/1** / net 1/1 | Gerçek belge testi gerekiyor |
| Nakit satış toplamı | **Hayır.** Z raporundaki nakit/kart kırılımı okunmuyor; yalnız genel net toplam. Nakit satışı personel elle girer | — | — | Geliştirilmedi |

Önemli: okunan **hiçbir değer kendiliğinden kayda dönüşmez**. Fişte okunan tutar masraf formuna öneri olarak gelir, Z/POS'ta
okunan tutar gün sonu formuna **yazılmaz** (yalnız yanında gösterilir). Bu yüzden yanlış okuma kayda ancak kullanıcı ve merkez
onaylarsa geçer.

## 3. Akış (sorular 7–9)

| # | Soru | Cevap | Durum | Kanıt |
|---|---|---|---|---|
| 7 | OCR sonucu masraf taslağına dönüşüyor mu? | Evet. Şube "Fiş çek" ile fotoğraf yükler → taslak açılır → okuma bitince tutar, tarih, belge no, kategori, cari ve ödeme kaynağı önerisi forma dolar. Okuma kapalıysa veya başarısızsa taslak elle doldurulur | Tam çalışıyor (akış); okuma doğruluğu için gerçek belge testi gerekiyor | `branchops/expense-draft.ts` `fillDraftFromText`, `buildDraft`; `test/belgeden-masraf.test.ts` (3 test) |
| 8 | Merkez onayına düşüyor mu? | Evet, **her zaman**. Belgeden gelen masraf şube limiti içinde olsa da kendiliğinden onaylanmaz. Onay atomik: aynı anda iki onaydan biri reddedilir | Tam çalışıyor | `branch-expense.service.ts`; `test/sube-ocr-odeme.test.ts` (eşzamanlı onay [200, 409]) |
| 9a | Onay sonrası kasaya işleniyor mu? | Evet. "Şube kasasından" seçildiyse onayda kasa azalır (15.000 → 13.750 testi). Şirket kartı, kendi cebi ve veresiye kasayı değiştirmez, gider + borç yazılır | Tam çalışıyor | `branch-expense.service.ts` `post()`; `sube-ocr-odeme.test.ts` |
| 9b | Masraf kartlarına (düzenli giderler) işleniyor mu? | **Hayır.** Şube masrafı gider başlığına yazılır; "Faturalar ve masraflar › Masraf kartları"ndaki düzenli gider kartıyla bağlantı kurulmaz. Masraf kartına fatura fotoğrafından okuma da yok | Geliştirilmedi | `branch-expense.service.ts` `post()` (recurringExpenseId yok); `expenses.controller.ts` OCR kullanmıyor |
| — | Yanlış okunan KDV deftere gider mi? | Hayır. Defter kaydı tutarı KDV dahil tek tutardır; KDV dökümü yalnız gösterilir. KDV ayrı hesaplara ayrılmaz | — | `branch-expense.service.ts` `post()` |

## 4. Ölçümler (soru 10)

Ortam: bulut geliştirme makinesi, 4 çekirdek, ~15 GB boş bellek. Motor gerçek (tesseract.js 7, Türkçe veri), belgeler sentetik.

| Ölçüm | Temiz sentetik (6 belge) | Fotoğraf benzetimi orta | Fotoğraf benzetimi zor |
|---|---|---|---|
| Alan doğruluğu | 43/43 (%100) | %89 | %75 |
| Süre, belge başına (medyan / en çok) | 453 / 494 ms | 463 / 918 ms | 422 / 472 ms |
| Bellek, okuma süreci tepe RSS | ~126 MB | 125 MB | 132 MB |
| 3 belge aynı anda | 628 ms, toplam ~373 MB | — | — |
| CPU | Okuma süresince 1 çekirdek tam dolu (tek iş parçacıklı WebAssembly); 3 eşzamanlı belgede 3 çekirdek | — | — |

Fotoğraf benzetimi: aynı 6 belge masaya konmuş gibi gri zemin, 3° / 7° eğiklik, solgun termal kâğıt (kontrast %85 / %60),
yandan gölge, gürültü, bulanıklık ve düşük JPEG kalitesi. Bu, gerçek telefon fotoğrafının yerini **tutmaz** (buruşukluk,
perspektif, yansıma, gerçek termal yazıcı yazı tipi yok). Sonuçta iki tür hata görüldü:
- **Boş kalan alan:** VKN, KDV, Z raporu brüt/iade/rapor no. Kullanıcı elle girer, risk düşük.
- **Yanlış değer:** KDV toplamı 16,77 yerine 26,37; POS raporu tarihi 17 yerine 11; fatura numarasının son hanesi eksik.
  Bu alanlar düşük güvenle işaretlense de kullanıcı fark etmeyebilir. Genel toplam her durumda doğru okundu.

Not: önceki belgede (`docs/SUBE-OCR-DURUM.md` §6) "süreç başına bellek tavanı 700 MB" yazıyordu; doğrusu tavan **400 MB**,
boş bellek alt sınırı **700 MB**.

Ölçüm komutu: `cd apps/api && pnpm exec tsx src/scripts/ocr-bench.ts --dir <klasör> --runs 3`.

## 5. Mevcut sunucuda çalışması için ne gerekiyor? (soru 11)

Sunucu ölçümleri §8'de. Teknik olarak eksik paket yok: motor ve Türkçe veri canlı sürümün içinde kurulu geliyor. Açmadan önce:
1. **Gerçek belge testi:** en az 20 gerçek belge (her bankanın POS kapanışı, Z raporu, fiş, fatura). Sunucuda, depoya ve
   günlüklere yazmadan, `ocr-bench` ile ölçülmeli. Yanlış değer oranı kabul edilebilir mi, buna göre karar verilmeli.
2. **Bellek:** kullanılabilir bellek ~2,4–2,5 GB. Okuma kuyruğu tek tek çalıştığı için 1 belge ~130 MB ek yük getirir; bu
   sığar. Ama sunucuda Holy Cup ve ~6 GB'lık VMware bellek balonu var; balon büyürse okuma 700 MB alt sınırında ertelenir.
   Sağlayıcıdan bellek rezervasyonu istenmesi önerilir.
3. **Açma adımı:** `api.env` içinde `OCR_ENABLED=on` + servis yeniden başlatma + Ayarlar › Bağlantılar'da sağlayıcı "yerel".
   Bu canlı değişikliktir, ayrı yazılı onay ister. Önce tek pilot şubede, aylık okuma sınırıyla.

## 6. OCR test ekranı var mı? (soru 12)

**Hayır, Geliştirilmedi.** Finansal kayıt oluşturmadan gerçek fiş yükleyip okunan alanları gösteren bir ekran yok.
- Şube ekranındaki "Fiş çek" kayıt oluşturmaz, yalnız taslak açar; taslak "Taslaktan vazgeç" ile kapatılabilir. Ama bu
  canlı veride belge ve taslak satırı bırakır, test ekranı değildir.
- Test için yalnız komut satırı aracı var: `apps/api/src/scripts/ocr-bench.ts` (klasördeki görüntüleri okur, alan doğruluğu,
  süre ve bellek yazar, belge metnini dosyaya yazmaz). Sunucuda yönetici çalıştırabilir.

## 7. Şube paneli ekranları ve kullanıcı deneyimi

Ekran görüntüleri yerelde, sentetik veriyle, 390 px telefon genişliğinde, OCR kapalıyken (canlıdaki gibi) alındı:
`artifacts/denetim/01…16-*.png`.

| # | Ekran | Dosya |
|---|---|---|
| 1 | Şube ana ekranı (vardiya kapalı / açık / gün sonu gönderildi) | 01, 03, 08, 13 |
| 2 | Vardiya açılışı | 02 |
| 3 | Nakit ve POS girişi (gün sonu adım 1) | 09 |
| 4 | Fiş yükleme | 04 |
| 5 | Masraf oluşturma (fişten taslak, fişsiz masraf) | 05, 06 |
| 6 | Nakit teslim | 07 |
| 7 | Gün sonu (belgeler, kör sayım, kontrol ve gönder) | 10, 11, 12 |
| 8 | Merkez onay ekranları (masraf onayları, gün sonu listesi ve ayrıntısı) | 14, 15, 16 |

Kullanıcı deneyimi eksikleri (önem sırasıyla):
1. **Gün sonu belgeler adımı çelişkili:** alan "Ekleyemiyorsanız nedeni **(isteğe bağlı)**" diyor ama neden yazılmadan
   "Devam et" açılmıyor. Etiket "zorunlu" olmalı ya da belge yoksa neden istendiği yazılmalı.
2. **Fişten masraf metni birleşik:** "…gider başlığını girin Fotoğraf masrafa eklenecek." (nokta eksik). Merkez onayında
   "…merkez onayı ister Belge eklenmedi" (ayırıcı eksik).
3. **Gider başlığı seçimi telefonda iki parçalı:** ayrı "Ara…" kutusu ve altında açılır liste. Tek dokunuşla seçilebilir
   sade bir liste veya son kullanılan 3 başlık daha hızlı olur.
4. **Okuma açıkken bile kategori önerisi zayıf:** "Başlık önerilemedi" çıkıyor; öneri yalnız geçmişte aynı VKN veya sözcük
   eşleşirse geliyor.
5. **Merkez masraf onayında "Fiş · önerilen %50" rozeti** teknik; personel ve finans için "tür tahmini, emin değil" gibi
   açık bir ifade gerekir.
6. **Merkez ekranında mobil sekmeler taşıyor** ("Şube…" kesik); yatay kaydırılabiliyor ama ipucu yok.
7. **Fiş yükleme ekranı OCR kapalıyken** "Fotoğrafı çek" diyor ama okunmayacağını ancak yüklemeden sonra söylüyor.
   Kapalıysa düğmenin yanında "tutarı siz gireceksiniz" yazmalı. (Panel `ocrOn` bilgisini yalnız ortam değişkeninden alıyor;
   sağlayıcı "yerel" seçilmemişse de "açık" sanabilir.)
8. **Gün sonu kontrol adımında** "Günü kapat ve gönder" düğmesi uzun özetin altında kalıyor; telefonda kaydırmadan görünmüyor.
9. **Z raporundan nakit satış önerisi yok:** personel nakit satışı hâlâ elle yazıyor (OCR'ın en çok zaman kazandıracağı yer).

## 8. Sunucu kaynakları (salt okunur)

Ölçüm 17.12.2026 11:56 TSİ, yalnız okuma (hiçbir ayar, servis veya veri değişmedi).

| Başlık | Ölçülen |
|---|---|
| CPU | 5 vCPU (Xeon Gold 6138, VMware). Yük 0,08 / 0,03 / 0,01; %99,7 boşta |
| Bellek | Toplam 9.944 MB; **kullanılabilir 2.448 MB**; swap 1.922 MB (1 MB kullanımda) |
| VMware balonu | **6.466 MB**. Uygulamaların gerçek taahhüdü ~1,6 GB; geri kalanını sanallaştırma sunucusu geri almış |
| Disk | 107 GB, %11 dolu (92 GB boş). Okuma ~0,5 ms, yazma ~2–5 ms, kullanım %2 |
| Finans API servisi | 230 MB kullanımda; **servis bellek tavanı 768 MB**; CPU kotası 1,5 çekirdek |
| Finans web servisi | 53 MB / tavan 512 MB |
| PostgreSQL (finans) | 101 MB; bağlantı 6/100; veritabanı 13 MB |
| Holy Cup (dokunulmadı) | web 39 MB, worker 19 MB, PostgreSQL 101 MB |
| OCR ayarı | yalnız `OCR_ENABLED=off`; sınırlar kod varsayılanında |
| OCR paketleri | tesseract.js 7.0.0 ve Türkçe veri canlı sürümde kurulu; Node 22.24 |
| Yedek | her gün ~03:31 şifreli yedek ve sunucu dışı kopya; geri yükleme testi her gün 04:30, bugün geçti |
| Bellek yetersizliği (OOM) | son 24 saatte yok |

Değerlendirme:
- **1 belge (varsayılan, eşzamanlılık 1):** API 230 MB + okuma ~130 MB ≈ 360 MB; 768 MB servis tavanının altında, sunucu
  genelinde ~2 GB boş kalır. **Yeterli.**
- **Asıl sınır servis tavanı:** okuma süreci API servisinin içinde başladığı için 768 MB tavanına API ile birlikte tabidir.
  3 eşzamanlı okuma (~375 MB) sığar ama pay ~160 MB'a iner; okuma süreçleri 400 MB üst sınırlarına yaklaşırsa tavan aşılır
  ve sistem API'yi durdurabilir. Eşzamanlılık 1'de kalmalı; artırılacaksa önce servis tavanı (~1,2 GB) veya OCR için ayrı
  servis gerekir (canlı değişiklik, ayrı onay).
- **Belirsizlik:** 6,5 GB'lık balon büyürse kullanılabilir bellek 2,4 GB'ın altına iner. Sağlayıcıya sunucuya ayrılan
  belleğin garanti mi olduğu sorulmalı.
- CPU ve disk bol; OCR için darboğaz değil.
