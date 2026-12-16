# Paket 04 eksik denetimi (2026-12-16, canlı sürüm 6fc1bc2)

Kaynak: kullanıcının 2026-12-16 13:51 TSİ Paket 04 mesajı (başlık "Şube Paneli, OCR ve Merkez Onay Sistemi", 10 ek madde,
SMTP/VAPID). "Önceki Paket 04 talimatı" olarak ayrı bir metin depoda veya proje geçmişinde bulunamadı; denetim bu
kapsama göre yapıldı. Durumlar: **Tamamlandı**, **Kısmen**, **Eksik**, **Gerçek veri testi gerekiyor**.

| # | Özellik | Durum | Kanıt (kod / test) | Eksik veya not | Paket 05'te |
|---|---|---|---|---|---|
| A | Şube paneli (`/sube`, telefon öncelikli) | Tamamlandı · Gerçek veri testi gerekiyor | `app/sube/page.tsx`, e2e `sube-paneli.spec.ts` | Şube personeli günlük satış (nakit/kart) giremiyor; yalnız Z ve kart toplamı bilgi amaçlı | 6: gün sonu satış girişi + merkez onayı |
| B | Merkez onay sistemi | Tamamlandı | `branch-center.controller.ts`, `sube.test.ts` | — | — |
| C | OCR | Kısmen | `ocr.service.ts`, `core/branch.ts extractFields` | Yalnız tür, tarih, toplam, belge no, VKN. Firma adı, satırlar, miktar/fiyat, iskonto, KDV, ödeme yöntemi, kategori, cari eşleştirme, taslak, alan güveni, düzeltme ekranı yok | 2 |
| 1 | Vardiya açılış ve kasa devri | Tamamlandı · Gerçek veri testi gerekiyor | `vardiya-ac`, `kasa-devret`, testler | Merkeze nakit teslimi (şube → merkez) yok | 6 |
| 2 | Personeller arası kasa teslim doğrulaması | Tamamlandı | `devir/:id/teslim-al`, kör sayım | — | — |
| 3 | Ayarlanabilir şube masraf onay limitleri | Tamamlandı | `sube-ayarlari`, `approvalDecision` | Kendiliğinden onay koşulları rapora yazılacak | 6 (rapor) |
| 4 | Otomatik belge sınıflandırma | Kısmen · Gerçek veri testi gerekiyor | `classifyDocument` (anahtar kelime) | Gerçek fiş/fatura fotoğraflarıyla doğruluk ölçülmedi | 2 (ölçüm altyapısı) |
| 5 | Şube operasyon performans ekranı | Tamamlandı · Gerçek veri testi gerekiyor | `/sube-performansi` | Ay içi eğilim yok | — |
| 6 | Şubeye özel güvenli QR giriş | Tamamlandı | özetli belirteç, süre, iptal, QR zorunlu | — | — |
| 7 | OCR işlem maliyeti ve kullanım takibi | Tamamlandı | `ocr_job` süre/sayfa/maliyet, aylık sınır | Bellek/eşzamanlılık sınırı yok | 3 |
| 8 | Şube bazlı çalışma ve kapanış saatleri | Kısmen | `branch_hours`, gece yarısı kapanışı | Resmî tatil / özel gün istisnası yok | — (beklemede) |
| 9 | Personel cebinden masraf geri ödemesi | Tamamlandı | `iade-ode`, kısmi ödeme | Maaştan mahsup yok (bilerek) | — |
| 10 | Eksik ve mükerrer belge tespiti | Kısmen | aynı dosya reddi (SHA-256), eksik listesi | "Benzer belge" OCR'a bağlı; canlıda OCR kapalı olduğundan yalnız aynı dosya yakalanır | 2 |
| D | SMTP / VAPID yönetim ekranı | Tamamlandı · Gerçek veri testi gerekiyor | `baglanti-ayarlari`, şifreli sır | Gerçek SMTP sunucusuyla gönderim denenmedi | 8 (test ekranı, geçmiş) |
| E | Bildirim geçmişi, başarısız gönderim, yeniden deneme, tercih | Eksik | teslim kuyruğu var, ekran yok | — | 8 |
| F | Geri dönüş uyumluluğu (şube rolü) | Kısmen | DEPLOYMENT.md §9.3 | 2bd07df'e dönüşte şube personeli varsa Kullanıcılar listesi ve giriş 500 | 7 |
| G | PWA uyumu | Tamamlandı | servis çalışanı önbelleksiz, manifest | Şube paneli için "ana ekrana ekle" yönlendirmesi yok | 9 |

## Paket 05 sonrası ek bulgu ve durum (2026-12-16)
- **Hata (Paket 04, canlıda):** şube gün sonunda kasa sayımı satışlar deftere yazılmadan kaydediliyordu; günün nakit satışı sahte "kasa sayım farkı" kaydı oluyordu (test `sube.test.ts` bu davranışı bekliyordu). Paket 05/6'da düzeltildi (FINANCIAL_RULES §4w). Canlıda şube kullanımı başlamadan yayınlanması önerilir.
- Madde 1 (merkeze nakit teslimi), 3 (kendiliğinden onay koşulları raporu), E (bildirim geçmişi/tercih), F (geri dönüş), G (ana ekrana ekle) Paket 05'te tamamlandı. Madde 10'daki "benzer belge" ve tüm OCR maddeleri gerçek fiş fotoğrafıyla test gerektirir.
