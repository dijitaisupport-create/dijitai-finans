# Finansal kurallar ve gösterge tanımları

Tüm ekranlar (Grup Finans Paneli, Patron Özeti, aylık karşılaştırma, kaynak kayıtları) aynı hesaplama motorunu kullanır:
`packages/core/src/metrics.ts` (formüller) ve `apps/api/src/reports/report.service.ts` (veri toplama). Rakamlar
yönetimseldir; yasal konsolidasyon veya resmî mali tablo değildir.

## 1. Temel kurallar

- **Para:** kesin ondalık (`decimal.js`, veritabanında `DECIMAL(18,2)`); kayan nokta kullanılmaz. Biçim `tr-TR`, para birimi TRY. Para birimi farklı hesaplar doğrulanmış kur olmadan tek toplamda birleştirilmez (hesap ile yevmiye para birimi uyuşmazsa kayıt reddedilir).
- **Dengeli kayıt:** her yevmiye her işletme için borç = alacak (satırda + borç, − alacak). Veritabanında ertelenmiş tetikleyiciyle zorlanır.
- **Değişmezlik:** kesinleşen yevmiye ve satırı güncellenmez/silinmez; düzeltme ters kayıt + gerekçe ile yapılır. Kilitli döneme satır yazılamaz.
- **Tekrar denemeye dayanıklılık:** her kayıt bir idempotency anahtarı taşır; aynı anahtar ikinci kayıt üretmez.
- **Tarihler:** saat dilimi `Europe/Istanbul`. Gelir/gider dönemi *ekonomik olay tarihine* (satış, tahakkuk, maliyet tarihi), nakit göstergeleri *kasa/banka satırı tarihine* göre alınır. Ödeme tarihi gelir dönemini belirlemez.
- **Vergi:** pilot tutarlar vergi hariç girilir; vergi dahil ve hariç tutar aynı ölçüde karıştırılmaz.
- **Eksik veri sıfırla doldurulmaz.** Kaynak eksikse gösterge "geçici" veya "eksik" olarak işaretlenir ve eksik kaynak adı gösterilir.
- **Yüzde:** önceki değer 0 ise yüzde üretilmez (`—`). Ölçülebilir payda olmadan güven yüzdesi gösterilmez.

## 2. Hesap türleri (defter)

| Tür | Anlam |
|---|---|
| CASH, BANK | Kasa ve banka (kullanılabilir / kullanılamaz bayrağı hesapta) |
| POS_PENDING | Bankaya geçmemiş kart satışı |
| BLOCKED | Bloke tutar |
| RECEIVABLE / PAYABLE | Alacak / borç (cari, kira alacağı, tahakkuk eden gider) |
| INTERCO | Grup içi işletmeler arası bağlı kayıt |
| LOAN, ADVANCE | Kredi anaparası, avans (faaliyet sonucuna girmez) |
| OPENING_EQUITY | Açılış karşı hesabı (açılış bakiyesi gelir değildir) |
| REVENUE, CONTRA_REVENUE | Brüt gelir, iade ve indirim |
| COGS | Satılan ürün/hizmet maliyeti |
| OPEX | Faaliyet giderleri (POS komisyonu, kasa sayım farkı dahil) |

## 3. Göstergeler

Ortak: **kapsam** = kullanıcının yetki kapsamı ∩ seçilen işletme/şube/faaliyet filtresi (sunucuda uygulanır). **Güncellik** = her işletmenin veri kaynağı için `data_source.coveredThrough` (son başarılı güncellemenin kapsadığı gün).

| Gösterge | Formül | Ölçü | Tarih alanı | Eksik veri davranışı |
|---|---|---|---|---|
| Brüt gelir | −Σ REVENUE | dönem toplamı | satır tarihi (satış/tahakkuk) | — |
| İade ve indirim | Σ CONTRA_REVENUE | dönem toplamı | satır tarihi | — |
| Net faaliyet geliri | brüt gelir − iade/indirim (bir kez) | dönem toplamı | satır tarihi | — |
| SMM (maliyet) | Σ COGS | dönem toplamı | maliyet tarihi | Gelir üreten işletmenin COSTS kaynağı dönem sonunu kapsamıyorsa **geçici** |
| Faaliyet giderleri | Σ OPEX | dönem toplamı | gider/tahakkuk tarihi | — |
| Gider ve maliyet | SMM + faaliyet giderleri | dönem toplamı | — | SMM geçiciyse geçici |
| Yönetimsel faaliyet sonucu | net faaliyet geliri − SMM − faaliyet giderleri | dönem toplamı | — | Maliyet eksikse **kesinleşmez**, eksik kaynak listelenir |
| Dönem sonu kullanılabilir nakit | Σ CASH + Σ BANK (yalnız kullanılabilir hesaplar), dönem sonuna kadar | anlık bakiye | satır tarihi ≤ dönem sonu | BANK kaynağı min(dönem sonu, dün)'ü kapsamıyorsa geçici |
| Bekleyen POS | Σ POS_PENDING | anlık bakiye | ≤ dönem sonu | — |
| Bloke | Σ BLOCKED | anlık bakiye | ≤ dönem sonu | — |
| Toplam alacak | Σ RECEIVABLE | anlık bakiye | ≤ dönem sonu | — |
| Toplam borç | −Σ PAYABLE | anlık bakiye | ≤ dönem sonu | — |
| Tahsilat | kasa/banka artışları; TRANSFER, INTERCO_TRANSFER, OPENING hariç | dönem toplamı | nakit satır tarihi | — |
| Ödeme | kasa/banka azalışları; aynı hariç tutma | dönem toplamı | nakit satır tarihi | — |
| Grup içi net | INTERCO_TRANSFER nakit satırları toplamı (ayrı gösterilir) | dönem toplamı | nakit satır tarihi | İki taraf da kapsamda ise 0 olur |
| Net nakit hareketi | tahsilat − ödeme + grup içi net + iç transfer (0) | dönem toplamı | — | — |

