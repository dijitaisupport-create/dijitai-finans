# Oturumsuz erişime açık uçlar — güvenlik matrisi (Paket 10.1)

Kaynak: uygulamanın kendi yönlendiricisi (`test/paket10-uc-taramasi.test.ts` listeyi her test çalışmasında yeniden okur;
listede olmayan yeni bir açık uç testi düşürür). Tarih: 2026-12-19, dal `claude/paket-10-1-dayaniklilik`.

Ortak noktalar:
- Hız sınırları uygulama sürecinin belleğindedir (tek API süreci). Süreç yeniden başlayınca sayaçlar sıfırlanır. Nginx
  katmanında ayrıca istek sınırı yoktur. Bu, açık riskler listesindedir.
- `QUICK_LOGIN_IP_PER_MIN` varsayılanı IP başına dakikada 120 istektir.
- Kart, PIN, etkinleştirme kodu, cihaz sırrı, davet ve şube bağlantısı belirteçleri veritabanında yalnız özet (sha256
  veya scrypt) olarak tutulur. Yanıtlarda ve kayıtlarda bulunmadıkları testlerle doğrulanır
  (`paket09-kart.test.ts`, "Paket 10.1: kart ve cihaz doğrulama uçları sır açığa çıkarmaz").
- Geçersiz girdilerde hiçbir açık uç 5xx vermez. Hata gövdeleri iç ayrıntı (SQL, yığın izi, dosya yolu), sır alanı
  veya müşteri kimliği içermez (`paket101-izolasyon.test.ts`, "19 açık uç").

