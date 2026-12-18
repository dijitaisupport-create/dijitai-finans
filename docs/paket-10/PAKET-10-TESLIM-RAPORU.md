# Paket 10 — Müşteri kurulumu, izolasyon taraması, lisans/kota ve felaket kurtarma — teslim raporu

Tarih: 19.12.2026. Dal: `claude/paket-10-kurulum-dayaniklilik` (canlı 71c4f20 üstüne). **Yayında değil.** Canlıya bağlanılmadı.

## Kapsam kararı
Kullanıcı 19.12.2026 01:16 TSİ'de "sıradaki aşamaya geç" yazdı. Paket 10 kapsamı projede tanımlı değildi. Önceki seçenek kartında sıradaki seçenek ve CLAUDE.md §6 adım 8 esas alındı: müşteri kurulumu, lisans ve kotalar, izolasyon, felaket kurtarma.

Şube maliyeti, ürün kârlılığı ve stok bu pakete alınmadı. Stok ve reçetenin kaynağı Holy Cup Master olacak.

## 1. Tüm API uçlarının otomatik taraması
`apps/api/test/paket10-uc-taramasi.test.ts`. Uç listesi uygulamanın yönlendiricisinden okunur (445 uç). Yeni eklenen her uç taramaya kendiliğinden girer.

| Kontrol | Sonuç |
|---|---|
| Oturumsuz erişim | Yalnız gözden geçirilmiş 19 uç açık: sağlık, giriş, kart ve cihaz doğrulama, davet, terminal. Kalan her uç 401 verir. Listede olmayan yeni bir açık uç testi düşürür |
| Patron | Başarılı yanıt yalnız 8 uçta alınır: kendi hesabı, geçiş anahtarı ve özet. Diğer 417 uç 403 veya 4xx verir |
| Şube personeli (yönetici izni yok) | Başarılı yanıt yalnız 12 uçta alınır: kendi ekranları |
| 5xx | Hiçbir rolde, hiçbir uçta yok |
| Müşteri ayrımı | A müşterisinin merkez yöneticisi, B müşterisinin her tablodaki bir kaydının kimliğini 178 parametreli uca gönderdi. Yanıtların hiçbirinde B'nin kimliği veya müşteri kimliği yok. B'nin hiçbir tablosunda satır sayısı değişmedi |

**Bulunan ve düzeltilen hata:** Dijitai Pass işletme logosu ve rengi uçlarına başka müşterinin işletme kimliği gönderilince yanıt 500 dönüyordu. Veri sızmıyordu, çünkü RLS kaydı gizliyordu.
- Logo ve renk uçları artık 404 döndürüyor.
- Genel hata yakalayıcı, Prisma'nın "kayıt bulunamadı" (P2025) hatasını da 500 yerine 404'e çeviriyor.

## 2. Lisans ve kotalar
- Yeni tablo `tenant_plan`, migration `20261231010000_paket_10_plan` (ekleyici, 52→53). Alanlar:
  - işletme, şube, etkin kullanıcı, etkin personel ve belge alanı (MB) sınırları,
  - plan adı ve geçerlilik tarihi.
- **Satır yoksa veya alan boşsa sınırsızdır.** Mevcut davranış değişmez. Sınır değerleri ve fiyatlandırma sizin kararınızdır; hiçbir değer girilmedi.
- Sınır yalnız yeni kayıt açmayı ve pasif kaydı etkinleştirmeyi durdurur. Hata kodu `QUOTA_EXCEEDED`, mesaj Türkçe. Var olan kayıtlar silinmez, kapatılmaz, salt okunur yapılmaz.
- Lisans süresinin dolması yalnız uyarı gösterir, erişimi kapatmaz.
- Uygulama rolü sınırları yalnız okur (RLS ve GRANT SELECT). Sınırları yalnız sunucudaki komut değiştirir:
  `node dist/admin/plan-cli.js --slug <kısa-ad> --sube 12 --kullanici 10 …`
  Komut sahip rolüyle çalışır ve her değişikliği denetim kaydına yazar.
