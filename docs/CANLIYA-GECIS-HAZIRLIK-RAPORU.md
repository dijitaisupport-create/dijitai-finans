# 1 Ocak 2027 canlıya geçiş — genel hazırlık raporu

Kontrol: 21.12.2026 ~19.55 TSİ. Sunucuda yalnız okuma yapıldı; hiçbir şey değiştirilmedi. Canlı sürüm `44250b1`, 55 migration.

## Sonuç

Yazılım ve sunucu hazır. Engel teknik değil: **canlı sistemde işletme, şube, personel, kasa ve banka kaydı yok.**
Bu kayıtlar 1 Ocak'tan önce girilmeli.

## Öncelikli konular

| # | Konu | Durum | Ne yapılmalı |
|---|---|---|---|
| 1 | Canlı kayıtlar | **Sorun** | İşletme, şube, personel, kasa/banka, POS, cari 0. Tek kullanıcı merkez yöneticisi. Kayıtlar Aralık sonuna kadar girilmeli; açılış bakiyeleri 1 Ocak sayımıyla |
| 2 | Arıza uyarısı | Dikkat | E-posta/telefon bildirimi kurulu değil. Yedek hatası yalnız uygulama içinde görünür, sunucu durursa haber gitmez. SMTP bilgisi ekrandan girilmeli; isteğe bağlı dış erişilebilirlik izleyicisi |
| 3 | Tek yönetici | Dikkat | İkinci merkez yöneticisi ve en az bir onay yetkilisi tanımlanmalı |
| 4 | Geri yükleme testi | Dikkat | Son başarılı test 14.15 (55 migration'dan önce). Yeni yapıyla ilk otomatik test 22.12 04.30; sonucu kontrol edilecek |

## Tüm kontroller

| Alan | Sonuç |
|---|---|
| Sürüm ve sağlık | Sorun yok — 44250b1, 55 migration, yanıt ~0,2 sn |
| Servisler ve zamanlayıcılar | Sorun yok — yeniden başlama 0, dört zamanlayıcı başarılı |
| Hatalar (24 saat) | Sorun yok — 5xx 0, 429 0; "bulunamadı" isteklerinin çoğu otomatik tarayıcı |
| TLS sertifikası | Sorun yok — 12.03.2027'ye kadar, otomatik yenileme açık |
| Saat | Sorun yok — NTP eşitli, sunucu ve uygulama İstanbul; veritabanı UTC saklar |
| Kaynaklar | Sorun yok — en yüksek CPU %45,8, en az 7,2 GB boş bellek, disk %13 |
| Yedekler | Sorun yok — 23 günlük + 4 saatlik yedek başarılı ve R2'de doğrulandı; R2'de 52 günlük dosya |
| Veritabanı | Sorun yok — 16 MB, bağlantı kullanımı düşük, kilitlenme yok, hak denetimi geçti |
| Güvenlik | Sorun yok — bekleyen güvenlik güncellemesi yok, yalnız 22/80/443 açık, parolayla SSH kapalı, saldırı engelleyici çalışıyor |
| Uygulama ayarları | Dikkat — üretim kipi, OCR kapalı, şifreleme anahtarı var; SMTP ve VAPID yok |
| Holy Cup | Sorun yok — servisler ve veritabanı çalışıyor, yeniden başlama 0 |
| Kod: yıl geçişi | Sorun yok — sabit yıl yok; 31 Aralık 23.59 / 1 Ocak 00.00 ve farklı saat dilimi testleri geçti |
| Testler (21.12) | API 350/350, uçtan uca 160/160, tip ve lint geçti |

Test edilmedi: oturum açılmış ekranlar canlıda, gerçek telefonda QR+PIN ve konum doğrulaması.

## 1 Ocak'a kadar kontrol listesi

- [ ] İkinci merkez yöneticisi hesabı (ortak parola yok, davetle)
- [ ] SMTP bilgisi Entegrasyonlar ekranından girildi, test e-postası alındı; arıza uyarı adresi belirlendi
- [ ] 22.12 04.30 geri yükleme testi başarılı
- [ ] Tüm işletmeler (hukuki unvan doğrulanmadıysa "doğrulanmadı"), şubeler ve şube-işletme bağları girildi
- [ ] Kasa ve banka hesapları, POS cihazları ve bekleyen POS hesapları girildi
- [ ] Cariler ve açık borç/alacaklar (Kurulum rehberi › açık kalemler)
- [ ] Personel kartları; şube personeli hesapları davetle; kritik izinler tek tek
- [ ] Patron hesabı yalnız izinli kapsamla
- [ ] Kurulum rehberinde başlangıç tarihi 2027-01-01
- [ ] Onnumara Haliç: telefon kaydı, QR+PIN ve konum sahada bir kez denendi (gerçek finansal kayıt girmeden)

## 1 Ocak günü

- [ ] Her kasa için gerçek açılış sayımı ve bankalar için 31.12 kapanış bakiyesi (açılış bakiyesi gelir yazılmaz)
- [ ] Onnumara Haliç mola süreleri ve kasa açılışı
- [ ] Gün sonunda: Grup Finans Paneli, Sistem durumu (yedek, kurtarma noktası), Eksik belgeler kontrolü