| # | Uç | Amaç | Neden açık | Kimlik / işlem doğrulama | Hız sınırı | Tekrar kullanım koruması | Erişebildiği veri |
|---|---|---|---|---|---|---|---|
| 1 | `GET /api/saglik` | Canlılık denetimi (nginx, izleme) | İzleme oturumsuz çalışır | Yok; yalnız `SELECT 1` | Yok | Gerekmez | Yalnız `status` ve sunucu saati |
| 2 | `POST /api/auth/giris` | E-posta + parola ile giriş | Oturum açmanın kendisi | scrypt parola özeti; şube bağlantısı ve cihaz çerezi isteğe bağlı | E-posta+IP başına 5 hatalı deneme → 5 dk kilit | Oturum belirteci her girişte yeni | Kendi kullanıcı özeti ve yönlendirme yolu |
| 3 | `GET /api/auth/cihaz` | Tarayıcı yetkili şube cihazı mı? | Giriş ekranından önce sorulur | Cihaz çerezi (sırrın özeti eşleşmeli) | IP/dk 120 | Gerekmez (salt okuma) | Yalnız şube adı ve cihaz etiketi |
| 4 | `POST /api/auth/cihaz/eslestir` | Tableti şubeye eşleştirme | Cihazda henüz oturum yok | Merkezin ürettiği tek kullanımlık, 15 dk geçerli belirteç + cihazda üretilen ECDSA P-256 açık anahtarı | IP/dk 120 | Belirteç bir kez kullanılır | Şube adı, cihaz etiketi; httpOnly cihaz çerezi |
| 5 | `POST /api/auth/cihaz/birak` | Tarayıcıdaki cihaz yetkisini bırakma | Kilitli/oturumsuz cihazda da çalışmalı | Yalnız bu tarayıcının çerezlerini siler; sunucu kaydına dokunmaz | Gerekmez | Gerekmez | Yok |
| 6 | `POST /api/auth/cikis` | Oturumu kapatma | Süresi dolmuş oturumla da çağrılabilmeli | Yalnız gelen oturum çerezini geçersiz kılar | Gerekmez | Gerekmez | Yok |
| 7 | `POST /api/auth/kart/okut` | Ortak tablette kart okutma | Kişi henüz tanınmadı | Yetkili cihaz çerezi + cihaz anahtarıyla imzalı 60 sn'lik tek kullanımlık sınama; kart içeriği yalnız POST gövdesinde | IP/dk 120, cihaz/dk 30 | Sınama (nonce) bir kez kullanılır; okutma isteği 3 dk geçerli | Maskeli kart no (`•••• ABCD`), mod, şube adı |
| 8 | `POST /api/auth/kart/dogrula` | PIN (veya ilk etkinleştirme) doğrulama | Okutmanın devamı | Tek kullanımlık okutma isteği + PIN (scrypt) | IP/dk 120, cihaz/dk 30; kart başına 5 hata → 15 dk kilit; cihaz başına 15 hata → 15 dk kilit | İstek bir kez tamamlanır; eşzamanlı ikinci doğrulama sıraya girer ve reddedilir | Kendi kullanıcı özeti, vardiya bilgisi |
| 9 | `POST /api/auth/kart/vazgec` | Bekleyen okutmayı iptal | Okutma ekranından çıkış | İstek kimliği + aynı cihaz çerezi | IP/dk 120 | İptal edilen istek kullanılamaz | Yok |
| 10 | `POST /api/auth/kart/anahtar` | Kişisel telefonda kart + geçiş anahtarı başlangıcı | Oturum yok | Kart içeriği; WebAuthn sınaması üretir | IP/dk 120 | Sınama tek kullanımlık, kısa ömürlü | WebAuthn seçenekleri (sınama, izinli kimlik kimlikleri) |
| 11 | `POST /api/auth/kart/anahtar/giris` | Kart + geçiş anahtarı ile giriş | Oturum yok | WebAuthn imzası (aynı hesaba bağlı anahtar) | IP/dk 120 | Sınama bir kez; imza sayacı | Kendi kullanıcı özeti |
| 12 | `POST /api/auth/gecis-anahtari/secenekler` | Geçiş anahtarıyla giriş başlangıcı | Oturum yok | Yok; yalnız sınama üretir | IP/dk 120 | Sınama tek kullanımlık | WebAuthn sınaması (hesap bilgisi yok) |
| 13 | `POST /api/auth/gecis-anahtari/giris` | Geçiş anahtarıyla giriş | Oturum yok | WebAuthn imzası | IP/dk 120 | Sınama bir kez | Kendi kullanıcı özeti |
| 14 | `GET /api/auth/sube-baglantisi/:token` | Şube QR bağlantısını gösterme | Giriş ekranı açılmadan | Belirteç özeti eşleşmeli, süresi ve iptali denetlenir | IP/dk 30 | Bağlantı salt okunur | Yalnız şube adı |
| 15 | `GET /api/auth/davet/:token` | Davet bağlantısının geçerliliği | Hesap henüz etkin değil | Belirteç özeti; kullanılmış/iptal/süresi dolmuş reddedilir | IP/dk 30 | Salt okuma | Yalnız davet edilen kişinin adı |
| 16 | `POST /api/auth/davet/:token` | Davetle parola belirleme | Hesap henüz etkin değil | Belirteç özeti + parola kuralı | IP/dk 30 | Davet bir kez kullanılır (`usedAt` koşullu güncelleme) | Yok (yalnız sonuç) |
| 17 | `POST /api/terminal/teslimat/kimlik` | Şube terminalinde teslim alan kişiyi tanıma | Terminal ortak cihazdır | Terminal cihaz çerezi + imzalı sınama + kart (QR/NFC) + PIN | IP/dk 120, terminal/dk 60, kart kilitleri | Sınama bir kez; doğrulama kimliği kısa ömürlü | Kişinin adı, teslim alma izni, şubenin açık teslimatları |
| 18 | `POST /api/terminal/teslimat/bul` | Sevk QR'ı ile teslimatı bulma | Aynı terminal akışı | Önceki adımın doğrulama kimliği + aynı cihaz | IP/dk 120 | Doğrulama kimliği süreli | Yalnız o şubenin teslimat özeti |
| 19 | `POST /api/terminal/teslimat/:id/kabul` | Teslimatı kabul etme (isteğe bağlı fotoğraf) | Aynı terminal akışı | Doğrulama kimliği + aynı cihaz + teslimatın şubesi | IP/dk 120 | Doğrulama kimliği kabulden sonra kapanır; aynı teslimat ikinci kez kabul edilmez | Kabul sonucu |

Ek not: `POST /api/auth/cihaz/sinama` ve `POST /api/terminal/sinama` da `@Public` işaretlidir, ancak geçerli cihaz çerezi
olmadan 401 döner. Bu yüzden oturumsuz taramada "açık" sayılmazlar. Sınama 60 sn geçerlidir ve tek kullanımlıktır.

Test kanıtları (2026-12-19):
- `paket10-uc-taramasi.test.ts`: oturumsuz tarama, 445 uç; listede olmayan açık uç yok.
- `paket101-izolasyon.test.ts`: 19 uç × 5 geçersiz gövde; 5xx yok, iç ayrıntı yok.
- `paket09-kart.test.ts`: sır sızmıyor; doğrulama isteği ve sınama tekrar kullanılamıyor.
