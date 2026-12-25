# Adisyon ↔ Dijitai Pass bağlantı sözleşmesi (v2)

Bu belge, Adisyon kasasının bir personeli Dijitai Pass kartı ve PIN'i ile tanımasını anlatır. Finans tarafında hazırdır.
Adisyon tarafındaki uygulama Adisyon ekibine aittir. Finans, Adisyon'un koduna ve veritabanına erişmez.

**v2'de değişenler (25.12.2026):** Kişinin Adisyon rolünü artık Finans belirler. Doğrulama yanıtına `adisyonRole` alanı ve şube personel listesi ucu (bölüm 5) eklendi. Adisyon yalnız işletme sahibini kendisi yönetir.

## 1. Dijitai Pass nedir

- Dijitai Pass, **şube personelinin kimlik kartıdır**. Dijitai Finans'ta üretilir ve yönetilir.
- Personel kartı okutur ve 6 haneli kişisel PIN'ini girer. Kart bugün QR ile okunur; NFC kart ileride eklenecek.
- Finans'ta personel girişi, konumlu mesai ve mal teslim alma için kullanılır.
- **Tek hesapla tüm ürünlere giriş (SSO) değildir.** Müşteri sadakat veya ödeme uygulaması da değildir.
- Kartın üzerinde ad, fotoğraf veya PIN yazmaz. Kart devredilirse yeni kart çıkar ve eski QR geçersiz olur.
- Kaynaklar (Finans Merkezi deposu): `docs/paket-09.30/NFC-MIMARI.md`, `docs/ara-09-24-09-29/`, `DECISIONS.md` (Dijitai Pass başlıkları).

## 2. Adisyon'da ne işe yarar

Kasiyer veya garson Adisyon kasasında Dijitai Pass kartını okutup PIN'ini girer. Adisyon sunucusu bu bilgiyi Finans'a sorar. Finans iki sonuçtan birini döner:

- Kişi doğrulandıysa personel kimliği, adı, şubesi, Adisyon rolü ve kasa yetkisi.
- Doğrulanmadıysa bir hata kodu.

Aynı doğrulama iki yerde kullanılır:

- **Giriş:** Kasaya oturum açarken (`purpose: LOGIN`).
- **İşlem onayı:** İptal, indirim, ikram, iade, kasa açma veya gün sonu gibi yetki isteyen işlemlerde kart yeniden okutulur ve PIN girilir (`purpose: ACTION`). Böylece işlemi kimin onayladığı kesinleşir; başkasının açık oturumu kullanılamaz.

Hangi işlemin hangi rolü istediğini Adisyon belirler. Kişinin rolünü ise Finans verir (`adisyonRole`).

Adisyon, dönen `subject` değerini kendi personel kaydıyla eşleştirir; kayıt yoksa ad ve rolle açar. Adisyon'un kendi PIN girişi yedek olarak kalabilir; ikisini birlikte kullanmak Adisyon'un kararıdır.

Bu bağlantının sınırları:

