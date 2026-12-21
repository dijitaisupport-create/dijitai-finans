# Pilot 01 — Onnumara Cafe Haliç: ilk kurulum raporu

Hazırlanma: 21.12.2026. Canlı sürüm `44250b1`, 55 migration. Bu rapor canlıda yapılan **salt okunur** kontrole dayanır;
canlıda hiçbir kayıt açılmadı veya değiştirilmedi. Pilot onayı: 21.12.2026 17.56 TSİ (yalnız bu şube, Zeki Eres ve Yakup Öztaş).

## 1. Özet

| Konu | Durum |
|---|---|
| Şube ve işletme eşleşmesi | **Kayıt yok.** Canlıda hiç işletme, şube ve şube-işletme bağı yok. İlk kez açılacak; mükerrer kayıt riski yok |
| Hukuki şirket | **Kayıt yok.** Unvan bilinmiyorsa "doğrulanmadı" olarak açılır, resmî çıktı üretilmez |
| Doğrulanmış koordinat | Google Haritalar kaydı: **41.0466619, 28.9411513** (yerinde ölçülmedi) |
| Personel kayıtları | **Kayıt yok** (Zeki Eres, Yakup Öztaş) |
| Kullanıcı hesabı | Yok. Canlıda yalnız 1 merkez yöneticisi hesabı var |
| Yetki matrisi | Kod tarafı hazır ve sunucuda zorlanıyor (bkz. §4); hesaplar açılınca uygulanacak |
| Dijitai Pass kart | Kart stoku 0. **Gerçek NFC kart doğrulayıcısı yazılımda henüz yok** (bkz. §5) |
| Kasa ve POS | **Kayıt yok** (kasa, banka, POS cihazı 0) |
| Etkinleştirilen özellik | **Yok.** Şube ayarı 0 satır; OCR kapalı; NFC simülatörü üretimde kapalı |
| Departman | 0 (görev tanımı 12, vardiya şablonu 8 hazır; şablonlarda mola 0 dk) |
| Masraf kategorisi | 21 etkin kategori hazır |
| Merkez onay yetkilisi | Yalnız 1 kişi (merkez yöneticisi). O hesap yoksa onaylar bekler |

## 2. Konum

| Alan | Değer |
|---|---|
| Google'daki ad | Onnumara Haliç Restoran&Cafe |
| Adres | Sütlüce Mah. Karaağaç Cad. No:1A, Vapur İskelesi yanı, Beyoğlu/İstanbul |
| Koordinat | 41.0466619, 28.9411513 (paylaşım bağlantısının işaret ettiği Haritalar kaydı) |
| Başlangıç ayarı | Yarıçap 75 m, doğruluk 30 m, konum yaşı 60 sn |

- Bu nokta Google'ın iğnesidir, şubede ölçülmedi. İlk gün kapı önünde, salonun en uç noktasında ve 200 m dışında telefonla
  denenir; sonuçlar §9'a yazılır.
- İskele ve su kenarı olduğu için GPS sapması olabilir. İçeride doğruluk 30 m'yi sık aşarsa doğruluk sınırını 40–50 m'ye
  çıkarmak, yarıçapı değiştirmeden önce önerilir. Karar ölçümden sonra verilir.
- Sürekli konum takibi yoktur: konum yalnız "Mesaiye başla" ve (açıksa) "Mesaiyi bitir" anında bir kez alınır, ham
  koordinat saklanmaz; yalnız sonuç (içeride/dışarıda, mesafe aralığı) kaydedilir.

## 3. Sizden gereken bilgiler (tahmin edilmedi)

1. Şubenin bağlı olacağı **işletme** adı ve kısa adı; **resmî unvan** (bilinmiyorsa "doğrulanmadı").
2. Şubenin sistemdeki **adı ve kısa kodu**, şube-işletme bağının **başlangıç tarihi**.
3. **Zeki Eres** ve **Yakup Öztaş**: görev (listeden: Şube müdürü, Barista, Kasiyer, Garson…), departman, işe başlama tarihi,
   haftalık hedef çalışma süresi, giriş hesabı için **e-posta**. Maaş alanını siz ekrandan girin (bana iletmeyin).