Bakiye göstergelerinde faaliyet filtresi uygulanmaz (nakit faaliyete bölünmez); bu durum ekranda belirtilir.

## 4. Olay → kayıt kuralları

| Olay | Kayıt |
|---|---|
| Nakit satış | CASH + / REVENUE − |
| Kartlı satış | POS_PENDING + / REVENUE − (ödeme yöntemi saklanır) |
| POS banka geçişi | BANK + net, OPEX + komisyon (bir kez), POS_PENDING − brüt. Bekleyenden fazla kapatma reddedilir. İkinci gelir oluşmaz |
| Peşin gider | OPEX + / CASH veya BANK − |
| Tahakkuk eden gider ve ödemesi | OPEX + / PAYABLE −; ödemede PAYABLE + / nakit − |
| Kira tahakkuku | RECEIVABLE + / REVENUE − (sözleşme ve taşınmazla bağlı, dönemsel) |
| Kira tahsilatı (kısmi olabilir) | nakit + / RECEIVABLE − (gelir oluşmaz) |
| Aynı işletmede hesap transferi | iki nakit satırı, zıt işaret; gelir ve sonuç değişmez |
| İşletmeler arası fon transferi | A: INTERCO + / nakit −, B: nakit + / INTERCO −; bağlı kayıt, ayrı taraflar, doğrulama durumu; giren kişi doğrulayamaz |
| Açılış bakiyesi | nakit + / OPENING_EQUITY −; gelir değildir |
| Kasa sayım farkı | fark ≠ 0 ise CASH ± / OPEX ∓; sayım kaydı beklenen ve sayılan tutarı saklar |
| Maaş | yalnız çalışanın bağlı olduğu işletmeden; başka işletmeden ödeme veritabanında reddedilir |
| Stok sevki (aynı işletme) | stok hareketi: kaynak −, hedef +; finansal satır ve gider oluşmaz |
| Kredi anaparası / avans | LOAN / ADVANCE; faaliyet sonucuna otomatik girmez |

## 5. Merkez ve dağıtım

- Şube zorunlu değildir. Şubesiz satırlar `allocation` alanıyla **CENTER** (gerçekten merkeze ait) veya **UNALLOCATED** (henüz dağıtılmamış) olarak işaretlenir ve panelde ayrı satırlarda görünür.
- Dağıtılmış ve dağıtılmamış görünümler üst üste toplanmaz. Ortak gider dağıtımı (paket 6) toplamı korur.

## 6. Dönem ve karşılaştırma

- Varsayılan: içinde bulunulan ayın 1'inden bugüne, önceki ayın aynı gün aralığıyla. Önceki ayda o gün yoksa ay sonu alınır.
- Tam ay: seçilen ay ile önceki tam ay.
- Aylık seri: veri olmayan ay "eksik" (boş), sıfır değil; içinde bulunulan ay "kısmi" işaretlenir.

## 7. İçe aktarım

- Aynı dosya (SHA-256 özeti) ve aynı satır (hesap + tarih + tutar + referans + açıklama + aynı dosyadaki tekrar sırası) ikinci kez finansal hareket üretmez.
- Yalnız tarih ve tutar eşleşmesiyle otomatik birleştirme yapılmaz. Banka girişleri varsayılan olarak **tahsilat** (alacak kapatma), çıkışları **borç ödemesi** olarak önerilir; böylece satış kaydıyla aynı ekonomik olay ikinci gelir oluşturmaz. Kullanıcı satır bazında değiştirebilir.
- Belirsiz sayı biçimi (ör. `1,234`) ve geçersiz tarih satırı hatalı satır raporuna düşer.

## 8. Doğrulama

`packages/core/test` (40 test) ve `apps/api/test/acceptance.test.ts` CLAUDE.md §7'deki 10 senaryoyu sayısal olarak doğrular.
