# Sunucu dışı yedek — ilk denemede 501 hatası incelemesi

Tarih: 2026-12-16. Kaynak: canlı sunucuda salt okunur günlük incelemesi (journalctl, rclone sürümü ve ayarın sır içermeyen alanları). Sunucuda hiçbir ayar değiştirilmedi, R2'ye deneme yazılmadı.

## Bulgu
- 12 Aralık'tan bu yana **her** gece yedeğinde, hem `.dump.age` hem `.sha256` yüklemesinde ilk istek `Failed to copy: NotImplemented: Not Implemented status code: 501` (istek kimliği boş) ile dönüyor; rclone kendi iç yeniden denemesinde ("Attempt 2/3") başarılı oluyor. Ardından `rclone check` iki dosyayı da doğruluyor.
- Sunucudaki rclone **v1.60.1-DEV** (Ubuntu paketi, 2022). Uzak ayar: `type=s3`, `provider=Cloudflare`, `acl=private`, `no_check_bucket=true`, uç nokta r2.cloudflarestorage.com.
- Hata her seferinde ilk istekte, ikinci istekte hiç oluşmuyor; ağ kesintisi veya kimlik hatası belirtisi yok (o durumda 403/zaman aşımı beklenirdi).

## Değerlendirme
- Cloudflare R2, S3 API'sinin bazı uç/başlık birleşimlerini uygulamaz ve bunlara 501 döner. Eski rclone sürümü, ilk yüklemede R2'nin desteklemediği bir istek biçimi (ör. nesne kilidi/ACL başlığı ya da `--immutable` için yapılan ön kontrol) gönderiyor; yeniden denemede farklı yoldan gidip başarılı oluyor olabilir. Kesin istek biçimi ancak başlık dökümüyle görülebilir.
- **Veri riski yok:** dosyalar her gece eksiksiz yükleniyor ve karşı taraftan özetle doğrulanıyor. Ancak hata türü "geçici" sayıldığı sürece gerçek bir arıza ile ayırt edilemiyor; Paket 06'daki yeniden deneme + bayt bayt doğrulama + yöneticiye bildirim bu yüzden eklendi.

## Öneri (kullanıcı onayı gerektirir; sunucuda değişiklik ve R2'ye yazma içerir)
1. **Tanı (5 dk):** R2'de ayrı bir deneme klasörüne küçük bir dosyayı `rclone copy -vv --dump headers` ile yükleyip 501 dönen isteğin yöntemini/başlığını görmek. Gerçek yedeklere dokunmaz; deneme dosyası sonra silinir.
2. **Kalıcı çözüm:** rclone'u resmî güncel sürüme yükseltmek (rclone.org'un imzalı .deb paketi; Ubuntu paketi yerine). Yükseltmeden sonra bir gece yedeği ve geri yükleme doğrulaması izlenir. Geri dönüş: Ubuntu paketine dönmek.
3. Değişmeyenler: şifreleme alıcıları (sahip + `restore-test.key`), sahip özel anahtarı (yalnız kullanıcının PC'sinde), R2 kovası ve rclone.conf içindeki anahtarlar, SECRETS_KEY kurtarma kopyası.

## Sonuç ve çözüm (2026-12-16, kullanıcı onayıyla)
- İzole önekte (`tani-501-…`) üç deneme: HEAD 404 → PUT **200** → `HEAD …?versionId=…` → **501**. Dosya ilk denemede yazılıyor; R2 sürüm kimlikli HEAD isteğini desteklemiyor, rclone 1.60.1 bunu kopya hatası sayıyordu. Veri riski yoktu.
- Resmî rclone v1.76.1 (SHA256SUMS doğrulandı) `/opt/rclone-v1.76.1` altına kuruldu; aynı testte PUT 200 → HEAD 200, 501 yok. `check --download` farksız, indirilen dosyaların sha256'sı aynı, son gerçek yedek geçici veritabanına geri yüklendi (dengesiz 0, çakışma 0).
- Yalnız finans yedek ayarı (`backup.env` PATH) yeni sürümü kullanır; sistem rclone'u ve Holy Cup (pgbackrest) değişmedi. Test öneki silindi; `prod/` ve `anahtar/` korunuyor. Geri dönüş: DEPLOYMENT §9.6.1.