4. Şubede kullanılacak **departmanlar** (ör. Bar, Salon, Mutfak) ve departman başına gereken kişi sayısı.
5. **Kasa** adı, **gerçek açılış bakiyesi** ve tarihi.
6. **POS cihazları:** banka, paranın geçtiği banka hesabı, komisyon oranı, hesaba geçiş süresi (gün).
7. **Yemek kartı** ve diğer tahsilat kanalları (hangileri kullanılıyor).
8. **Mola süreleri** ve vardiya saatleri (şablonlarda mola 0 dk).
9. Elinizdeki **NFC kartların türü ve adedi**, şubede kullanılacak telefon/tablet ve varsa kart okuyucu modeli.
10. İkinci bir **onay yetkilisi** olacak mı (şu an yalnız siz onaylayabiliyorsunuz).

### Gelen bilgiler (21.12.2026 19.23 TSİ)
- İşletme: **Kutsal Turizm** (resmî unvan doğrulanmadı). Şube: **Onnumara Cafe**, kısa kod **on-halic**.
- Kasa açılış bakiyesi ve mola süreleri **01.01.2027 kurulumunda** girilecek; o zamana kadar kasa bakiyesi girilmez.

## 4. Yetki matrisi (sunucuda zorlanan kurallar)

| Yetki | Zeki Eres (şube yöneticisi + kasa) | Yakup Öztaş (şube personeli) |
|---|---|---|
| Kendi şubesinde ekip, vardiya hazırlama/yayımlama, departman ve görev takibi | Evet (`branch_manager`) | Hayır |
| Mesai/mola takibi, izin taleplerini inceleme | Evet; **kendi iznine karar veremez** (sunucu reddeder) | Yalnız kendi mesai, mola, izin talebi |
| Kasa vardiyası açma, kasa teslim alma/devretme, gün sonu, POS ve Z raporu | Evet (`branch_cash`); **kasayı kendine devredemez** | **Hayır** (sunucu 403 döndürür) |
| Şube masrafı oluşturma, belge yükleme | Evet | Evet (kasadan ödeme hariç; "Cebimden" seçeneği) |
| Masrafı kesinleştirme/onaylama | **Hayır** (yalnız merkez, `approve`) | Hayır |
| Başka şube, maaş, SGK, banka/IBAN, gizli özlük | **Hayır** | Hayır |
| Merkez finans kaydı değiştirme, kendi yetkisini değiştirme | **Hayır** (kullanıcı yönetimi yalnız merkez yöneticisinde) | Hayır |

Kasa, şube yönetimi, onay ve kullanıcı yönetimi izinlerini yalnız merkez yöneticisi verebilir; yeni hesaplar izinsiz başlar.

## 5. Dijitai Pass ve NFC — önemli bulgu

- Yazılımdaki NFC altyapısı **NTAG 424 DNA** kartlar için tasarlandı (kartın kendi anahtarıyla ürettiği imza + sayaç; çip
  numarası tek başına kabul edilmez). Ancak bu kart türü için **gerçek doğrulayıcı henüz yazılmadı ve gerçek kartla
  denenmedi**. Üretimde NFC kart okutması bugün "Gerçek NFC doğrulayıcı hazır değil" ile reddedilir. Test ortamındaki
  simülatör üretimde kapalıdır.
- Bu nedenle **NFC şu an birincil giriş yöntemi olarak kullanılamaz**. Çalışan yöntemler:
  - **Kişisel telefon (Dijitai Pass telefon kaydı):** personel kendi telefonunu kaydeder, merkez onaylar; mesai ve mola
    telefon imzası ve konumla yapılır.
  - **QR kart + 6 haneli PIN:** şubedeki yetkili cihazda (tablet/telefon) okutulur.
- Kart okutma tek başına kritik işlemi yetkilendirmez: her okutmada PIN istenir; kasa açılışı ve teslimde kör sayım ve
  mevcut ek doğrulama kuralları geçerlidir.

### Cihaz uyumluluğu