- Finans'ta oturum açmaz.
- Finansal, stok veya mesai kaydı oluşturmaz.
- Panel girişini değiştirmez. İşletme sahibi Adisyon'un kendi hesabıyla girmeye devam eder ve Finans'tan etkilenmez.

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
  "adisyonRole": "kasiyer",
  "method": "QR_PIN",
  "purpose": "LOGIN",
  "verifiedAt": "2026-12-24T09:30:00.000Z"
}
```

Yanıttaki alanlar:

- `subject`: Kalıcı eşleştirme anahtarıdır. Kart değişse de aynı kalır.
- `adisyonRole`: `"mudur"`, `"kasiyer"`, `"garson"` veya `null`. Kişinin **bu şubedeki** Adisyon rolüdür. `null` olan kişi Adisyon'a giremez. Finans bu alanı her zaman gönderir.
- `permissions.cash`: Finans'taki kasa yetkisidir.
- `permissions.manager`: Şube yöneticiliğidir.

`adisyonRole` geldiğinde Adisyon `permissions` alanından rol türetmez. Finans da rolü bu bayraklardan türetmez; rol personel kartında ayrıca seçilir. Seçilmemişse `null` döner.

## 5. Şube personel listesi

```
GET https://finans.dijitai.tr/api/entegrasyon/adisyon/personel?branchId=<Finans şube kimliği>
x-dijitai-entegrasyon: <anahtar>
```

Yanıt (200):

```json
{
  "branchId": "<istekteki şube kimliği>",
  "staff": [
    { "subject": "<UUID>", "name": "Ad Soyad", "adisyonRole": "garson", "active": true },
    { "subject": "<UUID>", "name": "Eski Personel", "adisyonRole": "kasiyer", "active": false }
  ]
}
```

- `branchId` bir UUID'dir; `on-halic` gibi şube kodu kabul edilmez (400 `VALIDATION`). Kimlik, Finans'ta Entegrasyonlar › Adisyon bağlantısı ekranındaki "Şube kimlikleri" bölümünde görünür.
- `subject`, doğrulama yanıtındaki kişi kimliğiyle aynıdır.
- Listede ana şubesi burası olan ve bu şubede daha önce rol verilmiş herkes bulunur. Rolü olmayan veya rolü kaldırılan kişi `adisyonRole: null` ile listede kalır.
- `active: false`: işten ayrılmış, Finans hesabı kapatılmış veya hesabının bu şubede yetkisi kalmamış kişidir.
- Ana şubesi değişen kişinin eski şubedeki rolü kendiliğinden `null` olur. Yeni şubedeki rolü yönetici seçer.
- En çok 2000 kişi döner; etkin olanlar önce gelir.
- Yalnız bu dört alan döner. Kart sırrı, PIN, telefon ve maaş yer almaz.
- Hız sınırı: IP başına dakikada 240, anahtar başına dakikada 120 istek. Adisyon'un önerilen aralığı şube başına 5 dakikadır.
- Her çağrı denetim kaydına `integration.staff_list` olarak yazılır: anahtar, şube, kişi sayısı.

Rolün verildiği yer: Finans › Personel › kişinin kartı › **Adisyon rolü**. Rolü yalnız kullanıcı yönetimi izni olan merkez yöneticisi değiştirir.

## 6. Hata kodları

İki uç aynı kodları kullanır. Liste ucunda yalnız `INTEGRATION_AUTH`, `BRANCH_NOT_ALLOWED`, `VALIDATION` ve `RATE_LIMIT` görülür.

| HTTP | code | Anlamı | Adisyon'un yapacağı |
|---|---|---|---|
| 401 | INTEGRATION_AUTH | Anahtar yok, hatalı veya iptal edilmiş | Yöneticiye bildir. Tekrar deneme |
| 403 | BRANCH_NOT_ALLOWED | Şube anahtarın izinli listesinde değil | Şube eşlemesini kontrol et |
| 403 | CARD_REJECTED | Kart tanınmadı, iptal edildi, askıda, personel pasif veya şube dışı | "Kart kabul edilmedi" yaz |
| 409 | CARD_NOT_ACTIVE | Kart henüz etkinleştirilmemiş | Personel önce Finans'ta ilk PIN'ini belirlemeli |
| 409 | NFC_NOT_READY | NFC kart doğrulaması henüz yok | QR ile okut |
| 401 | VERIFY_FAILED | PIN hatalı; kalan deneme sayısı `details.attemptsLeft` alanındadır | Kalan hakkı göster |
| 423 | CARD_LOCKED | 10 dakikada 5 hatalı deneme yapıldı, kart kilitlendi | Kilidin açılmasını bekle. Kilit Finans'taki girişlerle ortaktır |
| 400 | VALIDATION | Gövde biçimi hatalı | Hatayı düzelt |
| 429 | RATE_LIMIT | Anahtar başına dakikada 120 istek sınırı aşıldı | Kısa süre bekleyip yeniden dene |

Hata yanıtlarının gövdesi aynı biçimdedir; ek bilgi varsa `details` içindedir. Hatalı PIN örneği:

```json
{
  "statusCode": 401,
  "code": "VERIFY_FAILED",
  "message": "… Kalan deneme: 4.",
  "details": { "attemptsLeft": 4 }
}
```

Son hak da hatalı kullanılırsa `VERIFY_FAILED` yerine 423 `CARD_LOCKED` döner ve `attemptsLeft` bulunmaz.

Hata yanıtlarında kişinin adı veya kimliği yer almaz.

## 7. Güvenlik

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

## 8. Adisyon tarafının davranışı

1. Ayarlara bir "Dijitai Pass" bölümü eklenir:
   - Anahtar sunucu gizli ayarında tutulur.
   - Finans şube kimliği, Adisyon şubesiyle eşlenir.
2. Yetki isteyen işlemlerde (iptal, indirim, ikram, iade, kasa açma, gün sonu) onay penceresi kart + PIN ister ve `purpose: ACTION` ile çağırır. Dönen kişinin yetkisi yetmiyorsa işlem yapılmaz.
3. Kasada "Dijitai Pass ile giriş" seçeneği olur: kamerayla QR okutulur, PIN girilir ve Adisyon sunucusu Finans'ı çağırır.
4. Kişi kartını ilk okuttuğunda Adisyon kaydı doğrulama yanıtındaki ad ve rolle açılır. Personel listesi 5 dakikada bir okunur; rolü `null` olan, etkin olmayan veya listeden düşen kişinin o şubeye erişimi kapanır. Boş liste hata sayılır ve hiçbir şeyi değiştirmez.
5. Finans'a ulaşılamazsa (zaman aşımı 5 saniye önerilir) kasa Adisyon PIN'ine düşer. Bu davranışı Adisyon belirler.

## 9. Durum

- v1 24.12.2026'da canlıya alındı.
- v2 Finans tarafında kodlandı ve test edildi. **Henüz canlıda değil**; yayın için ayrı onay gerekir. Yayına kadar liste ucu 404 döner, doğrulama yanıtında `adisyonRole` bulunmaz.
- v2 yayınlandığında rolü seçilmemiş kişi Adisyon'a giremez. Bu yüzden yayından sonra önce personel kartlarında roller seçilmelidir.
- NFC kart doğrulaması (NTAG 424 DNA) gerçek kartlar gelince eklenecek. Uç ve yanıt biçimi aynı kalacak.
