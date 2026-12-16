# Şube belge okuma (OCR) — gerçek durum

İlk inceleme: 2026-12-17, dal `claude/paket-08-sube-pos-ocr` (canlı 9f01fe6 kodu üzerinden). Bu belge kaynak kodu çalıştırarak
hazırlandı. Ölçüm sonuçları bölüm 4'te; Paket 08 geliştirmeleri bölüm 5'te.

## 1. Motor ve çalışma biçimi

| Konu | Durum | Kanıt |
|---|---|---|
| Motor | tesseract.js 7.0.0 (WebAssembly), Türkçe dil verisi `@tesseract.js-data/tur` 1.0.0 (`4.0.0_best_int`) | `apps/api/src/documents/ocr-runner.ts` `childScript()`; `apps/api/package.json` |
| Yerel / harici | Tamamen yerel. Belge sunucudan dışarı gönderilmez; dil verisi paketin içinde, ağ erişimi yok | `ocr-runner.ts` (alt süreç `env: { PATH }` ile başlar, `langPath` yerel klasör) |
| Yalıtım | Her okuma ayrı Node sürecinde; eşzamanlılık (vars. 1), süre (60 sn), bellek tavanı (400 MB), boş bellek alt sınırı (700 MB), piksel sınırı (16 MP) | `OcrRunner.run`, `config.ts` `OCR_*` |
| PDF | Okunmaz. Tür kullanıcının seçimine göre kalır, iş `SKIPPED` yazılır | `doc-store.ts` `enqueueOcr` |
| Kuyruk | `ocr_job` tablosu; en çok 3 deneme, bellek azsa deneme sayılmadan 2 dk sonra | `ocr.service.ts` `processTenant` |
| Test taklidi | `OcrService.recognizer` (API testleri sabit metin verir); `OcrRunner` için `script` seçeneği | `apps/api/test/belgeden-masraf.test.ts`, `ocr-runner.test.ts` |
| Gerçek motor testi | `ocr-runner.test.ts` › "gerçek okuma motoru sentetik fişten alanları çıkarır" (sentetik fiş görüntüsü `test/fixtures/fis-sentetik.jpg`) | geçti |

## 2. Açık / kapalı durumu

| Ortam | Durum | Kanıt |
|---|---|---|
| Canlı (finans.dijitai.tr, 9f01fe6) | KAPALI | Yayın raporu 2026-12-17: `api.env` içinde `OCR_ENABLED=off`; `integration_setting` satırı yok (okuma sağlayıcısı `none`). Kod varsayılanı da `off` (`config.ts`). |
| Kapalıyken davranış | Belge saklanır, okuma kuyruğa alınmaz; "Fişle masraf gir" taslağı `MANUAL` durumunda açılır ve ekranda "Belge okuma kapalı: tutarı ve gider başlığını girin" yazar | `branch-panel.controller.ts` `draftFromDoc`; `belgeden-masraf.test.ts` › "okuma kapalıyken taslak elle doldurulur…" |
| Açmak için | `OCR_ENABLED=on` + Ayarlar › Bağlantılar'da okuma sağlayıcısı `local`. İkisi birden gerekir | `ocr.service.ts`, `enqueueOcr` |

Paket 07 OCR üzerinde işlevsel değişiklik yapmadı: yalnız kullanılmayan bir düzenli ifade (`AMOUNT_ANY`) silindi (1991cde).

## 3. Veri akışı (kamera → finansal hareket)

1. **Kamera/dosya** — `/sube` › "Fişle masraf gir" (`apps/web/app/sube/draft.tsx` `PhotoStart`). Paket 07'ye kadar dosya alanı `capture="environment"` ile yalnız kamerayı açıyordu (galeri seçimi telefonda zordu).
2. **Yükleme** — `POST /api/sube/belgeden-masraf` → `storeBranchDocument` (`doc-store.ts`): içerik imzası (JPEG/PNG/WEBP/PDF), 10 MB sınırı, aynı dosya (sha256) reddi.
3. **Belge tipi** — `core.classifyDocument` (`packages/core/src/branch.ts`): anahtar sözcük puanı; kullanıcı seçtiyse o geçerli. Okuma varsa öneri yalnız `extracted.suggestedType` olarak saklanır, tür kendiliğinden değişmez.
4. **Metin çıkarma** — `OcrService.processTenant` → `OcrRunner.run` (yerel tesseract).
5. **Alan ayrıştırma** — `core.extractReceipt` (`packages/core/src/ocr-receipt.ts`) ve `core.extractFields` (`branch.ts`, benzer belge için).
6. **Formu doldurma** — `fillDraftFromText` (`branchops/expense-draft.ts`): taslak `READY`; öneriler kategori, cari, ödeme kaynağı.
7. **Personel kontrolü** — `POST /api/sube/taslak/:id/gonder`; okunan değerden farklı gönderilen alan adları denetim kaydına yazılır.
8. **Merkez onayı** — belgeden gelen masraf her zaman merkez onayına gider (`source: 'DOCUMENT'`, `branch-expense.service.ts`).
9. **Finansal hareket** — yalnız merkez onayında defter kaydı oluşur.

