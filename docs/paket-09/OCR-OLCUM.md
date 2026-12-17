# Paket 09.2 — OCR görüntü iyileştirme: önce/sonra ölçümü (SENTETİK)

> Bu sayılar **sentetik** test belgeleriyle ölçülmüştür. Gerçek fiş/fatura doğruluğu değildir. Gerçek belge
> doğruluğu, Ayarlar › Belge Okuma ve OCR Test Merkezi'nde yönetici gerçek belge yükleyip karşılaştırma yaptıkça
> "Belge türüne göre doğruluk" raporunda oluşur. Şu an gerçek belgeyle ölçüm **yapılmadı**.

## Yöntem

- Motor: Tesseract.js 7, Türkçe dil verisi (değişmedi). Ücretli/harici servis yok.
- Komut: `pnpm exec tsx src/scripts/ocr-bench.ts --dir <klasör> --runs 3 --method <yok|otomatik> --dist`
  (derlenmiş alt süreç; tsx altındaki bellek ölçümü şişkin olduğu için `--dist` kullanıldı).
- Belgeler: `test/fixtures/sentetik` altındaki fiş, fatura, Z ve POS örnekleri; bozulmalar
  `test/fixtures/sentetik/bozuk_uret.py` ile (orta, zor, perspektif, soluk termal, yan dönmüş).
  "eski" satırları Paket 08 denetimindeki üreteçtir (denetimdeki %89/%75 başlangıç değerlerini yeniden üretir).
- Alan doğruluğu: beklenen alanların (tarih, toplam, KDV, belge no, terminal, net vb.) doğru okunma oranı.
- Ölçüm ortamı: geliştirme konteyneri (az çekirdek). Sunucuda süreler farklı olacaktır.

## Sonuç (3 tekrar; doğruluk % / ortanca ms / en kötü ms / tepe bellek MB)

| Belge seti | Önce: iyileştirme yok | Sonra: otomatik |
|---|---|---|
| eski / orta | 89 / 496 / 554 / 149 | **92** / 1415 / 1808 / 213 |
| eski / zor | 75 / 497 / 541 / 148 | **86** / 1416 / 1765 / 206 |
| temiz | 100 / 515 / 605 / 145 | 100 / 1326 / 1437 / 195 |
| orta | 92 / 495 / 552 / 149 | **94** / 1368 / 1803 / 204 |
| zor | 83 / 475 / 535 / 142 | **89** / 1329 / 1741 / 201 |
| perspektif | 94 / 508 / 567 / 151 | 94 / 1450 / 1777 / 204 |
| soluk termal | 94 / 514 / 563 / 148 | **97** / 1470 / 1869 / 201 |
| yan dönmüş | 0 / 965 / 1179 / 150 | **97** / 3815 / 4059 / 229 |

Başarısız çalıştırma: hiçbir sette yok.

## Yöntem karşılaştırması ve seçim

- `yok`: orijinal görüntü. En hızlı; bozuk ve yan çekilmiş fotoğrafta zayıf.
- `temel`: EXIF döndürme, gri ton, normalleştirme. Hızlı; orta koşulda kazanç küçük.
- `tam`: kâğıt sınırı + perspektif düzeltme + kırpma, eğiklik (±8°), gölge azaltma, büyütme, gürültü temizleme,
  düşük kontrastta CLAHE. Zor koşulda en iyi tek yöntem; temiz belgede bazen gereksiz.
- `otomatik` (varsayılan): orijinal, `temel` ve `tam` okunur; motor güveni en yüksek olan seçilir. Güven 60'ın altındaysa
  90/270/180° döndürülmüş hâli de denenir. 3200 px'ten uzun fişler bindirmeli dilimlenip birleştirilir.
- Finansal çapraz kontrol puanını seçime katmak (ağırlık 12) zor sette %75'e düşürdüğü için kapalı tutuldu
  (`OCR_SCORE_WEIGHT=0`).

**Bedel:** otomatik yöntem belge başına yaklaşık 3 kat süre (~1,4 sn; yan dönmüş ~3,8 sn) ve ~+55 MB tepe bellek
(~205–230 MB) kullanır. API servisinin 768 MB sınırı içinde, eşzamanlılık 1 iken kabul edilebilir. Kaynak sıkışırsa
`OCR_CANDIDATES` ile aday sayısı azaltılabilir veya ayrı okuma servisine (`OCR_MODE=worker`) geçilebilir; bkz.
`docs/paket-09/OCR-KAYNAK.md`.

## Belge türlerine göre ek okuma (Paket 09.4)

| Kaynak | Yol | Süre / tepe bellek (sentetik, derlenmiş) |
|---|---|---|
| Metin içeren PDF | Doğrudan metin çıkarma (OCR yok) | ~150 ms / ~114 MB |
| Taranmış PDF (1 sayfa) | Sayfa 2000 px'e çizilir → OCR | ~1,6 sn / ~244 MB |
| HEIC (iPhone) | JPEG'e dönüştürme → OCR | ~1,5 sn / ~237 MB |
| JPEG fotoğraf | otomatik | ~1,4 sn / ~184 MB |
| e-Fatura XML/ZIP | Mevcut aktarım; finansal alanlarda öncelikli | OCR yok |

Orijinal belge her zaman değiştirilmeden saklanır; iyileştirilmiş görüntü yalnız okuma için bellekte oluşturulur
(test merkezinde ekrana gönderilir, kaydedilmez).