- Ekran: Ayarlar › Sistem durumu › "Lisans ve kullanım". Yalnız merkez yöneticisi görür; patron 403 alır.
- Bilinen sınırlar:
  - Eşzamanlı iki istekte sınır en çok bir kayıt aşılabilir. Ticari eşik olduğu için ek kilit konmadı.
  - Belge alanına yalnız belge tablosu sayılır. Logo ve izin ekleri sayılmaz.

## 3. Yeni müşteri kurulumu
`provision-cli` (müşteri, grup, faaliyetler ve ilk yönetici), kurulum rehberi ve başlangıç kontrol listesi daha önceki paketlerde yapılmış ve testleri var (`provision`, `setup`, `baslangic`). Bu pakette yalnız lisans komutu eklendi.

## 4. Felaket kurtarma
- Kılavuz: `docs/FELAKET-KURTARMA.md`. Senaryolar: hatalı sürüm, tek kayıt hatası, toplu veri hatası ve veritabanı bozulması, sunucu kaybı, R2 erişim kaybı. Belgede RPO/RTO ve açık riskler de var.
- **Bulunan eksik ve düzeltmesi:** `restore.sh` yalnız sahipsiz ve haksız geri yükleme yapıyordu. Bu doğrulama için yeterli, ancak uygulama böyle bir veritabanında çalışamaz.
  - `KEEP_OWNERSHIP=1` kipi eklendi. Sahiplik ve haklar yedekteki gibi gelir; gerekli rollerin varlığı önceden kontrol edilir.
  - Varsayılan kip ve dolu hedefe yazma koruması değişmedi.
- Yerel prova, sentetik pilot verisiyle (14.820 yevmiye):
  1. Şifreli yedek 0,3 sn sürdü.
  2. Yeni veritabanına geri yükleme 1,4 sn sürdü.
  3. `compare-snapshot` GEÇTİ.
  4. Kısıtlı uygulama rolüyle giriş, panel ve yazma çalıştı. Haklar aynen geldi: yevmiye silinemiyor, lisans tablosuna yazılamıyor.
- **Ölçülmedi:** Gerçek sunucu kaybı ve yeni sunucu kurulum süresi.
- **Kritik:** Sunucu tümüyle kaybolursa yedeği yalnız bilgisayarınızdaki sahip anahtarı açar. İkinci güvenli kopyası önerilir.

## 5. Testler (19.12.2026)
| Paket | Sonuç |
|---|---|
| Çekirdek | 253/253 |
| API | 309 geçti, 3 atlandı (67 dosya; yeni `paket10-uc-taramasi` 5, `paket10-lisans` 5). İlk tam çalıştırmada `paket0932`'nin bir testi düştü: test gece yarısından sonra kurulamayan bir saat senaryosu kullanıyordu. Testin saati sabitlendi, dosya 7/7 geçti |
| Uçtan uca | Tam çalıştırma 157/158. Düşen `paket09-son` (mobil) testi hafta sonu çalışınca hafta içi ihtiyacı göremiyordu; test Pazartesi'yi seçecek şekilde düzeltildi ve dosya 6/6 geçti. Yeni `paket10` 2/2 |
| Lint, tip kontrolü, derleme | API ve web temiz; web derlemesi başarılı |
| Ekran | Lisans kartı 390 (açık) ve 1440 (koyu), yatay taşma yok. `/mnt/project-files/paket-10/ekranlar/` |
| Gerçek kullanıcı testi | Yapılmadı |

İki test düzeltmesi ürün hatası değil, saate ve güne bağlı test hatasıydı.

## 6. Yayın
- Migration 52→53, ekleyici.
- Yeni ortam değişkeni ve bağımlılık yok.
- Yayın için `restore.sh` değişikliği de gelir. Haftalık test varsayılan kipi kullandığı için davranışı değişmez.
- Geri dönüş: `release.sh 71c4f20fba170becfe1a5ebccb0915b3028da45b`. Eski kod `tenant_plan` tablosunu kullanmaz.

## 7. Sizin kararınız gereken konular
- Lisans sınırları ve planlar (ticari karar). Şu an herkes sınırsız.
- Sahip anahtarının ikinci güvenli kopyası.
- Gerçek sunucuda felaket kurtarma tatbikatı, ayrı bir yeni sunucu ve yeni veritabanı ile (isteğe bağlı).
