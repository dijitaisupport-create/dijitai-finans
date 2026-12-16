# Paket 08 — Bir günlük kabul senaryosu (4 rol)

Amaç: şube personelinin telefondan nakit, POS, masraf ve gün sonu işlemlerini; merkezin bu kayıtları
kontrol edip deftere yazmasını; patronun yalnız toplamları görmesini tek bir günde uçtan uca denemek.
Senaryo **yalnız geliştirme veya ayrı test ortamında** ve sentetik verilerle çalıştırılır. Canlıda
sahte kayıt oluşturulmaz. Tutarlar TL, vergi etkisi hariçtir.

Otomatik karşılığı: `apps/api/test/gun-sonu-pos.test.ts`, `apps/api/test/sube-ocr-odeme.test.ts`,
`apps/web/e2e/gun-sonu-sihirbazi.mobil.spec.ts`, `apps/web/e2e/sube-paneli.spec.ts`. Otomatik
testlerin geçmesi gerçek kullanıcı testi sayılmaz; aşağıdaki "Gözlem" sütunları gerçek kişilerle
doldurulmalıdır.

## Roller ve hazırlık

| Rol | Hesap | Cihaz |
|---|---|---|
| Şube personeli | QR bağlantısıyla giriş yapan şube hesabı | Telefon (360–390 px) |
| Merkez finans çalışanı | Finans çalışanı, şube onayı izni | Masaüstü |
| Merkez yöneticisi | Merkez yöneticisi (onay ve dönem yönetimi) | Masaüstü veya tablet |
| Patron | Patron, kapsamı tanımlı | Telefon |

Hazırlık (merkez yöneticisi, Ayarlar › Şube ayarları):
1. Şubenin kasa hesabı ve "Bekleyen POS" hesabı var.
2. Şubede 3 POS cihazı tanımlı: Kasa POS (…01), Paket POS (…02), Teras POS (…03). Her birinde banka,
   hedef hesap, komisyon oranı (%2,5) ve vade (1 gün) girili.
3. Kendiliğinden masraf onayı **kapalı** (pilot kuralı).
4. OCR'ın açık mı kapalı mı olduğu not edilir. Senaryo iki durumda da tamamlanmalıdır.

## Gün akışı

| # | Saat | Rol | Adım | Beklenen sonuç | Gözlem |
|---|---|---|---|---|---|
| 1 | 08:30 | Şube | QR ile giriş, "Vardiyayı aç", açılış sayımı 5.000 | Ana ekranda "Vardiya sizde" ve sıradaki iş görünür | |
| 2 | 12:00 | Şube | "Masraf gir" › fotoğraf çek veya elle 2.500, "Şube kasasından" | Masraf merkez onayına gider; kasa henüz düşmez | |
| 3 | 12:05 | Şube | Aynı fişi ikinci kez gönderir | "Bu belge daha önce gönderildi" uyarısı; ikinci çıkış oluşmaz | |
| 4 | 13:00 | Şube | Şirket kartıyla ödenen 900 TL masraf | Onaydan sonra da şube kasası değişmez | |
| 5 | 14:00 | Merkez finans | Şube onayları › 2.500 ve 900 masrafı onaylar | Kasa 2.500 azalır; 900 kasa dışı gider (tahakkuk) | |
| 6 | 17:00 | Şube | "Nakit teslim et" 20.000 (sayımdan önce) | Teslim kaydı gönderilir | |
| 7 | 22:30 | Şube | "Gün sonu gir" › Satışlar: nakit 25.000; Kasa POS 32.500, Paket POS 18.750, Teras POS 12.000 | Canlı toplam POS 63.250, genel 88.250. Boş alan 0 sayılmaz | |
| 8 | 22:33 | Şube | Belgeler: Z raporu fotoğrafı; POS kapanış raporu yoksa gerekçe ("cihaz kâğıdı bitti") | Eksik belge gerekçesiz geçilemez; OCR kapalıyken de adım tamamlanır | |
| 9 | 22:35 | Şube | Kör sayım: 7.450 | Beklenen tutar ekranda **gösterilmez** | |
| 10 | 22:36 | Şube | Kontrol › "Günü kapat ve gönder" (iki kez hızlı dokunma dahil) | Tek gönderi oluşur; ikinci dokunuş yeni kayıt yaratmaz | |
| 11 | 23:10 | Merkez finans | Şube gün sonları › Bekleyenler › İncele | Beklenen 7.500, sayım 7.450, fark −50; sayım öncesi teslim 20.000 ayrı satırda; eksik belge işaretli | |
| 12 | 23:15 | Merkez finans | Eksik belgeyi gerekçeyle kapatır, "Satış kararı ver" › Satışları yaz | Gelir 88.250; kart satışları Bekleyen POS'ta, cihaz bazında | |
| 13 | 00:20 | Merkez yöneticisi | Gece yarısından sonra kasa sayım farkını (−50) onaylar | Fark gün sonu gününe (dünkü tarihe) yazılır, bugüne değil | |
| 14 | 00:21 | Merkez yöneticisi + finans | Aynı gün sonunu iki kişi aynı anda onaylar | Biri başarılı, diğeri "zaten karara bağlandı" yanıtı alır | |
| 15 | Ertesi gün | Merkez finans | Banka hareketi: Kasa POS 10.000 için 9.750 giriş | Komisyon 250 bir kez; Bekleyen POS o kadar kapanır; aynı ekstre tekrar yüklenirse değişiklik yok | |
| 16 | Ertesi gün | Patron | /ozet | Yalnız toplamlar: dönem geliri, gider, sonuç, kullanılabilir nakit. Fiş, isim, açıklama yok | |
| 17 | Ertesi gün | Patron | Şube gün sonu ayrıntı adresini doğrudan açar | Sunucu reddeder; yanıtta hassas alan yok | |
| 18 | Herhangi | Şube | Başka şubenin gün sonu adresini açar | Sunucu reddeder | |

## Sınır durumları (ayrı denenir)

- Teslim sayımdan **sonra** yapılırsa beklenen kasa 27.500 olur (teslim sayımı etkilemez).
- Teslim hiç yoksa beklenen kasa 27.500, sayım 27.500 ise fark 0.
- Aynı gün iki vardiya: ilk vardiya "Vardiyayı devret" ile kapanır; gün sonu tek rapordur. Gün sonu
  gönderildikten sonra kalan vardiya yalnız sayımla kapanır.
- 1.250 TL fiş, kasa 15.000: onaydan önce kasa 15.000, onaydan sonra 13.750. Aynı tutarlı ama farklı
  iki fiş ret edilmez, inceleme önerisi alır.
- Personelin kendi cebinden ödediği masraf şube kasasını düşürmez (personele borç doğar).
- Veresiye masraf onayında cari zorunludur.

## Ölçüm (gerçek kullanıcı testi için)

Her rol için kaydedilecekler: görevi yardım almadan tamamladı mı, süre, hata sayısı, dokunma sayısı,
takıldığı adım. 3–5 kişiyle başlanır; örneklem küçükse genelleme yapılmaz. Bu belgeyi doldurmadan
"gerçek kullanıcı testi yapıldı" denmez.
