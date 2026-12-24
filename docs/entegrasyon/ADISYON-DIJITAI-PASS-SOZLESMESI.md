# Adisyon ↔ Dijitai Pass bağlantı sözleşmesi (v1)

Bu belge, Adisyon kasasının bir personeli Dijitai Pass kartı ve PIN'i ile tanımasını anlatır. Finans tarafında hazırdır.
Adisyon tarafındaki uygulama Adisyon ekibine aittir. Finans, Adisyon'un koduna ve veritabanına erişmez.

## 1. Dijitai Pass nedir

- Dijitai Pass, **şube personelinin kimlik kartıdır**. Dijitai Finans'ta üretilir ve yönetilir.
- Personel kartı okutur ve 6 haneli kişisel PIN'ini girer. Kart bugün QR ile okunur; NFC kart ileride eklenecek.
- Finans'ta personel girişi, konumlu mesai ve mal teslim alma için kullanılır.
- **Tek hesapla tüm ürünlere giriş (SSO) değildir.** Müşteri sadakat veya ödeme uygulaması da değildir.
- Kartın üzerinde ad, fotoğraf veya PIN yazmaz. Kart devredilirse yeni kart çıkar ve eski QR geçersiz olur.
- Kaynaklar (Finans Merkezi deposu): `docs/paket-09.30/NFC-MIMARI.md`, `docs/ara-09-24-09-29/`, `DECISIONS.md` (Dijitai Pass başlıkları).

## 2. Adisyon'da ne işe yarar

Kasiyer veya garson Adisyon kasasında Dijitai Pass kartını okutup PIN'ini girer. Adisyon sunucusu bu bilgiyi Finans'a sorar. Finans iki sonuçtan birini döner:

- Kişi doğrulandıysa personel kimliği, adı, şubesi ve kasa yetkisi.
- Doğrulanmadıysa bir hata kodu.

Aynı doğrulama iki yerde kullanılır:

- **Giriş:** Kasaya oturum açarken (`purpose: LOGIN`).
- **İşlem onayı:** İptal, indirim, ikram, iade, kasa açma veya gün sonu gibi yetki isteyen işlemlerde kart yeniden okutulur ve PIN girilir (`purpose: ACTION`). Böylece işlemi kimin onayladığı kesinleşir; başkasının açık oturumu kullanılamaz.

Hangi işlemin hangi yetkiyi istediğini Adisyon belirler. Örneğin iptal ve indirim için `manager` veya `cash` aranabilir.

Adisyon, dönen `subject` değerini kendi kasiyer kaydıyla eşleştirir. Adisyon'un kendi PIN girişi yedek olarak kalabilir; ikisini birlikte kullanmak Adisyon'un kararıdır.

Bu bağlantının sınırları:

- Finans'ta oturum açmaz.
- Finansal, stok veya mesai kaydı oluşturmaz.
- Panel girişini değiştirmez. İşletme sahibi ve müdürler Adisyon'un kendi hesaplarıyla girmeye devam eder.

## 3. Anahtar

- Finans'ta **Entegrasyonlar › Adisyon bağlantısı** ekranından yalnız merkez yöneticisi anahtar üretir.
- Anahtar seçilen şubelerle sınırlıdır.
- Anahtar yalnız bir kez gösterilir ve `djf_ad_` ile başlar. Finans yalnız özetini saklar.
- Anahtar **yalnız Adisyon sunucusunun gizli ayarlarında** durur (ör. ortam değişkeni `DIJITAI_PASS_KEY`). Kasaya, tarayıcıya, mobil uygulamaya, depoya veya günlüklere yazılmaz.
- Şüphe olursa anahtar aynı ekrandan iptal edilir ve etkisi hemen başlar. Ardından yeni anahtar üretilir.

## 4. Uç

```
POST https://finans.dijitai.tr/api/entegrasyon/adisyon/pass/dogrula
Content-Type: application/json
x-dijitai-entegrasyon: <anahtar>

{
  "branchId": "<Finans şube kimliği>",
  "card": { "qr": "<kartın QR içeriği>" },
  "pin": "123456",
  "terminalRef": "kasa-1",
  "purpose": "LOGIN"
}
```

Alanlar:

- `branchId`: Finans şube kimliğidir. Adisyon'daki şube eşlemesinde bir kez tanımlanır ve anahtarın izinli şubelerinden biri olmalıdır.
- `card`: Bugün yalnız `qr` kullanılabilir. `{ "nfc": ... }` gönderilirse `NFC_NOT_READY` döner.
- `pin`: 6 rakamdır. Adisyon PIN'i saklamaz ve günlüğe yazmaz; isteği yalnız Finans'a iletir.
- `purpose`: `LOGIN` kasaya giriştir (varsayılan). `ACTION` ise yetki isteyen bir işlemin onayıdır; o anda kartın yeniden okutulması ve PIN istenir.
- `action`: `ACTION` için zorunludur, 2–60 karakterdir. Örnek: "Adisyon iptali", "İndirim", "İkram", "Kasa açma", "Gün sonu".
- `actionRef`: İsteğe bağlıdır. İşlemin Adisyon'daki numarasıdır (ör. `adisyon-1042`) ve denetim kaydında görünür.
- `terminalRef`: İsteğe bağlıdır, en fazla 64 karakterdir; yalnız harf, rakam ve . _ : - içerir. Hangi kasadan okutulduğunu denetim kaydında gösterir.

