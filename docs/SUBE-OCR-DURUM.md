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

## 4. Alan bazında durum (ilk inceleme)

Durum değerleri: **eksik**, **yalnız elle giriliyor**, **sentetik test geçti**, **gerçek örnekle ölçüldü**, **doğrulanamadı**.
Gerçek belge örneği bu ortamda yok (proje klasöründe yalnız ekran görüntüleri var); bu yüzden hiçbir alan "gerçek örnekle ölçüldü" değildir.

| Alan | Dosya / fonksiyon | Test | Durum (ilk inceleme) |
|---|---|---|---|
| Belge türü | `branch.ts` `classifyDocument` | core `branch.test.ts` › "okunan metinden fiş, Z raporu, POS slipi…" | sentetik test geçti (metin girdisiyle) |
| Satıcı (firma adı) | `ocr-receipt.ts` `extractReceipt` › vendor | core `ocr-receipt.test.ts` › "temiz fişte tüm alanlar…"; API `ocr-runner.test.ts` gerçek motor | sentetik test geçti |
| VKN | `extractReceipt` › taxId (sağlama hanesi kontrolü) | "VKN sağlama hanesi tutmazsa düşük güven…" | sentetik test geçti |
| Tarih | `extractReceipt` › date | "temiz fişte…" | sentetik test geçti |
| Saat | — | — | eksik |
| Belge numarası | `extractReceipt` › documentNo | "temiz fişte…", "fatura: …e-Fatura numarası" | sentetik test geçti |
| Genel toplam | `extractReceipt` › total | "temiz fişte…", "gürültülü okumada okunamayan tutar uydurulmaz" | sentetik test geçti |
| KDV kırılımı | `extractReceipt` › vat, vatTotal | "temiz fişte…" | sentetik test geçti |
| Ürün satırları | `extractReceipt` › lines | "temiz fişte…" | sentetik test geçti |
| Miktar | lines[].quantity | "fatura: … satır içi miktar" | sentetik test geçti |
| Birim fiyat | lines[].unitPrice | "fatura: …" | sentetik test geçti |
| İskonto | `extractReceipt` › discount | "temiz fişte…" | sentetik test geçti |
| Ödeme yöntemi | `extractReceipt` › paymentMethod | "yemek kartı", "temiz fişte…" | sentetik test geçti |
| Ödeme hesabı önerisi | `suggestPaidFrom` (yalnız nakitte şube kasası) | "ödeme kaynağı: yalnız nakitte…" | sentetik test geçti |
| Kategori önerisi | `suggestCategory` | "kategori: aynı VKN geçmişi önce…" | sentetik test geçti |
| Cari eşleştirme önerisi | `matchCounterparty` | "cari: VKN birebir…" | sentetik test geçti |
| Z raporu: tarih, rapor no, brüt, iade, net, fiş sayısı | — | — | eksik (Z raporu yalnız tür olarak tanınıyor; gün sonunda tutar elle giriliyor) |
| POS kapanış: terminal, batch no, brüt, iade, net, işlem sayısı | — | — | eksik (yalnız tür olarak tanınıyor) |
| Gün sonunda Z/POS tutarlarının forma önerilmesi | — | — | yalnız elle giriliyor |

## 5. Paket 08 ile yapılanlar

(Geliştirme ilerledikçe güncellenir.)
