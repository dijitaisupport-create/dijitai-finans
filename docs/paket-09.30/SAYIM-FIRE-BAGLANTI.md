# Sayım ve fire: bağlantı noktaları ve eksik veri kaynakları (Paket 09.30)

Karar (kullanıcı, 2026-12-18): Finans Kontrol Merkezi'nde **ikinci bir stok, sayım veya fire motoru geliştirilmez**.
Bu belge yalnız mevcut bağlantıları ve Holy Cup Master entegrasyonu için gerekenleri kaydeder.

## Bugün Finans'ta olanlar (korunur)

| Parça | Ne yapar | Ne yapmaz |
|---|---|---|
| Görev tanımları ve sorumluluk şablonları (09.27) | "Sayım", "Fire kaydı" gibi sorumlulukları kişiye/göreve bağlar | Sayım miktarı tutmaz |
| Günlük görevler (09.28) | "Haftalık sayım yap" gibi görevleri tekrarlar, Tamamla / Sorun bildir | Stok düzeltmesi yapmaz |
| Mal kabulü + depo (Paket 03) | Tedarikçi teslimatında temel stok girişi (FINANS sahipli sevkiyat) | Tüketim, reçete, fire düşmez |
| Sevkiyat teslim farkı (09.30) | Eksik/hasarlı/fazla miktarı inceleme kuyruğuna gönderir | Hasarlıyı fire olarak stoktan düşmez |

## Holy Cup Master'dan beklenen veri (eksik kaynaklar)

| Veri | Neden gerekli | Durum |
|---|---|---|
| Ürün kartı ve birim eşlemesi (`itemId`) | Teslim, sayım ve fire satırlarını aynı ürüne bağlamak | Yok |
| Sayım sonucu (şube, tarih, ürün, sayılan, sistem, fark, sayan) | Şube maliyeti ve kayıp kontrolü | Yok |
| Fire kaydı (ürün, miktar, neden, onaylayan) | Ürün kârlılığı ve maliyet | Yok |
| Reçete/tüketim | Satılan malın maliyeti | Yok |
| Birim maliyet (dönemsel) | Fire ve farkın parasal değeri | Yok |

## Bağlantı noktaları (Holy Cup Master geldiğinde)

1. **Görev → sonuç:** Finans görevi "Sayım yap" tamamlandığında Holy Cup Master'daki sayım kimliği göreve not/bağlantı olarak iliştirilir (yeni alan gerekmez; `linkType` genişletilir).
2. **Teslim farkı → fire:** Teslimde `damaged` miktarı Holy Cup Master'a fire adayı olarak bildirilir; fire kararı orada verilir, Finans yalnız inceleme sonucunu gösterir.
3. **Maliyet:** Finans, sayım/fire sonuçlarını salt okunur aktarım sözleşmesiyle (CSV/API) alır ve rapor eder; stok bakiyesi tutmaz.

Kesin maliyet verisi gelmeden Finans kesin kâr göstermez (FINANCIAL_RULES.md, eksik kaynak kuralı).
