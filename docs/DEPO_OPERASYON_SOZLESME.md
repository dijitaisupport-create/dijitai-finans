# Depo Operasyon ↔ Dijitai Finans: mal kabulü entegrasyon sözleşmesi (taslak v1)

Durum: **örnek verilerle sınandı** (`apps/api/test/mal-kabul.test.ts`). Gerçek Depo Operasyon sistemiyle bağlantı kurulmadı ve doğrulanmadı.

## İlkeler

- Finans, Depo Operasyon'un veritabanına **bağlanmaz**. Depo Operasyon da Finans'ın veritabanına bağlanmaz. Tek yol bu HTTP sözleşmesidir.
- Veri **tek yönlüdür**: Depo Operasyon tamamlanan mal kabulünü gönderir, Finans kaydeder. Finans stok miktarını Depo Operasyon'a geri yazmaz.
- Mal kabulü **para hareketi üretmez**. Gider ve borç tedarikçinin faturasından (e-Fatura) oluşur; irsaliye yalnız miktar ve fiyat kontrolü içindir.
- Aynı kayıt birden çok kez gönderilebilir. Tekrar gönderim yeni kayıt üretmez.

## Uç

`POST /api/mal-kabul/entegrasyon/depo-operasyon`

- **Kimlik:** Finans'ta "Veri aktarımı" (`import`) izni olan bir kullanıcı oturumu. İleride merkezi kimlik veya hizmet hesabı tanımlanınca o kullanılacak (bekliyor).
- **Kapsam:** Kullanıcının işletme ve şube yetkisi sunucuda uygulanır. Kapsam dışı işletme `403` döner.

### İstek gövdesi (JSON)

| Alan | Tür | Zorunlu | Açıklama |
|---|---|---|---|
| `externalRef` | metin (3–120) | evet | Depo Operasyon'daki kabul kimliği. Müşteri içinde tekildir. |
| `businessId` | UUID | evet | Finans'taki işletme |
| `branchId` | UUID / null | hayır | Kabul tarihinde işletmeye bağlı şube |
| `warehouseId` | UUID / null | hayır | Finans'taki depo. Verilirse temel stok hareketi tutulur. |
| `counterpartyId` | UUID | evet | Tedarikçi carisi (müşteri türünde cari reddedilir) |
| `waybillNo` | metin (1–60) | evet | İrsaliye numarası |
| `waybillDate` | YYYY-AA-GG | evet | İrsaliye tarihi |
| `receivedDate` | YYYY-AA-GG | evet | Teslim alma tarihi (gelecek tarih olamaz) |
| `note` | metin (≤500) | hayır | Kişisel veri yazmayın |
| `lines[]` | dizi (1–200) | evet | `name`, `unit` (UBL birim kodu veya kg/lt/adet), `quantity` (>0, en çok 3 ondalık), `unitPrice` (isteğe bağlı, KDV hariç), `itemId` (isteğe bağlı) |

### Yanıtlar

| Durum | Anlamı |
|---|---|
| `201 { id, created: true }` | Yeni kabul kaydedildi |
| `201 { id, created: false }` | Bu `externalRef` daha önce alındı. İlk kaydın kimliği döner, hiçbir şey değişmez |
| `400` | Alan doğrulama hatası (alan bazlı ayrıntı) |
| `403` | İzin yok veya kapsam dışı işletme |
| `409 DUPLICATE_WAYBILL` | Aynı tedarikçinin aynı irsaliyesi bu işletmede başka bir kayıtla (ör. elle) zaten kabul edilmiş |
| `422` | İş kuralı (şube başka işletmede, depo başka işletmede, gelecek tarih…) |

## Eşleştirme kuralları (Finans tarafı)

- Ürün anahtarı = sadeleştirilmiş ad + temel birim. kg/g, lt/ml gibi birimler çevrilir.
- Fatura, aynı işletme ve tedarikçinin açık kabullerine en eskiden başlayarak dağıtılır. Faturada irsaliye numarası varsa önce o irsaliye önerilir.
- Ayrı sonuçlar: tam eşleşme, kısmi faturalama (açık miktar kalır), fazla faturalama, irsaliyesiz kalem, faturalanmamış kalem.
- Fiyat farkı, Kontrol ayarlarındaki birim fiyat eşiğiyle (varsayılan %15) karşılaştırılır. İrsaliyede fiyat yoksa fiyat uyarısı üretilmez.
- Sadece tarih ve tutarla otomatik birleştirme yapılmaz.

## Bekleyenler

- Depo Operasyon tarafında gönderici geliştirme ve gerçek örnek veri.
- Hizmet hesabı / merkezi kimlik (insan oturumu yerine).
- Ürün kodu eşlemesi (şimdilik ad + birim).
