# Pilot şube kurulum listesi

Hazırlanma: 21.12.2026. Kaynak: canlıdaki mevcut yönetim ekranları (Paket 10.2). Yeni geliştirme gerekmez.

**Kurallar**
- Pilot şubeyi siz seçersiniz. Seçim ve açık onayınız olmadan hiçbir şubede özellik açılmaz.
- Her adım yalnız pilot şubede yapılır. Diğer şubelerin ayarları kapalı kalır.
- Canlıda deneme amaçlı finansal kayıt girilmez. İlk gün kayıtları gerçek işlemlerdir.
- Her satırın sonunda "Kim yapar" ve "Kontrol" sütunu doldurulur. Gerçek kullanıcı testi bu listeyle ayrıca gözlemlenir.

| # | Adım | Ekran (menü yolu) | Kim yapar | Kontrol |
|---|---|---|---|---|
| 1 | **Şube seçimi.** Pilot şube, bağlı işletme ve faaliyet türü doğrulanır. | İşletme ve şubeler › İşletme ve şubeler | Siz | Şube doğru işletmeye bağlı, tarih aralığı çakışmıyor |
| 2 | **Şube koordinatları.** Konum girilir. Önerilen: yarıçap 75 m, doğruluk 30 m, en eski konum 60 sn. Konumlu mesai açılır. | Personel ve maaş › Mobil personel › Şube ayarları | Merkez yöneticisi | Şube kapısında telefonla "Mesaiye başla" kabul, 200 m dışında ret |
| 3 | **Personel kartları.** Pilot şubedeki personel kartlarının ad, görev, departman ve şube bağı kontrol edilir. Personel kartı kullanıcı hesabı açmaz. | Personel ve maaş › Personel ve maaş | Finans çalışanı | Her personel tek şubede etkin |
| 4 | **Hesap ve davet.** Telefon kullanacak personele hesap açılır, davet bağlantısı yöneticiden iletilir. | Kullanıcılar | Merkez yöneticisi | Davet kullanıldı, ortak parola yok |
| 5 | **Dijitai Pass eşleştirme.** Kişisel telefon kaydı (merkez onayı veya 24 saatlik tek kullanımlık kod). Kişi başına bir telefon. Hızlı giriş (QR kart + PIN) gerekiyorsa pilot şube için açılır, kartlar üretilir. NFC gerçek donanım olmadan kullanılmaz. | Personel ve maaş › Mobil personel; Personel ve maaş › Hızlı giriş | Merkez yöneticisi | Her personel kendi telefonuyla girdi; Giriş hareketlerinde görünüyor |
| 6 | **Şube yöneticisi yetkileri.** Yalnız seçilen kişiye `branch_manager` izni verilir. | Kullanıcılar | Merkez yöneticisi | Yöneticinin ana ekranında Ekip merkezi açılıyor; personelde açılmıyor |
| 7 | **Kasa yetkileri.** Var olan tüm şube personelinde "kasa vardiyasını aç" izni açık gelir. Kasa açmayacak kişilerden kaldırılır. | Kullanıcılar | Merkez yöneticisi | Yalnız kasa sorumlusu kasa vardiyası açabiliyor |
| 8 | **Departmanlar.** Departman ve görev tanımları, şube ihtiyaç sayıları girilir. | Personel ve maaş › Görev tanımları | Merkez yöneticisi | Departman yeterliliği ekip merkezinde doğru |
| 9 | **Haftalık vardiyalar.** Taslak hazırlanır, gruplar önerilir, yayımlanır. | Şube ana ekranı › Takvim (yönetici); merkezde Kim Nerede | Şube yöneticisi | Personel kendi vardiyasını görüyor; yayın sonrası değişiklik tek bildirim |
| 10 | **Mesai ve mola ayarları.** Geç kalma toleransı (varsayılan 10 dk), aynı anda mola sınırı, planlı mola saatleri. | Personel ve maaş › Mobil personel › Şube ayarları | Merkez yöneticisi | Mola başlat/bitir, aşım yalnız uyarı |
| 11 | **İzin talepleri.** Personel telefondan talep açar, yönetici onaylar veya reddeder; çakışan vardiya açıkça izne çevrilir. | Personel: Şube › İzin; yönetici: Ekip merkezi | Personel, şube yöneticisi | Durumlar doğru, sağlık belgesi yalnız yetkiliye görünüyor |
| 12 | **Günlük kasa ve POS.** Kasa vardiyası açılır, cihaz bazında POS ve Z raporu girilir. | Şube ana ekranı › Gün sonu sihirbazı | Kasa sorumlusu | Beklenen kasa ve sayım farkı doğru |
| 13 | **Masraf ve belge yükleme.** Şubede masraf girilir, belge fotoğrafı eklenir. Kendiliğinden masraf onayı pilotta kapalıdır. | Şube ana ekranı › Masraf | Şube personeli | Belge kaydı bağlı; alan dolarsa "Eksik belgeler"de görünüyor |
| 14 | **Merkez onayı.** Şube masrafları merkezde onaylanır veya iade edilir. | Şube operasyonu › Masraf onayları; Şube belgeleri | Finans çalışanı (onay izni) | Onaylanan masraf yevmiyeye bir kez yazıldı |
| 15 | **Gün sonu.** Kasa sayımı, POS gün sonu, fark açıklaması; merkezde kontrol. | Şube: Gün sonu sihirbazı; merkez: Şube operasyonu › Gün sonu ve nakit | Kasa sorumlusu, finans çalışanı | Fark varsa gerekçeli; bekleyen POS ertesi gün banka girişiyle kapanıyor |
| 16 | **Patron özet ekranı.** Patron hesabı yalnız izinli kapsamla açılır, /ozet'e yönlenir. | Raporlar › Patron Özeti önizleme (merkez); patron girişi | Merkez yöneticisi | Satır detayı, isim, maaş görünmüyor; eksik kaynak işaretli |

**İlk gün gözlem kaydı** (her görev için): görev başarısı, yardım ihtiyacı, süre, hata ve tıklama sayısı. Vardiya
değişiminde Giriş hareketlerinden dakika başına en yüksek giriş sayısı not edilir (Nginx sınırı önerisi için).

**Sizden gereken kararlar:** pilot şube, şube koordinatı, kasa yetkisi verilecek kişiler, şube yöneticisi, hızlı giriş
açılacak mı.
