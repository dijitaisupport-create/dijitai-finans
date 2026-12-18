# Paket 09.32 — Şube yöneticisi ve ekip yönetim merkezi: teslim raporu

- Tarih: 2026-12-18
- Dal: `claude/paket-09-32-ekip` (09.30 = 4b4cc03 üstüne; o da yayında değil).
- **Yayın durumu: YAYINDA DEĞİL.** Canlıya ve canlı veritabanına bağlanılmadı. Diğer uygulamalara dokunulmadı. Paket 10'a başlanmadı.
- Yeni personel sistemi kurulmadı. Mevcut personel kartı, vardiya, çalışma kaydı, görev, sorumluluk ve Kim Nerede genişletildi.
- Ekran görüntüleri: `/mnt/project-files/paket-09.32/ekranlar/`. Sentetik veri kullanıldı. Açık temada 360, 390, 768, 1024 ve 1440 px, koyu temada 390 ve 1440 px alındı (56 dosya).

## 1. Yapılanlar

### 1. Unvan, yetki ve sorumluluk ayrımı
Altı alan birbirinden bağımsız tutulur:

| Alan | Nerede tutulur |
|---|---|
| Unvan | Personel kartındaki görev tanımı ve unvan |
| Departman | Yeni **departman kataloğu** (Personel › Görev tanımları › Departmanlar) |
| Sistem yetkisi | Kullanıcılar ekranındaki rol ve izinler (`branch_manager`, `branch_cash`…) |
| Sorumluluk | Sorumluluk şablonları ve kişiye atama |
| Vardiya sorumluluğu | "Vardiya sorumlusu" türünde, gün veya vardiya grubuna bağlı sorumluluk |
| Geçici görevlendirme | Haftalık vardiyada "Çalışacağı şube" alanı (mevcut) |

- Unvan, departman ve sorumluluk sistem yetkisi vermez. Testte "İşletme müdürü" unvanlı ama yönetici izni olmayan hesap şube yönetimi uçlarına erişemedi (403).
- Şube yöneticisi sorumluluk ve görev dağıtır. Kullanıcı, izin ve departman uçlarına erişemez (403), dolayısıyla yetki yükseltemez.
- Mevcut serbest metin departmanlar migration ile kataloğa aktarıldı. Personel kartında yazılan yeni departman büyük/küçük harf farkı gözetilmeden kataloğa eklenir.

### 2. Şube yöneticisi ana ekranı (Ekip merkezi)
- Ekranda şu sayaçlar var: toplam, bugün planlı, mesaide, molada, geç kalan, gelmedi, henüz başlamadı, tamamladı, izinli, raporlu, başka şubede ve geçici gelen.
- Planlanan sayılar vardiyadan, gerçekleşen sayılar mesai kayıtlarından gelir. İkisi ayrı gösterilir.
- Geç kalma toleransı şube ayarıdır (varsayılan 10 dk).
- "Raporlu" yeni bir vardiya türüdür ve izinliden ayrı sayılır.
- Sınırlama: **"Molada" yalnız plana göre hesaplanır.** Gerçek mola kaydı yok; ekranda "plana göre" yazıyor.

### 3. Vardiya grupları
- Gruplar: sabah, ara, akşam, gece ve özel. Şablonların grubu başlangıç saatinden çıkarıldı. Şablon adları ve saatleri şube bazında mevcut ekrandan yönetilir.
- Her kişide ad, görev, departman, planlanan saat, gerçek giriş ve çıkış ile durum görünür.
- Görünümler: Bugün, Yarın, Haftalık ve Tarih seç.
- Gece yarısını geçen vardiya başladığı günün grubunda kalır (test edildi).

### 4. Departman bazlı personel ihtiyacı
- Asgari ihtiyaç artık görev **veya** departman için girilebilir. Veritabanı ikisinden yalnız birinin seçilmesini zorunlu tutar.
- Ekip merkezinde şu anki saat diliminde planlanan ve gerçekleşen kişi ile eksik ayrı gösterilir. Gün içindeki plan eksikleri de listelenir.
- Aynı kişi aynı saat diliminde aynı hedef türünde bir kez sayılır. İki departmanda tam kapasite sayılmaz (çekirdek testi var).
- Tanım yoksa eksik uyarısı üretilmez ve bu ekranda açıkça yazar.

### 5. Sorumluluk dağılımı
- Merkezden tanımlanan 10 varsayılan sorumluluk var: açılış, kapanış, bar, kasa, mal kabul, depo, salon, hijyen, sayım ve vardiya sorumlusu.
  - Açılış, kapanış, kasa ve vardiya sorumlusu **kritik** işaretlidir. Merkez bunu Personel › Mobil personel › Sorumluluk şablonları ekranında değiştirebilir ve yeni sorumluluk ekleyebilir.
