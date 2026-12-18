# Dijitai Pass NFC mimarisi (Paket 09.30)

Durum: **yalnız simülasyonla sınandı.** Gerçek NFC kart, okuyucu ve telefon ile doğrulama yapılmadı. Canlı kullanıma hazır DEĞİLDİR.

## İlke: UID kanıt değildir

Kartın sabit UID'si kopyalanabilir. Finans UID'yi tek başına kimlik kanıtı saymaz. Her okutmada kartın ürettiği
**imzalı ve sayaçlı** içerik doğrulanır, ardından kişi **PIN** girer (sahip olunan + bilinen).

## Hedef kart: NTAG 424 DNA (SUN/SDM)

- Kart her dokunuşta `UID + sayaç` içeriğini AES-128 ile şifreler ve CMAC imzası ekler (Secure Unique NFC).
- Anahtarlar kart başına türetilir, Finans sunucusunda saklanır; tarayıcıya ve okuyucuya verilmez.
- Sunucu: imzayı doğrular, sayacın **önceki değerden büyük** olduğunu atomik olarak denetler (tekrar oynatma reddi),
  kart durumunu (kişide, kayıp, kullanım dışı) ve okuyucu cihaz yetkisini kontrol eder.
- **Uygulanmadı:** NTAG 424 doğrulayıcısı ve kart kişiselleştirme. Kod bu yolu `NOT_READY` ile kapalı tutar.

## Şu anki simülasyon (yalnız geliştirme)

- `NFC_SIMULATOR=on` (üretimde açılamaz; yapılandırma reddeder). Kart içeriği `DJN1.<ref>.<sayaç>.<HMAC>`.
- Aynı doğrulama zinciri çalışır: biçim → imza → bilinen kart → sayaç (tekrar reddi) → kart durumu → kişiye atanmış mı → okuyucu yetkisi.
- Her deneme `nfc_read` tablosuna sonucuyla yazılır (ham içerik ve UID saklanmaz; yalnız özet).

## Akışlar

| İşlem | Nerede | Not |
|---|---|---|
| Kart envantere ekleme (DN-000001…) | Merkez › Hızlı giriş › Dijitai Pass | Numara kartta basılı değil |
| Okuyucu yetkisi | Yetkili cihazlar › "NFC okuyucu yap" | Yalnız eşleştirilmiş, etkin şube cihazı |
| Kartı tanımlama | Kart satırı › "Okuyucuda tanımla" | Simülasyonda anahtar sürümü artar |
| Kişiye atama / geri alma / devir | Kart satırı | Atama değişince eski oturumlar kapanır |
| Kayıp | Kart satırı › "Kayıp" | Hemen kapanır, okutma reddedilir ve kaydedilir |
| Geçmiş | "Okuyucu ve okumalar", "Geçmiş" | Okuma sonucu, cihaz, şube, kişi |
| İlk PIN | Kişinin kendi hesabı (kişisel oturum) | NFC kartta etkinleştirme kodu yok |
| Teslim alma | Şube terminali: NFC + PIN → kimlik → teslimat QR → onay | Kart okutma kayıt oluşturmaz |

## Okuyucu türleri

- Klavye gibi davranan USB/Bluetooth okuyucu: terminal ekranındaki odaktaki alana içeriği yazar (sürücü gerekmez).
- Android Chrome Web NFC (`NDEFReader`): destekleniyorsa terminal doğrudan okur.
- iOS Safari Web NFC desteklemez; iPhone/iPad terminal için harici okuyucu gerekir.

## Canlıya geçiş için gerekenler (yapılmadı)

1. NTAG 424 DNA kart örnekleri ve kişiselleştirme aracı; SUN doğrulayıcısının yazılması ve test vektörleriyle sınanması.
2. Seçilecek okuyucu modelinin şubede denenmesi (dokunma süresi, hatalı okuma oranı).
3. Anahtar saklama ve döndürme planı (SECRETS_KEY'e dokunmadan ayrı anahtar).
4. Gerçek kullanıcı testi.
