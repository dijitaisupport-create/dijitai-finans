# Holy Cup Master ↔ Dijitai Finans: sevkiyat ve teslimat veri sözleşmesi (taslak v1, Paket 09.30)

Durum: **örnek verilerle sınandı** (`apps/api/test/paket0930.test.ts`, `apps/web/e2e/paket0930.spec.ts`).
Holy Cup Master koduna, veritabanına veya servislerine dokunulmadı; gerçek bağlantı kurulmadı ve doğrulanmadı.

## Görev ayrımı

| Konu | Kaynak sistem |
|---|---|
| Üretim, reçete, depo stoğu, sevk hazırlığı, depodan çıkış | **Holy Cup Master** (gelecekte) |
| Teslim alan kişinin doğrulanması, teslim kararı (eksiksiz/eksik/fazla/hasarlı/kısmi/ret), fark incelemesi, yetki, maliyet ve finansal denetim | **Dijitai Finans** |

## Temel kural: bir sevkiyat, bir stok sahibi

Her sevkiyatın `stockOwner` alanı vardır ve **kayıt anında** belirlenir, sonradan değişmez:

- `FINANS`: tedarikçiden doğrudan şubeye gelen mal. Teslim alınca Finans **bir** mal kabulü oluşturur (stok Finans'ta bir kez hareket eder). Para hareketi oluşmaz; gider faturadan gelir.
- `EXTERNAL`: Holy Cup Master (veya merkez depo) sevkiyatı. Finans **hiçbir stok veya finans hareketi oluşturmaz**; yalnız teslimi, teslim alanı ve farkı kaydeder. Stok düşüşü/girişi Holy Cup Master'da yapılır.

Böylece aynı teslimat iki sistemde iki kez stok veya finans hareketi üretemez.

## Kimlik ve eşleştirme

| Kimlik | Sahibi | Kural |
|---|---|---|
| `externalRef` | Holy Cup Master | Müşteri içinde `(source = HOLY_CUP_MASTER, externalRef)` tekildir (veritabanı benzersiz dizini). |
| `shipmentNo` (SV-000001…) | Finans | İnsan okunur sevkiyat no; QR ve ekranlarda görünür. |
| `id` (UUID) | Finans | Teknik kimlik; QR içeriği `DJS1.<id>.<imza>` (müşteriye özel HMAC, sahte QR reddedilir). |
| `receiptId` + `idempotencyKey` | Finans | Her teslim alma işlemi tekildir; aynı anahtarla tekrar gönderim yeni kayıt üretmez. |

- Aynı `externalRef` aynı içerikle tekrar gelirse mevcut sevkiyat döner (`repeat: true`), yeni kayıt açılmaz.
- Aynı `externalRef` farklı içerikle gelirse `409 EXTERNAL_CONFLICT`. Değişiklik kaynak sistemde **yeni sevkiyat** olarak açılır.
- Yalnız tarih ve tutarla otomatik eşleştirme yapılmaz.

## Uç: sevkiyat bildirimi (Holy Cup Master → Finans)

`POST /api/entegrasyon/holy-cup-master/sevkiyat`

- Kimlik: Finans'ta `import` izni olan kullanıcı oturumu (merkezi kimlik/hizmet hesabı tanımlanınca o kullanılacak; bekliyor).
- Kapsam: işletme ve şube yetkisi sunucuda uygulanır; kapsam dışı `403`.

| Alan | Tür | Zorunlu | Açıklama |
|---|---|---|---|
| `externalRef` | metin 3–100 | evet | Holy Cup Master sevkiyat kimliği |
| `businessId` | UUID | evet | Alıcı işletme |
| `branchId` | UUID | evet | Alıcı şube |
| `senderName` | metin 2–80 | evet | Gönderen depo adı (ekranda "Gönderen depo") |
| `expectedDate` | YYYY-AA-GG | evet | Beklenen teslim tarihi |
| `lines[]` | 1–200 | evet | `name`, `unit`, `quantity` (> 0, en çok 3 ondalık), isteğe bağlı `itemId` |

Yanıt: `{ id, shipmentNo, repeat, stockOwner: "EXTERNAL", taskId? }`. Fiyat gönderilmez ve şube ekranlarında gösterilmez.

## Teslim sonucu (Finans → Holy Cup Master) — tasarım, henüz uç yok

Finans her teslim alma işlemini şu alanlarla saklar ve ileride okuma ucu/olay olarak sunabilir:
`shipmentNo`, `externalRef`, `outcome` (FULL / WITH_DIFF / PARTIAL / REJECTED), satır bazında `accepted`, `missing`,
`damaged`, `excess`, `method` (NFC_PIN / QR_PIN / PERSONAL_DEVICE / CENTER), teslim alan kişi, zaman, fark inceleme durumu.
Holy Cup Master bu sonuçla kendi stok düzeltmesini yapar. **Bekleyen karar:** itme (webhook) mi çekme (liste ucu) mi; kimlik.

## Aşamalar (isteğe bağlı)

`PREPARED` (hazırlayan), `DISPATCHED` (depodan çıkaran), `CARRIED` (taşıyan) Finans'a merkez ekranından veya ileride
Holy Cup Master'dan gelebilir. Hiçbiri zorunlu değildir; işletme yalnız teslim almayı kullanabilir.

## Açık konular

- Gerçek Holy Cup Master örnek verisi ve ürün kodu (`itemId`) eşlemesi yok.
- Holy Cup Master tarafında hizmet hesabı ve imzalı istek (HMAC) tanımı bekliyor.
- Teslim sonucu geri bildirim yöntemi (yukarıda) karar bekliyor.
