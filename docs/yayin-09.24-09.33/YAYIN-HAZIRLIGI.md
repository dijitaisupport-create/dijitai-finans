# Birleşik yayın hazırlığı — 09.24–09.33 (41a8b65 → claude/paket-09-33-personel-operasyon)

Durum: **YAYINDA** 18.12.2026 23:37 TSİ (71c4f20, kullanıcının "yeni sürümü yayınla" onayıyla). Yedekler finans_finans_prod_20261218T203403Z ve T203652Z (R2 doğrulandı); ön kontrol, karşılaştırma ve yayın sonrası kontroller geçti.
Hazırlayan: Claude, 18.12.2026. Canlı sunucuya ve canlı veritabanına bağlanılmadı.

## 1. Kapsam

| Paket | İçerik | Commit |
|---|---|---|
| 09.24–09.29 | Mobil personel paneli, kayıtlı telefon, konumlu mesai, Dijitai Pass envanteri, sorumluluk/zimmet listesi, günlük görevler, beklenen teslimat | db9f51f |
| 09.30 | Kasa vardiyası izni (`branch_cash`), biyometri önerisi kaldırıldı, NFC Dijitai Pass, sevkiyat QR, terminal teslimi, Holy Cup Master sözleşmesi | 4b4cc03 |
| 09.32 | Şube yöneticisi ekip merkezi, vardiya grupları, departman ihtiyacı, sorumluluk dağılımı, merkez şube takibi | 415083b |
| 09.33 | Gerçek mola, personel izin merkezi, vardiya değiş tokuşu, personel detayı, uyarı seviyeleri | 78922c9 |
| Hazırlık | Merkezden geç kalma toleransı ve aynı anda mola sınırı ayarı (Personel › Mobil personel › Şube ayarları) | bu dal |

- Migration: 4 ekleyici migration, canlı 48 → 52.
- Yeni bağımlılık: `decimal.js` (API).
- Yeni ortam değişkeni: `NFC_SIMULATOR`. Üretimde tanımlanmaz; `on` verilirse API başlamaz.
- Ücretli veya harici hizmet yok. OCR kapalı kalır.

## 2. Yerel yayın provası (18.12.2026)

Canlı 41a8b65 koduyla sentetik veritabanı kuruldu. Pilot verisi: 14.820 yevmiye, 70 personel, 10 şube. Canlıya benzer ek kayıtlar eklendi:
- yayımlanmış bir vardiya haftası (gece yarısını geçen vardiya dahil),
- tamamlanmış, açık ve gelmedi çalışma kayıtları,
- iki şube personeli hesabı,
- metin departmanlı 20 personel,
- iki şube ayarı.

Ardından yeni dalın migration'ları `prisma migrate deploy` ile uygulandı.

| Kontrol | Sonuç |
|---|---|
| Migration süresi | 1,3–3,6 sn (4 migration) |
| `deploy/scripts/snapshot.sql` + `compare-snapshot.sh` (ön kontrol betiğinin kullandığı karşılaştırma) | **KARŞILAŞTIRMA GEÇTİ**, 61 bakiye/karma satırı aynı |
| Var olan 99 tablonun satır sayısı | Hiçbiri değişmedi |
| Yevmiye, yevmiye satırı, stok hareketi, kasa sayımı (tam satır karması) | Aynı |
| Çalışma kaydı, vardiya, personel, kullanıcı (eski sütunlar) | Aynı. Yalnız yeni sütunlar eklendi |
| Yeni tablolar | 21. Yalnız `department` dolu: metin departmanlardan 2 kayıt üretildi ve 20 personel bağlandı |
| Şube özellik anahtarları (hızlı giriş, mobil panel, konum, görev) | Hepsi kapalı |
| Mola sınırı | Boş (uyarı yok) |
| Açık manuel mesai kaydı | Korundu, `source=MANAGER` |
| `branch_cash` izni | Var olan tüm şube personeli hesaplarına eklendi (2/2). Diğer roller değişmedi |
| Yeni kod duman testi (migrated veritabanı) | giriş, panel, aylık panel, Kim Nerede, puantaj 200; patron özeti 200; patron Kim Nerede 403 |
| Eski kod 41a8b65 duman testi (geri dönüş) | Aynı uçlar aynı sonucu verdi |
| Eski kod tam API paketi 52 migration'lı şemada | 249/249 (09.33 teslim raporu) |

Prova veritabanı yalnız yerelde kuruldu, iş bitince silindi.

## 3. Yayın sırası (onay verildiğinde)

