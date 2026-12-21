# Kalıcı parola deneme sayacı — test raporu

Tarih: 2026-12-21. Dal `claude/parola-sayaci` (Paket 10.2 `9b1d961` üstüne). **Canlıda değil**, kendiliğinden yayınlanmaz.
Yeni migration yok, Redis veya yeni sunucu hizmeti yok, Nginx giriş sınırı değişmedi.

## Ne değişti

- Hatalı parolalar zaten `login_event` tablosuna (`LOGIN_FAIL` / `PASSWORD_WRONG`) yazılıyordu. Sayaç artık bu kayıtlardan
  **hesap bazında** okunur. API yeniden başlatılınca sıfırlanmaz.
- Sınır: 15 dakikada 10 hatalı parola (`PASSWORD_FAIL_LIMIT`, `PASSWORD_FAIL_WINDOW_MIN`). Sınıra ulaşan hesap için parola
  denenmez; "Çok fazla başarısız deneme. N dakika sonra tekrar deneyin." (429) döner ve `PASSWORD_LOCKED` hareketi
  yazılır (sayaca eklenmez, Giriş hareketlerinde "Çok fazla hatalı parola (geçici kilit)" görünür).
- Sayım, parola doğrulama ve hata kaydı hesap başına danışma kilidiyle (`pg_advisory_xact_lock`) tek işlemde yapılır.
  Aynı hesaba eşzamanlı denemeler sırayla işlenir; sınır aşılamaz. Farklı hesaplar birbirini beklemez.
- Var olan bellek katmanı (aynı e-posta + IP için 5 dakikada 5 hata) hızlı ilk fren olarak kaldı.

## Tanımlı davranış

| Durum | Davranış |
|---|---|
| Pencere | Son 15 dakika; ama hesabın son **başarılı girişinden** (her yöntem: parola, kart+PIN, NFC, QR, geçiş anahtarı) sonrası |
| Başarılı giriş | Pencereyi sıfırlar (önceki hatalar sayılmaz) |
| Kilit | Geçici. En eski hata pencereden çıkınca bir deneme hakkı açılır; kalıcı engel yok, yönetici işlemi gerekmez |
| Kilitliyken doğru parola | Reddedilir (429). Parola denenmez, doğru olup olmadığı açığa çıkmaz |
| Aynı şube interneti | Sayaç kişiye bağlı; bir kişinin hataları başka kişiyi engellemez |
| Bilinmeyen e-posta | Aynı metin ve kod (401, sonra 429); aynı süre (sahte parola karşılaştırması). Bunun sayacı bellekte tutulur, çünkü korunacak hesap yoktur |
| Kart, PIN, NFC, QR, geçiş anahtarı | Değişmedi; parola kilidi bu yollara uygulanmaz |

## Kötüye kullanım riski

E-posta adresini bilen biri, 15 dakikada 10 yanlış parola göndererek o kişinin **parola ile** girişini geçici olarak
kilitleyebilir. Etki sınırlı: kilit kendiliğinden kalkar, kart+PIN, NFC, QR ve geçiş anahtarı girişleri açık kalır, Nginx
sınırı (IP başına dakikada 10) saldırıyı yavaşlatır, her kilit denemesi Giriş hareketlerinde görünür. Sınırı 10 seçmenin
nedeni bu riski azaltmaktır (5 olsaydı kilitlemek daha kolay olurdu); tahmin gücü yine çok düşüktür (günde en çok ~960).
Gerekirse ileride: kilit sırasında merkez yöneticisine bildirim, ya da yalnız tanınmış cihazlara muafiyet.

## Testler (yerel, gerçek PostgreSQL)

`apps/api/test/parola-sayaci.test.ts` (sınır 5 ile çalıştırılır):

| Senaryo | Sonuç |
|---|---|
| 5 hata → API kapatılıp yeni süreç → doğru parola | 429, hata sayısı 5 (kalıcı), yanıtta belirteç/kimlik yok — **geçti** |
| Hatalar 16 dk geriye alınır → doğru parola | 200 (kilit geçici) — **geçti** |
| Aynı hesaba eşzamanlı 20 hatalı deneme | En çok 5 adet 401, kayıtlı hata tam 5 — **geçti** |
| Aynı IP'den başka kişi | 200 — **geçti** |
| 4 hata + başarılı giriş + 4 hata | Kilit yok, giriş 200 — **geçti** |
| Bilinen / bilinmeyen hesap | İlk yanıt aynı (durum, kod, metin); kilitte ikisi 429, aynı alanlar — **geçti** |

Regresyon: kart, PIN, NFC, QR, geçiş anahtarı, mobil ve güvenlik testleri (6 dosya, 68 test) geçti; tam API takımı ve
tip/lint denetimi teslim notunda.

## Nginx sınırı

Değişmedi. Pilot şubede vardiya değişiminde gerçek giriş yoğunluğu ölçülecek: Merkez › Giriş hareketleri ekranında
vardiya başlangıcından ±15 dakikadaki dakika başına en yüksek giriş sayısı ve Nginx günlüğündeki 429 (limit_req) sayısı.
Ölçümden sonra değer önerilecek.
