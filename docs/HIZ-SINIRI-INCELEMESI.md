# Açık uçlarda hız sınırı — yeniden başlatma incelemesi ve öneri (Paket 10.2 / D)

Tarih: 21.12.2026. Kapsam: giriş, PIN, davet, cihaz eşleştirme ve kart işlemleri. Bu belge **inceleme ve öneridir**;
kimlik doğrulama sistemi değiştirilmedi, yeni altyapı kurulmadı. `docs/GUVENLIK-ACIK-UCLAR.md` güvenlik matrisi geçerlidir.

## 1. Bugünkü katmanlar

| Katman | Nerede tutulur | API yeniden başlarsa | Paylaşılan şube internetinde (tek IP) |
|---|---|---|---|
| Nginx `finans_giris` (yalnız `POST /api/auth/giris`, IP başına 10/dk, ani 5) | Nginx belleği | **Korunur** (Nginx ayrı süreç) | Aynı şubedeki herkes aynı kovayı paylaşır: vardiya değişiminde 15'ten fazla parola girişi aynı dakikada 429 alabilir |
| Nginx `finans_api` (tüm `/api/`, IP başına 20/sn, ani 40) | Nginx belleği | Korunur | Normal kullanımda sorun yok |
| Parola girişi: e-posta + IP başına 5 hatalı deneme → 5 dk | API süreç belleği (`AuthService.attempts`) | **Sıfırlanır** | Yalnız o e-posta kilitlenir; aynı IP'deki başka kullanıcı etkilenmez |
| Kart + PIN: kart veya kişi başına 10 dk içinde 5 hata → 15 dk kilit; cihaz başına 15 hata → cihaz kilidi | **Veritabanı** (`login_event` VERIFY_FAIL, `staff_login_card.lockedUntil`, `branch_device.lockedUntil`) | **Korunur** | Kişi ve cihaz bazında; IP'ye bağlı değil |
| Kart/PIN, geçiş anahtarı, eşleştirme uçlarında IP başına 120/dk; cihaz başına 30–60/dk | API süreç belleği (`QuickLoginService.hits`) | Sıfırlanır | 120/dk geniş; şube trafiği için yeterli |
| Davet bağlantısı (görüntüle/kabul): IP başına 30/dk | API süreç belleği (`linkHits`) | Sıfırlanır | Tek kişi kullanır; sorun yok |
| Ek doğrulama (kart oturumunda yönetici): oturum başına 5 hata → 5 dk | API süreç belleği (`stepUpTries`) | Sıfırlanır | Oturum bazında |
| Mobil personel (konum, mola, görev): kullanıcı/cihaz başına 20–40/dk | API süreç belleği | Sıfırlanır | Kullanıcı bazında |

## 2. Ölçülen davranış (yerel, 21.12.2026)

Aynı e-postayla 7 hatalı parola denemesi, API yeniden başlatılıp 7 deneme daha, sonra aynı IP'den başka bir kullanıcı:

```
önce:   401,401,401,401,401,429,429
sonra:  401,401,401,401,401,429,429   ← yeniden başlatma sayacı sıfırladı (5 yeni deneme)
aynı IP, başka kullanıcı doğru parola: 200   ← paylaşılan IP diğer kullanıcıyı engellemiyor
```

## 3. Risk değerlendirmesi

- **Parola tahmini:** Her yeniden başlatma bir kişiye 5 yeni deneme kazandırır. Saldırgan API'yi kendisi yeniden başlatamaz;
  yeniden başlatma yalnız yayın, çökme veya sunucu bakımıyla olur (günde birkaç kez değil). Nginx 10/dk sınırı yeniden
  başlatmadan etkilenmez. Pratik risk **düşük**, ama sınırın sürece bağlı olması ilkesel bir zayıflıktır.
- **PIN tahmini (4–6 hane, en hassas yüzey):** Sayaç zaten veritabanında; yeniden başlatma etkisiz. **Risk yok.**
- **Davet ve eşleştirme belirteçleri:** 256 bit rastgele (`randomBytes(32)`), tek kullanımlık, süreli. Tahmin edilemez; hız sınırı
  burada ek önlemdir. **Risk yok.**
- **Paylaşılan şube interneti:** Uygulama içi sayaçlar kişi/kart/cihaz bazlı olduğundan bir kişinin hatası diğerlerini
  engellemez. Tek gerçek darboğaz Nginx `finans_giris` bölgesidir (IP başına 10/dk + 5).
- **Çok süreçli çalışma:** Bugün tek API süreci var. İleride ikinci süreç açılırsa bellek sayaçları süreç sayısıyla çarpılır.

## 4. Öneri (yeni altyapı gerektirmez)

Redis veya ayrı bir hizmet **önerilmiyor**; mevcut PostgreSQL ve mevcut `login_event` kaydı yeterli.

**Adım 1 — Parola hatası sayacını veritabanından oku (en küçük değişiklik).**
`AuthService.login` bilinen bir hesap için zaten `LOGIN_FAIL / PASSWORD_WRONG` olayını `login_event` tablosuna yazıyor.
Kilit kararı bu olaylardan verilir: son 5 dakikada hesap başına ≥ 5 hata → 429. Bellekteki sayaç yalnız var olmayan
e-postalar için kalır (bu hesaplar için kilitlenecek bir şey yoktur; Nginx sınırı da var). Kimlik doğrulama akışı,
parola özeti ve oturum yapısı değişmez. Kart/PIN tarafında kullanılan yöntemin aynısıdır.
- Paylaşılan IP adilliği: anahtar IP değil hesap olur; bir kişinin hatası şubedeki diğer kişileri etkilemez.
- Hesap kilitleme kötüye kullanımına karşı: kilit kısa (5 dk) kalır, kalıcı kilit yok; merkez yöneticisi Giriş hareketleri
  ekranında görür (mevcut).
- Ek tablo ve ek dizin yok: `login_event` üzerinde `le_user_idx (tenantId, userId, at)` dizini zaten var.

**Adım 2 — Nginx giriş bölgesini şube internetine göre genişlet.**
`finans_giris` 10/dk + 5 → 30/dk + 20. Uygulama içi hesap sayacı asıl korumayı yaptığı için Nginx sınırı yalnız kaba
taşkın koruması olur. Değişiklik yalnız `deploy/nginx/finans.dijitai.tr.conf` içindedir ve `nginx -t && reload` ile geri
alınabilir. Pilot şubede vardiya değişimindeki giriş sayısı ölçülmeden değer kesinleştirilmemeli.

**Adım 3 — (isteğe bağlı, ikinci API süreci açılırsa) genel sayaç tablosu.**
`rate_counter(key_hash, window_start, n)` tablosu, `INSERT … ON CONFLICT DO UPDATE SET n = n + 1 RETURNING n` ile
pencere başına atomik sayım; anahtar SHA-256 özetiyle saklanır (e-posta/IP düz yazılmaz); eski pencereler saatlik silinir.
Bellek sayaçlarının (davet, eşleştirme, mobil) yerine geçer. Bugün tek süreç olduğu için gerekli değil; açılırsa önce
ayrıntılı teknik plan sunulacaktır.

## 5. Bu pakette yapılmayanlar

- Kimlik doğrulama kodu ve Nginx ayarı değiştirilmedi (öneriler onay bekliyor).
- Yeni tablo, Redis veya ayrı hizmet eklenmedi.
- Güvenlik matrisi (`docs/GUVENLIK-ACIK-UCLAR.md`) ve uç taraması testleri olduğu gibi geçiyor.