1. `sudo deploy/scripts/preflight.sh <commit>`. "ÖN KONTROL GEÇTİ" görülmeden devam edilmez.
2. `sudo deploy/scripts/release.sh <commit>`.
3. Yayın sonrası kontroller (salt okunur):
   - Migration sayısı 52 olmalı.
   - `branch_setting` üzerinde `quickLoginEnabled`, `staffMobileEnabled`, `geoClockEnabled` ve `tasksEnabled` değerlerinin hepsi false olmalı.
   - Ortamda `NFC_SIMULATOR` tanımlı olmamalı.
   - `OCR_ENABLED=off` kalmalı.
4. Snapshot karşılaştırması ve sağlık kontrolü yapılır. Holy Cup servisleri çalışıyor olmalı.
5. Geri dönüş: `release.sh 41a8b657c442984fc2aff098f90a1a3d682b6ab0`. Şema ekleyici olduğundan eski kod yeni şemada çalışır. Dönmeden önce:
   - Mobil kaynaklı açık mesai varsa kapatılmalı.
   - Eski Kullanıcılar ekranı kaydedildiğinde `branch_cash` izni düşer. Bu yüzden dönüşte kullanıcı kaydı yapılmamalı ya da izin yeniden verilmeli.

## 4. Pilot şube açılış listesi

Yayın sonrası her şey kapalı başlar. Pilot şube için sırayla:

1. **Kasa izni kararı.** Migration, var olan tüm şube personeline "kasa vardiyasını aç" iznini verir (eski davranışı korumak için). Kasa açmayacak kişilerden bu izin Kullanıcılar ekranından kaldırılmalı.
2. **Departman ve görev tanımları** (Personel › Görev tanımları). Metin departmanlar otomatik bağlanır, yine de kontrol edilmeli.
3. **Pilot şubenin ayarları** (Personel › Mobil personel › Şube ayarları):
   - Personel paneli açılır.
   - Şube koordinatı girilir. Önerilen değerler: yarıçap 75 m, doğruluk 30 m, en eski konum 60 sn.
   - Konumlu mesai açılır.
   - Geç kalma toleransı girilir (varsayılan 10 dk).
   - İstenirse aynı anda mola sınırı girilir.
4. **Personel hesapları.** Telefon kullanacak her personelin etkin hesabı olmalı. Davet bağlantısı yönetici tarafından iletilir.
5. **Telefon kaydı.** Merkez onaylar ya da 24 saatlik tek kullanımlık kodla kaydedilir. Kişi başına bir telefon.
6. **Haftalık vardiya.** Taslak hazırlanıp yayımlanır. Gruplar otomatik önerilir.
7. **Şube yöneticisi.** `branch_manager` izni verilir. Ekip merkezi şube ana ekranında açılır.
8. **Günlük görevler** isteğe bağlıdır. Görev kuralları tanımlandıktan sonra açılır.
9. **İlk gün sahada denenecekler:**
   - Mesaiye başla ve bitir.
   - Mola.
   - İzin talebi.
   - Şube dışında başlatma reddi.
   - Yönetici ekranındaki sayaçlar.

   Sonuçlar ve hatalar kaydedilmelidir. Gerçek kullanıcı testi henüz yapılmadı.

## 5. Yayından önce karar bekleyenler

- Pilot şube ve koordinatı.
- Kasa izninin varsayılanı. Şu an tüm şube personelinde açık.
- Kutsal Holding logosu (Dijitai Pass kartı). Yayını engellemez.
- NFC kart ve okuyucu modeli. Yayını engellemez; NFC canlıda simülatörsüz ve gerçek donanım olmadan kullanılamaz.
- Hızlı giriş açık olan şube yok. 09.23 davranışı aynı kalır.

## 6. Bu hazırlıkta yapılan kod değişikliği

- Merkez "Şube ayarları" penceresine "Ekip merkezi uyarıları" bölümü eklendi. Alanlar: geç kalma toleransı (0–120 dk) ve aynı anda en çok moladaki kişi (1–50, boş bırakılabilir). Her iki alan için de alan bazlı hata gösterilir. Değişiklikler önceki ve sonraki değerle denetim kaydına yazılır.
- Önceden mola sınırı yalnız API'den girilebiliyordu; geç kalma toleransı hiç değiştirilemiyordu.
- Testler:
  - API: `paket0933` 14/14 (yeni test dahil); `ara-0924-mobil`, `paket0930` ve `paket0932` 34/34.
  - Uçtan uca: `ara-mobil-personel` ve `paket0933` 6/6 (masaüstü + mobil).
  - Web tsc ve lint, API lint temiz.
- Ekran görüntüleri 390 açık ve 1440 koyu tema; yatay taşma yok. Konum: `/mnt/project-files/yayin-hazirligi-09.24-09.33/ekranlar/`.
