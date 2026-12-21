# Pilot uygulama aşamaları

Hazırlanma: 21.12.2026. Kurulum adımları `PILOT-KURULUM-LISTESI.md` içindedir; bu belge saha testini üç aşamaya böler.

## Başlamadan önce kesinleşecekler (sizinle)

| Karar | Durum |
|---|---|
| Pilot şube | Bekliyor |
| Pilotta yer alacak personel listesi (ad, görev, departman) | Bekliyor |
| Şube yöneticisi | Bekliyor |
| Kasa yetkisi verilecek kişiler (kasa açma, kasa teslim alma) | Bekliyor |
| Masraf onayı ve kesinleştirme yapacak merkez kullanıcıları | Bekliyor |
| Hızlı giriş (QR kart + PIN) açılacak mı | Bekliyor |

**İzin kontrolü:** Pilot şubede hiçbir izin toplu açılmaz. Her kişi için Kullanıcılar ekranında satır satır kontrol edilir
ve aşağıdaki tabloya işlenir. Yeni hesaplarda kasa, şube yönetimi ve onay izinleri kapalı başlar; yalnız merkez yöneticisi verir.

| Kişi | Rol | Şube | Şube yöneticisi | Kasa | Merkez onayı | Kontrol eden | Tarih |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

## Aşama A — Personel ve şube yönetimi

| Konu | Saha görevi | Geçti ölçütü |
|---|---|---|
| Personel hesapları | Davetle hesap açılır, ilk parola kişi tarafından belirlenir | Ortak parola yok, her kişi kendi hesabıyla girer |
| Departmanlar ve görevler | Departman ihtiyaç sayıları girilir | Ekip merkezinde departman yeterliliği doğru |
| Vardiya planı | Yönetici haftalık taslağı hazırlar ve yayımlar | Personel kendi vardiyasını görür |
| Mesai ve mola | Mesaiye başla/bitir, molaya çık/bitir | Süreler doğru; şube dışında başlatma reddedilir |
| İzin yönetimi | Personel talep açar, yönetici karar verir | Durumlar doğru; çakışan vardiya açıkça izne çevrilir |
| Ekip merkezi | Yönetici sayaçlardan filtreli listeye geçer | Sayılar listeyle aynı |
| Dijitai Pass | Kişisel telefon eşleşir; hızlı giriş açıksa QR kart + PIN | Her giriş Giriş hareketlerinde görünür |

**Konum:** Şube koordinatı, yarıçap (öneri 75 m) ve doğruluk sınırı (öneri 30 m) yalnız pilot şubede, gerçek telefonla
kapı önünde ve 200 m dışında denenir. Sonuç kaydedilmeden diğer şubelere uygulanmaz.

**NFC:** Gerçek kart ve okuyucuyla test edilmeden çalışıyor kabul edilmez. Pilotta QR kart + PIN veya kişisel telefon kullanılır.

## Aşama B — Finansal operasyon

| Konu | Saha görevi | Geçti ölçütü |
|---|---|---|
| Kasa açılışı | Kasa yetkili kişi açılış sayımını girer | Yetkisiz kişi kasa açamaz |
| Nakit satış | Gün içi nakit satışlar | Beklenen kasa doğru |
| POS satış | Cihaz bazında POS gün sonu | Bekleyen POS ertesi gün banka girişiyle kapanır, komisyon bir kez |
| Günlük masraf | Şubede masraf girişi | Otomatik onay kapalı; merkez onayına düşer |
| Belge yükleme | Masrafa fotoğraf eklenir | Belge kayda bağlı; eksikse Eksik belgeler listesinde |
| Kasa sayımı | Kör sayım | Fark gerekçeli kaydedilir |
| Gün sonu | Sihirbaz tamamlanır | Z raporu, POS ve kasa tutarlı |
| Merkez onayı | Finans çalışanı onaylar veya iade eder | Onaylanan masraf yevmiyeye bir kez yazılır |

Canlıda deneme amaçlı finansal hareket girilmez; Aşama B yalnız gerçek gün işlemleriyle yürütülür.

## Aşama C — Yönetici kontrolü

| Konu | Kontrol | Geçti ölçütü |
|---|---|---|
| Şube performansı | Pilot şubenin günlük sonuçları | Rakam kaynak kayda kadar izlenebilir |
| Kim Nerede | Anlık mesai/mola durumu | Sahadaki durumla aynı |
| Bekleyen onaylar | Masraf ve izin kuyruğu | Gecikme yok |
| Eksik belgeler | Belgesiz masraflar | Liste doğru, belge sonradan eklenince kapanır |
| Finansal özetler | Grup Finans Paneli | Maliyet eksikse kâr kesin gösterilmez |
| Patron paneli | Patron hesabı /ozet | Satır detayı, isim, maaş görünmez |

## Gözlem kaydı

Her görev için: görev başarısı, yardım ihtiyacı, süre, hata ve tıklama sayısı. Vardiya değişiminde dakika başına en
yüksek giriş sayısı (Nginx sınırı önerisi için). Otomasyon testi gerçek kullanıcı testi yerine geçmez.

## Değişmez kurallar

OCR kapalı. Otomatik masraf onayı kapalı. Müşteri lisansları sınırsız. Canlıya sahte finansal hareket yok. Holy Cup'a
dokunulmaz. Onayınız olmadan şube özelliği açılmaz.
