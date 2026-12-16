# Sunucu bellek analizi (salt okunur, 2026-12-16)

Sunucu: finans.dijitai.tr (VMware sanal makine, 5 vCPU Xeon Gold 6138, 10 GB tanımlı bellek).
Yöntem: tek SSH bağlantısı, yalnız okuma. Hiçbir ayar, servis, dosya veya önbellek değiştirilmedi.

## Sonuç
10 GB'ın yaklaşık **6,3 GB'ını VMware bellek balonu** tutuyor. Kanıt:
- `vmware-toolbox-cmd stat balloon`: 6466 MB
- `/sys/kernel/debug/vmmemctl`: target 1.654.820, current 1.655.296 sayfa (4 KiB) = 6466 MiB
- Bellek kalemleri toplamından açıklanamayan kısım 6588 MB; 6466 MB'ı balon, ~122 MB çekirdek (vmalloc, percpu, kod).
- Balon geçmişi: inflate 25.201.188 / deflate 23.545.892 sayfa (sürekli şişip iniyor: ana makinede bellek baskısı veya fazla satış belirtisi).
- `stat swap` = 984 MB: ana makine bu VM belleğinin bir kısmını kendi diskine taşımış.

## Kalemler (MB)
| Kalem | Değer |
|---|---:|
| MemTotal | 9944 |
| MemFree | 1075 |
| MemAvailable | 2467 |
| AnonPages (uygulama belleği) | 412 |
| Cached / Buffers / Shmem | 1381 / 163 / 61 |
| Slab (geri alınabilir / alınamaz) | 310 (223 / 87) |
| KernelStack / PageTables / Vmalloc / Percpu | 6 / 14 / 25 / 5 |
| VMware balonu | 6466 |
| Swap (toplam / kullanılan) | 1922 / 0,25 |

## Uygulamalar (cgroup)
| Servis | Kullanım | Sınır |
|---|---:|---:|
| dijitai-finans-api | 194 MB | 768 MB |
| dijitai-finans-web | 43 MB | 512 MB |
| postgresql@16-main | 103 MB (tepe 115) | yok |
| nginx | 8,5 MB | yok |
| Diğer: fail2ban 35, journald 40, fwupd 32, multipathd 22 | | |

PostgreSQL: shared_buffers 128MB, work_mem 4MB, effective_cache_size 4GB (gerçek kullanılabilir bellekten yüksek; bilgi, değiştirilmedi), max_connections 100, aktif 6, veritabanı 34 MB.

## Dikkat
- Sunucuda başka ürüne ait servisler de var: `holycup-master-web` (39 MB), `holycup-master-worker` (24 MB) ve ayrı `postgresql@16-master` kümesi. DEPLOYMENT.md'deki "bağımsız sunucu" varsayımıyla çelişiyor; dokunulmadı, karar kullanıcıda.
- fwupd, ModemManager, udisks2, multipathd sunucuda genelde gereksiz (~70 MB). Değiştirilmedi.

## Öneri (karar kullanıcıda)
- Sağlayıcıdan bu VM için 10 GB bellek rezervasyonu veya balonun kapatılması; host swap (984 MB) sorulmalı.
- Konuk sistemde balon modülünü kaldırmak çözüm değil (ana makine belleği diske taşır, sistem yavaşlar).
- OCR planı: ek kullanılabilir bellek ~2,4 GB ve balon şiştikçe azalabilir. OCR ayrı bellek sınırı ve tek tek işleyen kuyrukla çalışmalı (bkz. OCR ölçümü, PROGRESS.md Paket 05).

## OCR bellek ölçümü (izole ortam, 2026-12-16)
Yerel tesseract.js 7 + Türkçe veri, her belge için yeni okuyucu. Sentetik fiş görüntüleri; ölçü süreç tepe RSS (başlangıç ~42 MB).

| Görüntü | 1 belge | 2 eşzamanlı | 3 eşzamanlı |
|---|---|---|---|
| 760×1010 | 134 MB · 0,7 sn | 202 MB · 0,8 sn | 258 MB · 0,8 sn |
| 1600×2128 | 158 MB · 0,9 sn | 244 MB · 1,3 sn | 319 MB · 1,4 sn |
| 3000×3990 | 222 MB · 1,6 sn | 375 MB · 2,0 sn | 519 MB · 2,5 sn |
| 3104×4068 gürültülü "fotoğraf" | 227 MB · 2,0 sn | 387 MB · 2,3 sn | 528 MB · 2,5 sn |

Sonuç: tek belge ek yükü ~90–185 MB, her ek eşzamanlı belge ~+80–160 MB. Süreler bu konteynerin işlemcisiyle; gerçek fotoğraflarda daha uzun olabilir.

## Uygulanan kontroller (Paket 05)
- Okuma API sürecinde değil, ayrı Node sürecinde (çökme veya bellek taşması API'yi etkilemez).
- `OCR_CONCURRENCY=1`: aynı anda bir belge; fazlası sırada bekler.
- `OCR_TIMEOUT_MS=60000`: süre dolarsa süreç sonlandırılır.
- `OCR_MAX_RSS_MB=400`: okuma süreci bunu aşarsa sonlandırılır.
- `OCR_MIN_FREE_MB=700`: sunucuda MemAvailable bunun altındaysa okuma 2 dakika ertelenir (deneme sayılmaz).
- `OCR_MAX_PIXELS=16000000`: daha büyük görüntü okunmaz. Tarayıcı yüklemeden önce fotoğrafı uzun kenar 2000 px'e küçültür (~3 MP).
- Okuma kesin başarısızsa taslak "elle doldurulacak" durumuna geçer; personel bekletilmez.
- Önerilen canlı açılış: önce `OCR_ENABLED=on` yalnız pilot şube için; API servis sınırı (MemoryMax 768 MB) okuma süreçlerini de kapsar: 200 MB API + 400 MB okuma tavanı sınır içinde kalır.