- Sorumluluk iki türlüdür: kalıcı ya da belirli bir gün için (isteğe bağlı vardiya grubuyla) geçici. Aynı atama ikinci kez yapılamaz.
- Kritik sorumluluğun sahibi yoksa, sahibi izinliyse ya da sahibi mesaiye başlamadıysa yöneticiye uyarı çıkar.

### 6. Personel detayı
- Gösterilenler: ad, unvan, departman, haftalık program, gerçekleşen mesai, izin günleri ve talepleri, sorumluluklar, günlük ve tamamlanan görevler, basit zimmet listesi.
- **Gösterilmeyenler:** maaş, SGK, banka, telefon ve kimlik bilgisi. Test API yanıtında bu alanların olmadığını doğrular.

### 7. Hızlı işlemler
- İşlemler: Vardiya değiştir, Personel görevlendir, Sorumluluk ata, Görev oluştur, İzin talebini değerlendir, Mesai düzeltme talebi oluştur, Eksik personel bildir, Zimmetleri düzenle, Teslimatları kontrol et ve Gün sonu kontrolü.
- Mevcut onay kuralları korundu:
  - Şube yöneticisinin açtığı izin talebine merkez karar verir. Kendi açtığı talebe ve kendi iznine karar veremez.
  - Gün sonu yalnız kasa izni olana açılır.
- Onaylanan izin vardiya programına işlenir. Kişinin o günlerde çalışma vardiyası varsa onay reddedilir ("önce vardiyayı değiştirin").

### 8. Merkez şube takibi (Kim Nerede)
- Sayfanın üstünde **Şube takip** tablosu var. Mobilde tablo yerine kartlar görünür.
- Sütunlar: çalışması gereken, gerçekleşen, geç/gelmedi, izinli, şu an eksik, açık kritik sorumluluk, açık görev, bekleyen izin, vardiya hazırlığı (bu hafta ve yarın) ve uyarı sayısı.
- Şubeye tıklayınca ayrıntı açılır: sayaçlar, ihtiyaç, uyarılar, sorumluluklar ve vardiya grupları.
- Ayrıca merkezde **bekleyen izin talepleri** (onayla/reddet) ve **eksik personel bildirimleri** (çözüldü olarak kapat) kuyrukları var.
- Kapsam kuralı uygulanır: kullanıcı yalnız yetkili şubelerini görür.

### 9. Akıllı uyarılar
- Kapsanan durumlar: giriş yapmayan personel, yetersiz departman personeli, sorumlusuz kritik iş, sorumlusu izinli veya başlamamış kritik iş, izinliye atanmış görev, yarın için hazırlanmamış vardiya, kapanış sorumlusu olmayan şube, tamamlanmamış teslimat ve unutulan mesai çıkışı.
- Aynı uyarı tekrar üretilmez. Her uyarının sabit anahtarı vardır ve ekran her açıldığında yeniden hesaplanır; ayrı bir kayıt birikmez.
- "Gördüm" denen uyarı o gün için gizlenir. Bu, veritabanında (şube, anahtar, gün) başına tek kayıttır.
- İzin kararı bildirimi tekilleştirme anahtarıyla bir kez gönderilir.

### 10. Kullanıcı deneyimi
- Mobil ana ekran sırası: Ekip merkezi sayaçları, Dikkat edilmesi gerekenler (ilk 4, gerisi "Tümünü göster"), Sorumluluk dağılımı, Günlük görevler, Bekleyen işlemler ve Hızlı işlemler.
- Ekranda uzun tablo ve grafik yok. Ayrıntılar sekmede veya pencerede açılır.
- Dar ekranda sayaçlar 3 sütunda, hızlı işlemler 2 sütunda.
- Durumlar metin ve renkle birlikte gösterilir; renk tek başına anlam taşımaz.
- Eski "Şube yönetimi" özet kartı kaldırıldı. Yerine Ekip merkezi geldi; aynı eylem iki kez gösterilmiyor.

## 2. Veritabanı
- Tek ve yalnız ekleme yapan bir migration var: `20261229010000_paket_0932`. Canlı 48 migration'da; bu dal yayınlanırsa 51 olur (09.24–09.30 dahil).
- Yeni tablolar: `department`, `leave_request`, `staff_alert_ack`, `staffing_report`. Hepsinde RLS ve müşteri kimliği zorunlu.
- Yeni sütunlar:
  - `employee.departmentId`, `work_shift.departmentId`
  - `staffing_need.departmentId`; `jobRoleId` artık boş bırakılabilir ve ikisinden biri zorunlu
  - `shift_template.groupKind`
  - `branch_setting.lateGraceMinutes`
  - sorumluluklarda `forDate`, `shiftGroup` ve `critical`
