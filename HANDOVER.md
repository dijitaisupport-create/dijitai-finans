# Devir notu (HANDOVER)

Son güncelleme: 2026-12-16 — Paket 03 kabul edildi; 2bd07df kontrollü yayına hazırlanıyor (kullanıcı yazılı onayı 13:51 TSİ, kritik sorun yoksa).

## Durum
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