## 4. Alan bazında durum (ilk inceleme → Paket 08 sonu)

Durum değerleri: **eksik**, **yalnız elle giriliyor**, **sentetik test geçti**, **gerçek örnekle ölçüldü**, **doğrulanamadı**.
Gerçek belge örneği bu ortamda yok (proje klasöründe yalnız ekran görüntüleri var); bu yüzden hiçbir alan "gerçek örnekle ölçüldü" değildir.

| Alan | Dosya / fonksiyon | Test | Durum (ilk inceleme → şimdi) |
|---|---|---|---|
| Belge türü | `branch.ts` `classifyDocument` | core `branch.test.ts` › "okunan metinden fiş, Z raporu, POS slipi…" | sentetik test geçti (metin girdisiyle) |
| Satıcı (firma adı) | `ocr-receipt.ts` `extractReceipt` › vendor | core `ocr-receipt.test.ts` › "temiz fişte tüm alanlar…"; API `ocr-runner.test.ts` gerçek motor | sentetik test geçti |
| VKN | `extractReceipt` › taxId (sağlama hanesi kontrolü) | "VKN sağlama hanesi tutmazsa düşük güven…" | sentetik test geçti |
| Tarih | `extractReceipt` › date | "temiz fişte…" | sentetik test geçti |
| Saat | `ocr-zpos.ts` `readTime` (fiş: `extractReceipt` › time) | core `ocr-zpos.test.ts` › "fişte saat okunur"; sentetik görüntü 5/5 | eksik → **sentetik test geçti** |
| Belge numarası | `extractReceipt` › documentNo | "temiz fişte…", "fatura: …e-Fatura numarası" | sentetik test geçti |
| Genel toplam | `extractReceipt` › total | "temiz fişte…", "gürültülü okumada okunamayan tutar uydurulmaz" | sentetik test geçti |
| KDV kırılımı | `extractReceipt` › vat, vatTotal | "temiz fişte…" | sentetik test geçti |
| Ürün satırları | `extractReceipt` › lines | "temiz fişte…" | sentetik test geçti |
| Miktar | lines[].quantity | "fatura: … satır içi miktar" | sentetik test geçti |
| Birim fiyat | lines[].unitPrice | "fatura: …" | sentetik test geçti |
| İskonto | `extractReceipt` › discount | "temiz fişte…" | sentetik test geçti |
| Ödeme yöntemi | `extractReceipt` › paymentMethod | "yemek kartı", "temiz fişte…" | sentetik test geçti |
| Ödeme hesabı önerisi | `suggestPaidFrom` (yalnız nakitte şube kasası; kartta "şirket kartı mı kendi kartınız mı" sorulur) | "ödeme kaynağı: yalnız nakitte…" | sentetik test geçti |
| Kategori önerisi | `suggestCategory` | "kategori: aynı VKN geçmişi önce…" | sentetik test geçti |
| Cari eşleştirme önerisi | `matchCounterparty` | "cari: VKN birebir…" | sentetik test geçti |
| Z raporu: tarih, saat, rapor no, brüt, iade, net, fiş sayısı | `ocr-zpos.ts` `extractZPos` (kümülatif toplam hariç; brüt − iade = net çapraz kontrolü) | core `ocr-zpos.test.ts`; API `sube-ocr-odeme.test.ts` › "okunan net yalnız öneri"; sentetik görüntü (gerçek motor) 7/7 | eksik → **sentetik test geçti** |
| POS kapanış: terminal (yalnız son 4 hane), batch no, brüt, iade, net, işlem sayısı, saat | `extractZPos`, `terminalHint` (atama yapmaz) | core `ocr-zpos.test.ts` › "terminal ipucu"; sentetik görüntü 6/6 | eksik → **sentetik test geçti** |
| Gün sonunda Z/POS tutarlarının forma önerilmesi | `day-end.service.ts` `zPosSuggestion`; sihirbaz "Belgeler" adımı | API `sube-ocr-odeme.test.ts` (girilen tutar değişmez, terminal atanmaz) | yalnız elle giriliyor → **öneri olarak gösteriliyor, tutar elle girilir** |

Ek satırlar (Paket 08):

