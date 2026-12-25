# Holy Cup Master → Finans gün cirosu sözleşmesi (A7b)

Durum: yalnız yerelde yazıldı ve denendi. **Canlıda yok.** Yayın, migration ve canlı anahtar ayrı onay ister.

## Yol
Adisyon kasası → Holy Cup Master (`hca-bridge/v1`) → Master'da gün sonu aktarımı onaylanır →
Master'ın Finans kuyruğu (`platform.outbox`, olay `finance.pos_day_revenue`) → bu uç.
Kasa Finans'a doğrudan bağlanmaz.

## Uç
`POST /api/entegrasyon/holy-cup-master/gun-cirosu`
- Başlık `x-finans-key: hcm_…` (Finans › Şube operasyonu › Holy Cup gün cirosu › Bağlantı ve eşleme'de üretilir;
  yalnız bir kez gösterilir, Finans sha256 özetini saklar; yenisi üretilince eskisi geçersiz olur).
- Müşteri (tenant) anahtardan bulunur. Oturum çerezi kullanılmaz.
- Cevaplar: `201 {id, status:"created"}`, `200 {id, status:"duplicate"|"updated"|"stale"|"correction"}`,
  `400 VALIDATION` (toplamlar tutmuyor, gelecek tarih, kimlik uyuşmuyor), `401 INVALID_KEY`.
  Master 2xx dışındaki her cevabı hata sayar ve kuyrukta yeniden dener.

## Gövde (tutarlar "1234.56" metni, TRY, KDV dahil = brüt)
| Alan | Anlamı |
|---|---|
| `eventId` | Master kuyruk olayı; aynı eventId ikinci kez gelirse değişiklik yapılmaz |
| `externalRef` | `ŞUBEKODU:YYYY-MM-DD`; Finans'ta tekil kimlik (müşteri + kaynak + externalRef) |
| `revision` | Master'daki aktarım sürümü; küçük ya da eşit sürüm yok sayılır (`stale`) |
| `sube {kod, ad}`, `isGunu` | Master şube kodu ve 05:00 kesimli iş günü |
| `brut`, `net`, `kdv`, `kdvKirilimi[]` | Ciro = satış − iptal − iade. `net + kdv = brut`, kırılım toplamı = brut |
| `odemeler[{kod, ad, tur, tutar}]` | Ödeme tipi kırılımı; toplamı = brut |
| `satis`, `iptal`, `iade` | Adet ve brüt |
| `satisDisi {adet, menuDegeri}` | İkram, personel, hatalı hazırlama; ciroya girmez, bilgi |
| `sayim {vardiya, fark, tipler[]}` | Master kör sayım farkı; yalnız gösterilir, deftere yazılmaz |
| `kasaKapandi` | Kasada gün kapanmış mı |

## Finans'ta işleyiş
1. Yeni kayıt **Onay bekliyor** olur. Deftere hiçbir şey yazılmaz.
2. Şube eşlemesi (Master kodu → Finans şubesi) ve ödeme tipi eşlemesi (genel ya da şubeye özel; hesap ya da
   "yalnız inceleme") merkezde yapılır. Eşlenmemiş şube ya da ödeme tipi varsa yazma reddedilir.
3. Merkez kararı (Onay izni, merkez yöneticisi veya finans personeli):
   - **Yaz:** her ödeme tipi eşlendiği hesaba tek kayıt (kasa/banka → nakit satış, bekleyen POS → kart satışı;
     anahtar `ext-day:<id>:<kod>`). "Yalnız inceleme" tipleri, eksi ve sıfır tutarlar incelemeye düşer.
   - Aynı şube ve gün için defterde başka kaynaktan satış varsa yazma reddedilir (`SALES_EXIST`); **karşılaştır**
     seçilir, fark varsa incelemeye düşer.
   - **Yazmadan kapat:** gerekçe zorunlu.
4. Karar verilmiş güne yeni sürüm gelirse defter kendiliğinden değişmez; `EXTERNAL_DAY_CORRECTION` incelemesi
   açılır, merkez elle düzeltip "Düzeltmeyi gördüm" ile kapatır.
5. Yemek kartı, Finans'taki yemek kartı hesabına (bekleyen POS) eşlenir. Hesap tanımlı değilse "yalnız inceleme" seçilir.

## Master tarafı ortam ayarı (varsayılan kapalı)
`FINANS_SYNC=http`, `FINANS_URL=https://…` (canlıda yalnız https), `FINANS_KEY=hcm_…`.
`FINANS_SYNC=http` iken Master yalnız `finance.pos_day_revenue` olaylarını gönderir; diğer finance.* olayları
kuyrukta kalır (Finans'ta alıcısı yok).