Başarılı yanıt (200):

```json
{
  "subject": "<personel kimliği (UUID)>",
  "name": "Ad Soyad",
  "branch": { "id": "…", "code": "on-halic", "name": "Onnumara Cafe" },
  "permissions": { "cash": true, "manager": false },
  "method": "QR_PIN",
  "purpose": "LOGIN",
  "verifiedAt": "2026-12-24T09:30:00.000Z"
}
```

Yanıttaki alanlar:

- `subject`: Kalıcı eşleştirme anahtarıdır. Kart değişse de aynı kalır.
- `permissions.cash`: Finans'taki kasa yetkisidir.
- `permissions.manager`: Şube yöneticiliğidir.

Adisyon bu iki bilgiyi kendi rollerine çevirir. Finans, Adisyon'daki yetkileri belirlemez.

## 5. Hata kodları

| HTTP | code | Anlamı | Adisyon'un yapacağı |
|---|---|---|---|
| 401 | INTEGRATION_AUTH | Anahtar yok, hatalı veya iptal edilmiş | Yöneticiye bildir. Tekrar deneme |
| 403 | BRANCH_NOT_ALLOWED | Şube anahtarın izinli listesinde değil | Şube eşlemesini kontrol et |
| 403 | CARD_REJECTED | Kart tanınmadı, iptal edildi, askıda, personel pasif veya şube dışı | "Kart kabul edilmedi" yaz |
| 409 | CARD_NOT_ACTIVE | Kart henüz etkinleştirilmemiş | Personel önce Finans'ta ilk PIN'ini belirlemeli |
| 409 | NFC_NOT_READY | NFC kart doğrulaması henüz yok | QR ile okut |
| 401 | VERIFY_FAILED | PIN hatalı; `attemptsLeft` alanı kalan deneme sayısını verir | Kalan hakkı göster |
| 423 | CARD_LOCKED | 10 dakikada 5 hatalı deneme yapıldı, kart kilitlendi | Kilidin açılmasını bekle. Kilit Finans'taki girişlerle ortaktır |
| 400 | VALIDATION | Gövde biçimi hatalı | Hatayı düzelt |
| 429 | RATE_LIMIT | Anahtar başına dakikada 120 istek sınırı aşıldı | Kısa süre bekleyip yeniden dene |

Hata yanıtlarında kişinin adı veya kimliği yer almaz.

## 6. Güvenlik

- İstek yalnız Adisyon sunucusundan TLS ile gönderilir. Kasa cihazı Finans'ı doğrudan çağırmaz.
- Hız sınırları: IP başına dakikada 240, anahtar başına dakikada 120 istek.
- Denetim kaydı:
  - Her başarılı doğrulama `integration.pass_verify` olarak kaydedilir: anahtar, şube, kasa referansı, kişi, amaç, işlem adı ve işlem numarası.
  - Tanınmayan kart `integration.pass_rejected` olarak kaydedilir.
  - Hatalı PIN, kartın deneme sayacına işlenir.
- Kapsam:
  - Bir müşterinin anahtarı başka müşterinin kartını tanımaz.
  - Anahtar, izin verilmeyen şubede çalışmaz.
  - Kart ancak şube personeli rolündeki ve o şubede etkin olan kişi içindir.
- Yanıt yalnız yukarıdaki alanları içerir. Kart sırrı, PIN, kart özeti veya maaş gibi bilgiler dönmez.

## 7. Adisyon tarafında yapılacaklar (öneri)

1. Ayarlara bir "Dijitai Pass" bölümü eklenir:
   - Anahtar sunucu gizli ayarında tutulur.
   - Finans şube kimliği, Adisyon şubesiyle eşlenir.
2. Yetki isteyen işlemlerde (iptal, indirim, ikram, iade, kasa açma, gün sonu) onay penceresi kart + PIN ister ve `purpose: ACTION` ile çağırır. Dönen kişinin yetkisi yetmiyorsa işlem yapılmaz.
3. Kasada "Dijitai Pass ile giriş" seçeneği olur: kamerayla QR okutulur, PIN girilir ve Adisyon sunucusu Finans'ı çağırır.
4. Adisyon kasiyer kaydına bir kez `dijitaiPassSubject` alanı bağlanır. Eşleşme yoksa giriş reddedilir ve yöneticiye eşleme yapması söylenir.
5. Finans'a ulaşılamazsa (zaman aşımı 5 saniye önerilir) kasa Adisyon PIN'ine düşer. Bu davranışı Adisyon belirler.

## 8. Durum

- Finans tarafı kodlandı ve test edildi. Testler: entegrasyon testleri ve ekran testleri.
- **Henüz canlıda değil.** Yayın için Finans'ta ayrı onay gerekir.
- NFC kart doğrulaması (NTAG 424 DNA) gerçek kartlar gelince eklenecek. Uç ve yanıt biçimi aynı kalacak.
