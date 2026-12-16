# Devir notu (HANDOVER)

Son güncelleme: 2026-12-16 — Paket 03 sürüyor.

## Durum
- Canlı: 0e8750f (2026-12-16 09:01 TSİ). Yayın adayı: f843ff5. Paket 03 commit'leri bunun üstünde, aynı dalda: `claude/project-thread-ju701c`.
- Canlıya yayın kullanıcının yazılı onayı ("yeni sürümü yayınla") olmadan yapılmaz. Paket 03 isteği açıkça yayın yapılmamasını söylüyor.
- Yayında olmayan yeni migration'lar: 20261217050000_journal_party_document, 20261217070000_expense_card_details, 20261217090000_control_setting (ve f843ff5'in 20261217010000, 20261217030000).

## Paket 03 ilerleme
| Madde | Durum |
|---|---|
| 1 Finansal doğruluk | Tamam (5f7da24) |
| 2 Cari hesaplar | Tamam (1d2ba0a) |
| 3 Masraf kartları | Tamam (fe4f5dc) |
| 4 Akıllı fatura analizi | Tamam (9812434) |
| 5 Bildirim merkezi | Sürüyor |
| 6 Personel ve SGK | Başlanmadı |
| 7 Kasa defteri ve hızlı işlem | Başlanmadı |
| 8 Banka ve POS | Başlanmadı |
| 9 İrsaliye ve mal kabulü | Başlanmadı |
| 10 Tasarım kontrolleri | Her pakette 1440/360 görsel kontrol; 390/768 son turda |
| 11 Gerçek kullanıma hazırlık | Başlanmadı |

## Yerel çalışma
- PG: `sudo pg_ctlcluster 16 main start`. API ortamı: `cd apps/api && set -a && . ./.env && set +a`.
- Migration'lar elle yazılır; `prisma migrate dev` kullanılmaz (bileşik FK'leri siler). Uygulama: `pnpm exec prisma migrate deploy && pnpm exec prisma generate`.
- Testler: `pnpm --filter @dijitai-finans/core test`, `cd apps/api && pnpm test`, e2e `CHROME_PATH=/opt/pw-browsers/chromium pnpm exec playwright test --trace off` (web derlenip 3000'de çalışırken).
- Web derlemesinde `NODE_ENV` ortamdan gelmemeli (`env -u NODE_ENV pnpm build`).

## Bekleyen dış bağımlılıklar
- E-posta (SMTP) ve telefon bildirimi (VAPID anahtarı) sunucu ayarı; tanımlanana kadar bildirim yalnız uygulama içi.
- Depo Operasyon entegrasyonu: yalnız sözleşme; doğrudan veritabanı bağlantısı yok.
- Gerçek banka/POS ekstresi örnekleri, Luca/Genresman örnekleri.