- Finans, stok ve bordro tablolarına dokunulmadı. Testte ekip işlemlerinden sonra yevmiye, stok hareketi ve bordro satır sayılarının değişmediği doğrulandı.

## 3. Test sonuçları

| Test | Komut / senaryo | Sonuç |
|---|---|---|
| Çekirdek | `vitest run` (packages/core) | 244/244 geçti (yeni: ekip merkezi, departman ihtiyacı) |
| API (gerçek PostgreSQL, RLS) | `vitest run` (apps/api) | 285/285 geçti (63 dosya) |
| Paket 09.32 API kabul | `test/paket0932.test.ts` | 7/7 geçti (aşağıdaki maddeler) |
| Uçtan uca | `playwright test` (masaüstü + mobil) | 154/154 geçti (yeni `paket0932.spec.ts` dahil) |
| Eski kod uyumu (geri dönüş) | canlıdaki 41a8b65 API testleri 51 migration'lı şemada | 249/249 geçti |
| Migration provası | 4b4cc03 sentetik verisiyle dolu 50 migration'lı veritabanına 51. migration | Uygulandı; personel sayısı aynı (70) |
| Lint, tip kontrolü, derleme | api + web | Temiz |
| Ekran taşması | 360–1440 px, 7 genişlik/tema × 8 ekran | Yatay taşma yok |

API kabul testinin kapsadığı maddeler:
- **Unvan ≠ yetki:** "İşletme müdürü" unvanlı, izinsiz hesap şube yönetimine erişemez. Yönetici merkez departman ve izin uçlarına erişemez.
- **Şube izolasyonu:** başka şubenin personeline kalıcı sorumluluk verilemez. İkinci sentetik müşteri ve patron rolü ekip uçlarına erişemez.
- **Geçici görevlendirme:** başka şubede çalışan kendi şubesinde "başka şubede", gittiği şubede "geçici gelen" görünür. O gün için oradaki yönetici ona sorumluluk verebilir.
- **Gece vardiyası:** 22:00–06:00 vardiyası gece grubunda ve başladığı günde görünür.
- **İzinli ve raporlu:** ayrı sayılır. İzinliye atanmış görev uyarı üretir.
- **Departman ihtiyacı:** bir kişi iki departmanda tam sayılmaz. Eksik doğru hesaplanır.
- **Vardiya değişikliği:** onaylanan izin programa işlenir. Çalışma vardiyası olan güne izin onayı reddedilir.
- **Mükerrer:** aynı uyarı tekrar üretilmez, "Gördüm" günde tek kayıt yazar, aynı sorumluluk iki kez atanamaz, izin iki kez onaylanamaz.
- **Finans, stok ve bordro:** işlemlerden önce ve sonra kayıt sayıları aynı.

Gerçek kullanıcı testi **yapılmadı**. Tüm sonuçlar otomasyon ve sentetik veriyle alındı.

## 4. Kalan eksikler ve riskler
- Gerçek mola kaydı yok. "Molada" plana göre hesaplanıyor.
- Personelin kendi telefonundan izin talep edeceği ekran eklenmedi. Sunucu ucu (`/benim/izin`) hazır ve test edildi. Şimdilik talebi yönetici personel adına açıyor.
- Vardiya şablonunun grubu başlangıç saatinden otomatik belirleniyor. Grubu elle değiştirme alanı yalnız API'de var, ekranda yok.
- Ekip merkezi her açılışta hesaplanıyor. 10 şube ve 70 personel için sorun beklenmiyor; şube sayısı çok artarsa merkez tablosu için önbellek gerekebilir (ölçülmedi).
- Ekran görüntülerinde personel detayı penceresi yok, çünkü sentetik veride bugün planlı vardiya yoktu. Pencere uçtan uca testte değil, API testinde doğrulandı.
- Pilot şubelerde departman ihtiyacı ve kritik sorumluluk sahipleri henüz tanımlı değil. Tanımlanana kadar ekranda "Sorumlu yok" uyarıları görünür.

## 5. Kısa geliştirme sonucu
- **Değişiklik:** şube yöneticisi için ekip merkezi; vardiya grupları; departman kataloğu ve ihtiyacı; sorumluluk dağılımı; izin talebi akışı; akıllı uyarılar; merkezde şube takibi.
- **UX kazanımı:** yönetici tek ekranda bugünkü ekibi, dikkat isteyenleri ve hızlı işlemleri görür; ayrıntılar gerektiğinde açılır.
- **Test:** yukarıdaki tablo.
- **Kalan risk:** gerçek kullanıcı testi yok; mola kaydı yok.
- **Yayın durumu:** değerlendirilmedi. Yayın ayrıca yazılı "yeni sürümü yayınla" onayı gerektirir. Geri dönüş: `release.sh 41a8b65…` (şema yalnız ekleme yapıyor; eski kod yeni şemada test edildi).