| Cihaz | Kişisel telefon (mesai/mola) | QR kart + PIN | NFC kart |
|---|---|---|---|
| Android (Chrome) | Destekleniyor | Destekleniyor (kamera) | Web NFC ile okunabilir; **doğrulayıcı yok, kullanılamaz** |
| iPhone (Safari) | Destekleniyor | Destekleniyor (kamera) | **Desteklenmiyor** (Safari'de Web NFC yok) |
| Ortak şube terminali (tablet/PC) | — | Destekleniyor | Klavye gibi çalışan USB/Bluetooth okuyucu ile okunabilir; **doğrulayıcı yok** |

**Karar (21.12.2026 19.21 TSİ):** pilot kişisel telefon ve QR kart + PIN ile başlar; NFC gerçek kartlar gelince ayrı çalışma olarak ele alınır.

NFC'nin çalışması için: NTAG 424 DNA kartlar, kartlara anahtar yazma (NXP TagXplorer/TagWriter benzeri araçla), sunucu
doğrulayıcısının yazılması ve gerçek kartla test. Bu yeni geliştirmedir; kararınız beklenir.

## 6. Fiziksel olarak yapmanız gerekenler

1. §3'teki bilgileri iletin (maaşı ekrandan siz girin).
2. Şubede kullanılacak **ortak cihazı** belirleyin (tablet veya telefon, şarjı ve internet bağlantısı sabit).
3. Zeki Eres ve Yakup Öztaş'ın **kendi telefonları** hazır olsun (iPhone veya Android; konum izni verilecek).
4. QR kartlar için **yazıcı** (kart veya A4 baskı) hazır olsun; kartlar atamadan sonra basılır.
5. NFC için: elinizdeki kartların türünü kontrol edin (kart üstünde veya satın alma belgesinde "NTAG 424 DNA" yazmalı).
   Okuyucu varsa modelini iletin. Gerçek kartla test edilmeden NFC "çalışıyor" sayılmaz.
6. İlk gün şubede 30 dakika ayırın: telefon kaydı, PIN belirleme, kapı önünde ve 200 m dışında konum denemesi.

## 7. Kurulum sırası (bilgiler gelince, yalnız bu şube ve iki kişi)

1. İşletme (+ hukuki eşleme "doğrulanmadı"), şube, şube-işletme bağı.
2. Departmanlar; iki personel kartı (görev, departman, yönetici: Yakup → Zeki).
3. Kullanıcı hesapları davetle: Zeki `branch_manager` + `branch_cash`; Yakup izinsiz. İzinler tek tek kontrol edilir.
4. Kasa hesabı ve açılış bakiyesi (gerçek değer), POS cihazları ve bekleyen POS hesabı.
5. Şube ayarı: personel paneli, koordinat ve konumlu mesai; hızlı giriş (QR + PIN) yalnız bu şubede.
6. Ortak cihaz eşleştirme, telefon kayıtları, QR kart atama ve PIN.
7. Haftalık vardiya taslağı ve yayın (Zeki).

## 8. Pilot başlangıç kontrol listesi

- [ ] §3 bilgileri alındı, kayıtlar açıldı, mükerrer kayıt yok
- [ ] İki hesabın izinleri tek tek kontrol edildi (§4)
- [ ] Yakup kasa açmayı denediğinde reddedildi
- [ ] Konum: kapı önünde kabul, 200 m dışında ret (gerçek telefonla)
- [ ] Telefon kaydı ve mesai/mola iki kişide çalıştı
- [ ] QR kart + PIN ortak cihazda çalıştı
- [x] NFC: yöntem kararı verildi (telefon + QR+PIN); NFC gerçek kartla test edilmeden kullanılmıyor
- [ ] Kasa açılış bakiyesi gerçek sayımla girildi
- [ ] OCR kapalı, otomatik masraf onayı kapalı, diğer şubelerde ayar yok

## 9. Saha ölçüm kaydı (7 gün)

| Gün | QR giriş deneme/başarı | Telefon giriş deneme/başarı | Ortalama giriş süresi | Konum reddi | Yardım istenen işlem | Kasa/POS farkı | Bekleyen onay | Eksik belge | Arayüz hatası | Sunucu/yedek |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | | | |

Her kullanıcı geri bildirimi ayrı satıra, tarih ve kişiyle yazılır. Kritik güvenlik, veri bütünlüğü veya mali kayıt
hatasında ilgili pilot işlemi durdurulur; diğer şubeler etkilenmez.
