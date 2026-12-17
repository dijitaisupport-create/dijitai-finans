# Belge Okuma ve OCR Test Merkezi — canlıda açılış kontrol listesi (Paket 09.21)

Durum (2026-12-17): canlı sürüm 5f3fbf4'te Test Merkezi yok. Paket 09 yayınlansa bile `OCR_LAB_ENABLED=off` ve `OCR_ENABLED=off`
varsayılanları ile gelir; bu liste tamamlanmadan ve kullanıcı ayrıca istemeden açılmaz. Canlı OCR işlem motoru (şube masrafı ve
gün sonu okuması) bu listeyle **açılmaz**; o ayrı karardır.

## 1. Kaynak kontrolleri (sunucuda ölçülmeden açılmaz)

| Kontrol | Gereken | Bilinen değer / kaynak |
|---|---|---|
| Kullanılabilir bellek | Okuma anında ≥ 700 MB boş (`OCR_MIN_FREE_MB`) | 2026-12-17 denetiminde 2.448 MB kullanılabilir; VMware balonu ~6,5 GB tutuyor (sağlayıcı rezervasyonu istenmeli) |
| API servis tavanı | 768 MB (`MemoryMax`); OCR alt süreci aynı cgroup'ta | `deploy/systemd`; tek okuma tepe ~205–245 MB (sentetik, `OCR-OLCUM.md`) |
| Eşzamanlılık | **1** (sunucu genelinde veritabanı kirası, `ocr_control`) | Değiştirilmez; ikinci istek kuyrukta bekler |
| Dosya sınırları | ≤ 10 MB, ≤ `OCR_MAX_PIXELS`, PDF ≤ 5 sayfa, süre ≤ `OCR_TIMEOUT_MS`, alt süreç ≤ `OCR_MAX_RSS_MB` (400 MB) | `ocr-runner`, `OCR-KAYNAK.md` |
| Disk | Geçici dosya yazılmaz (bellekte işlenir); günlük boyutu değişmez | — |
| Yük testi | Canlıda 1 sentetik belge, ardından 5 ardışık belge; API yanıt süresi ve bellek izlenir | Sistem durumu ekranı (kaynak geçmişi 5 dk) |
| Ayrı okuma servisi | Bellek baskısı görülürse `OCR_MODE=worker` + `dijitai-finans-ocr.service` | `OCR-KAYNAK.md`; kurulmadı |

## 2. Güvenlik ve gizlilik kontrolleri

- Erişim yalnız merkez yöneticisi rolü (sunucuda `@Roles('CENTER_ADMIN')`); finans çalışanı, patron ve şube 403 alır (API testi `ocr-test-merkezi.test.ts`).
- Test Merkezi finansal kayıt oluşturmaz: kasa hareketi, cari borç, masraf, fatura, stok, muhasebe kaydı sayıları okuma ve karşılaştırma öncesi/sonrası aynı (API testi). Kayıt servisleri modüle bağlı değildir.
- Belge geçici işlenir: dosya diske ve veritabanına yazılmaz; yanıtta iyileştirilmiş görüntü yalnız o oturuma döner.
- Karşılaştırmada okunan ve gerçek değerler **saklanmaz**; yalnız alan bazında doğru/yanlış/boş işaretleri ve süre/bellek saklanır. Belge içeriği ve alan değerleri günlüğe yazılmaz (gözden geçirme: `ocr-lab.controller.ts`, `ocr.service.ts`).
- Her karşılaştırmada belgenin kaynağı zorunludur: **Gerçek** veya **Sentetik**. Raporda ayrı bölümlerdir, birleştirilmez; gerçek doğruluk yalnız "Gerçek belgeler" bölümünden okunur.
- Harici veya ücretli OCR/AI hizmeti yok (Tesseract.js 7 + yerel Türkçe dil verisi).
- Acil durdurma ekrandadır; durdurulunca yeni okuma başlamaz, çalışan okuma süre sınırında biter.
- Yedekler: `ocr_test_run` tablosu yalnız sayısal sonuç içerir; yedek kapsamındadır, belge içeriği yoktur.

## 3. Açılış adımları (kullanıcı onayı ve yayın sonrası)

1. Paket 09 yayını ve yayın sonrası kontroller tamam (DEPLOYMENT §9.9).
2. Sunucuda boş bellek ve balon durumu ölçülür; §1 tablosu güncellenir.
3. `/etc/dijitai-finans/api.env` içine `OCR_LAB_ENABLED=on` (yalnız bu satır), API yeniden başlatılır. `OCR_ENABLED` değişmez.
4. Sentetik bir belgeyle tek okuma; Sistem durumu ekranında bellek ve süre kontrol edilir.
5. En az 20 gerçek belge (Z raporu, POS gün sonu, market fişi, fatura; farklı şubeler) "Gerçek belge" olarak karşılaştırılır.
6. Geri alma: `OCR_LAB_ENABLED=off` + yeniden başlatma veya ekrandaki acil durdurma.