| Alan | Dosya / fonksiyon | Test | Durum |
|---|---|---|---|
| Belge yönlendirme (fiş/hizmet faturası → masraf taslağı, malzeme faturası → satın alma/mal kabulü, irsaliye → teslim, Z → gün sonu, POS slipi/dekont → ödeme kanıtı) | `ocr-zpos.ts` `routeDocument`; `ocr.service.ts` (extracted.route) | core `ocr-zpos.test.ts` › "belge yönlendirme"; API › POS slipi PAYMENT_PROOF | sentetik test geçti (yalnız öneri; kayıt üretmez) |
| İncelemeye düşen durumlar: çoklu KDV, iskonto, iade/iptal, bölünmüş ödeme | `routeDocument` › review | core › "çoklu KDV, iskonto, iade…" | sentetik test geçti |
| Tutar biçimleri 1.250,00 / 1250,00 / 1.250 | `parseTrAmount`, API `normalizeTrAmount`, web `normalizeAmount` | core › "tutar biçimleri"; API › "1.250,00" taslak gönderimi | sentetik test geçti |
| OCR'ın sık hataları: "%"→"&", "IADE"→"TIADE" | `extractReceipt` KDV, `extractZPos` iade | core › "gerçek motorda görülen okuma hataları" | sentetik görüntüde görüldü ve düzeltildi |

## 5. Paket 08 ile yapılanlar

- **Z ve POS raporu okuma** (`packages/core/src/ocr-zpos.ts`): tarih, saat, terminal (yalnız son 4 hane; tam numara saklanmaz), rapor/batch no, brüt, iade, net, adet. Her alan değer + güven + gerekçe. Çelişkide güven düşer ve uyarı yazılır. Okuma yalnız öneridir: **girilen tutarın yerine yazılmaz, cihaz kendiliğinden atanmaz**; rapordaki terminal seçilen cihazla tutmazsa personele uyarı gösterilir.
- **Fişte saat**, **belge yönlendirme** ve **inceleme işaretleri** (çoklu KDV, iskonto, iade, bölünmüş ödeme).
- **Şube belgesi yüklenince okuma kuyruğu hemen başlar** (önceden 20 sn'lik döngüyü bekliyordu); okuma kapalıysa iş oluşmaz.
- **OCR kapalıyken**: belge eklenir, ekranda "Otomatik okuma şu an kapalı / yapılmadı" yazar; masraf, gün sonu ve sayım tamamen elle çalışır (API testi `OCR kapalıyken manuel akış`). Şube ekranı `ocrOn` bilgisini sunucudan alır, "okunur" diye yanlış söz vermez.
- **Ödeme kaynağı**: şube kasası / şirket kartı / personelin cebi (iade edilir) / veresiye (tedarikçiye borç). Yalnız şube kasası kasayı azaltır. OCR kaynaklı masraf her zaman merkez onayına gider; onay atomiktir (iki eşzamanlı onaydan biri 409).

## 6. Ölçümler (sentetik, bu geliştirme ortamı)

Gerçek belge yok; aşağıdakiler **sentetik görüntülerle** (düz beyaz zemin, eş aralıklı yazı, `apps/api/test/fixtures/sentetik/uret.cjs`) gerçek okuma motoruyla (tesseract.js 7, Türkçe veri) ölçüldü. Gerçek fotoğraf koşulları (eğiklik, termal kağıt solması, gölge, buruşukluk) yoktur. **Gerçek belge doğruluğu: ölçülmedi.**

| Ölçüm | Sonuç |
|---|---|
| Alan doğruluğu (6 belge, 43 alan) | ilk turda 38/43 (%89) → okuma kuralları düzeltildikten sonra 43/43. Düzeltilen: "%"→"&" KDV, "TIADE", tek oranlı faturada KDV toplamı, karşılaştırmada Türkçe İ |
| 1 belge süresi (medyan / en çok, 18 okuma) | 453 ms / 494 ms |
| 1 belge tepe bellek (okuma süreci RSS) | ~126 MB |
| 3 belge eşzamanlı | 628 ms duvar saati; süreç başına 120–133 MB, toplam ~373 MB |
| Uygulamadaki sınır | kuyruk tek tek okur (eşzamanlılık 1), süreç başına bellek tavanı 700 MB, boş bellek altındaysa ertelenir |

Komutlar: `cd apps/api && pnpm exec tsx src/scripts/ocr-bench.ts --dir test/fixtures/sentetik --runs 3 --min-free 300` ve `... --parallel 3`.
Ortam: bulut geliştirme makinesi (boş bellek ~14,9 GB). Üretim sunucusunda kullanılabilir bellek ~2,4 GB'tır (VMware balonu); OCR açılmadan önce sunucuda aynı ölçüm yapılmalıdır.

## 7. Gerçek belge testi (yapılmadı)

20 gerçek belge (Z raporu, her bankanın POS kapanışı, fiş, fatura, irsaliye, dekont) kullanıcı onayıyla, yalnız sunucuda yerel klasörden `ocr-bench --dir <klasör>` ile ölçülmelidir. Belgeler depoya, günlüklere veya üçüncü taraf servislere taşınmaz; sonuç dosyasına belge metni yazılmaz. Bu ölçüm yapılana kadar OCR canlıda **kapalı** kalır.
