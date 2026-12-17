# Paket 09.14 — OCR kaynak yönetimi ve ayrı okuma servisi

> Bu belge hazırlıktır. **Sunucuda değişiklik yapılmadı, canlıda OCR açılmadı.** Ölçümler yerel ortamda sentetik
> belgelerle alındı; canlı sunucunun gerçek değerleri yayından önce yeniden ölçülmelidir.

## 1. Kodda uygulanan sınırlar (her iki kipte geçerli)

| Sınır | Değer (varsayılan) | Nerede |
|---|---|---|
| Sunucu genelinde eşzamanlı okuma | 1 (`OCR_CONCURRENCY`) | `ocr_control` tek satır kira (veritabanı); API süreçleri ve okuma servisi arasında ortak |
| Kuyruk | `ocr_job` tablosundaki `QUEUED` işler, en eskiden (`nextAttemptAt` sırası) | `OcrService.tick()` |
| Dosya boyutu | Görsel/PDF yükleme sınırı (`MAX_DOC_BYTES`) | yükleme |
| Görüntü çözünürlüğü | 16 MP (`OCR_MAX_PIXELS`); büyük görsel küçültülür | ön işleme |
| PDF sayfa | 5 (`OCR_MAX_PDF_PAGES`) | PDF okuma |
| Zaman aşımı | 60 sn (`OCR_TIMEOUT_MS`), alt süreç öldürülür | `ocr-runner` |
| Bellek | Alt süreç 400 MB (`OCR_MAX_RSS_MB`), boş bellek 700 MB altındaysa başlamaz (`OCR_MIN_FREE_MB`) | `ocr-runner` |
| Yeniden deneme | Kontrollü (deneme sayısı ve bekleme), sonra `FAILED` | `OcrService` |
| Başarısız işlem geçmişi | `ocr_job`: deneme sayısı, hata, süre ve tepe bellek (hata metnine belge içeriği yazılmaz) | `OcrService` |
| Kaynak bırakma | Her okuma ayrı alt süreçte; bitince süreç kapanır, bellek işletim sistemine döner | `ocr-runner` |
| Acil kapatma | Ayarlar › Belge Okuma ve OCR Test Merkezi › Acil durdurma (gerekçeli, denetim kaydı) | `ocr_control.stopped` |

## 2. Kip karşılaştırması

| | API içinde (`OCR_MODE=inline`, varsayılan) | Ayrı servis (`OCR_MODE=worker`) |
|---|---|---|
| Bellek tavanı | API ile ortak 768 MB (yerelde ölçülen API RSS ~375 MB + okuma alt süreci tepe ~205–245 MB ≈ 620 MB; pay ~150 MB) | API 768 MB + okuma servisi 512 MB, ayrı |
| API'ye etkisi | Okuma sırasında API'nin kullanabileceği bellek azalır; tavan aşılırsa okuma alt süreci öldürülür, API kalır | Okuma sorunları API'yi hiç etkilemez |
| CPU | API'nin %150 kotası içinde | Ayrı %100 kota, `Nice=10`, düşük disk önceliği |
| Kurulum | Ek iş yok | `dijitai-finans-ocr.service` kurulur, `api.env`'e `OCR_MODE=worker` |
| Boşta tüketim | 0 (alt süreç yalnız okumada) | ~90 MB (yerelde ölçüldü: Nest bağlamı + Prisma), 10 sn'de bir kuyruk bakar |
| Geri dönüş | — | Servisi durdur, `OCR_MODE=inline` |

Sunucu notu (Paket 08 denetimi): kullanılabilir bellek ~2.448 MB, sanallaştırma katmanının balonu ~6,5 GB'ı geri
alıyordu. Balon sürdükçe ayrı servis için 512 MB ayırmak mümkün görünse de bellek baskısı ölçülmeden açılmamalı.

**Öneri:** Pilotta okuma açılacaksa önce `inline` kipte, eşzamanlılık 1 ile; API bellek tepe değeri izlenir. API tepe
değeri 600 MB'ı aşarsa veya okuma hacmi günde ~200 belgeyi geçerse `worker` kipine geçilir.

## 3. Geçiş adımları (yalnız yayın onayıyla)

1. Sunucuda boş bellek ve balon durumu ölçülür (`free -m`, `/sys/fs/cgroup/.../memory.peak`).
2. `deploy/systemd/dijitai-finans-ocr.service` → `/etc/systemd/system/`, `systemctl daemon-reload`.
3. `/etc/dijitai-finans/api.env`: `OCR_MODE=worker` (OCR_ENABLED kararı ayrıdır).
4. `systemctl restart dijitai-finans-api && systemctl enable --now dijitai-finans-ocr`.
5. OCR Test Merkezi'nde tek belgeyle deneme; `journalctl -u dijitai-finans-ocr` (belge içeriği günlüğe yazılmaz).
6. Geri dönüş: `systemctl disable --now dijitai-finans-ocr`, `OCR_MODE=inline`, API yeniden başlatılır.
