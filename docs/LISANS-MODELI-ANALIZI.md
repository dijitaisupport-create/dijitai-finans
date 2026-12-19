# Lisans modeli analizi ve pilot sınır önerisi (Paket 10.1)

Durum: **yalnız belge.** Hiçbir müşteriye sınır, ücret veya erişim kapatma uygulanmadı. Mevcut müşteriler sınırsız kalır.
Roller değiştirilmedi. Nihai ticari model kullanıcı onayı bekler.

## Kutsal Holding için önerilen pilot sınırları (uygulanmadı)

| Kalem | Önerilen sınır | Bugünkü sayaç | Not |
|---|---:|---|---|
| Şirket (işletme) | 10 | `business` kayıt sayısı (firmasız nakit birimleri dahil) | Firmasız nakit birimlerinin (ör. lunapark kasası) sayılıp sayılmayacağı karar gerektirir |
| Şube | 20 | `branch` kayıt sayısı | Kapanan şubeler de sayılır (silinmez); "etkin şube" sayacı gerekebilir |
| Merkez yönetim kullanıcısı | 10 | **Uygun sayaç yok.** Bugünkü "Etkin kullanıcı" tüm rolleri sayar | Aşağıya bakın |
| Personel | 150 | `employee` içinde etkin kayıtlar | Personel kartı hesap açmaz; doğru birim budur |
| Belge alanı | 50 GB | Tekil içerik bayt toplamı (Paket 10.1) | Aynı dosya birden çok kayda eklense de bir kez sayılır |

Bu değerler istenirse sunucuda `plan-cli` ile tek komutla girilebilir; uygulanmadı.

## Hesap türleri ve lisans açısından ayrım

Sistemdeki roller: merkez yöneticisi (`CENTER_ADMIN`), finans çalışanı (`FINANCE_STAFF`), patron (`OWNER`) ve şube
personeli (`BRANCH_STAFF`). Şube yöneticiliği ayrı bir rol değil, şube personeline verilen `branch_manager` iznidir.
Kasa yetkisi de ayrı izindir (`branch_cash`).

| Hesap türü | Tanım | Önerilen lisans birimi | Gerekçe |
|---|---|---|---|
| Merkez yönetim kullanıcısı | `CENTER_ADMIN` + `FINANCE_STAFF` | Kullanıcı başına (koltuk) | Asıl iş yükü ve veri erişimi burada; az sayıda, yüksek değerli hesap |
| Patron | `OWNER` | Ayrı ve düşük maliyetli veya pakete dahil | Yalnız izinli toplu özet görür; kayıt girmez |
| Şube yöneticisi | `BRANCH_STAFF` + `branch_manager` izni | Personel sayısına dahil, isteğe bağlı küçük ek | Aynı kişi zaten personeldir; ayrıca koltuk saymak çift sayım olur |
| Mobil personel / kart ile giren personel | `BRANCH_STAFF` (personel kaydına bağlı) | Personel sayısına dahil | Kart veya telefonla giriş personel kaydının özelliğidir; hesap açılması personeli ikinci kez saydırmamalı |

Sonuç: lisans iki ana eksende tanımlanmalı: **merkez koltuğu** (merkez yöneticisi + finans çalışanı) ve **etkin personel**.
Şube personeli hesapları ayrıca koltuk olarak sayılmamalı.

## Bugünkü yazılımla uyumsuzluk

- "Etkin kullanıcı" sayacı tüm etkin hesapları sayar. 150 personelin bir kısmına şube hesabı açıldığında 10'luk merkez
  sınırı hemen dolar ve **yeni personel hesabı açılamaz**. Bu yüzden önerilen 10 merkez kullanıcısı sınırı bugünkü sayaçla
  girilmemelidir.
- Onay gelirse yapılacak değişiklik: `tenant_plan` tablosuna `maxCenterUsers` alanı (rolü `CENTER_ADMIN` veya
  `FINANCE_STAFF` olan etkin hesaplar), isteğe bağlı `maxOwners`. Kontrol, Paket 10.1'deki eşzamanlılık kilidini kullanır.
  Bu bir migration ve ticari kural değişikliğidir; onaysız yapılmadı.
- Etkin şube ayrımı (kapalı şubeyi saymama) ve firmasız nakit birimlerinin şirket sayısına dahil edilmesi de karar ister.

## Belge alanı dolduğunda güvenli davranış önerisi (uygulanmadı, onay bekliyor)

Bugünkü davranış (sınır tanımlıysa): yeni belge yükleme reddedilir, kullanıcıya açık hata gösterilir, başarısız yükleme
kaydedilir, merkez yöneticisi Sistem durumunda uyarı görür. Mevcut belgeler açılır ve kaldırılabilir; finansal kayıt
girişi belge sınırından etkilenmez (testle doğrulandı).

Risk: şube gün sonu, Z raporu veya POS belgesi gibi denetim için gerekli belgeler sınır dolunca yüklenemez ve kayıt
belgesiz kalır. Öneri:

1. **Yumuşak eşik (%80) ve sert eşik (%100) arasında uyarı.** %80'de merkez yöneticisine bildirim (bugün yalnız ekranda).
2. **Kritik belgeler için ek pay.** Sert sınırda bile Z raporu, POS gün sonu belgesi ve gider/ödeme dekontu için sınırın
   %10'u kadar ek alan; bu alan da dolunca belge yine reddedilir.
3. **Belgesiz kayıt izi.** Belge yüklenemediği için belgesiz kalan gider veya gün sonu, "eksik belge" kuyruğuna otomatik
   düşer; sınır genişletilince aynı kayda belge sonradan eklenebilir (bugün de sonradan ekleme mümkün).
4. **Hiçbir koşulda** mevcut belge silinmez, sıkıştırılmaz veya erişime kapatılmaz; finansal kayıt girişi engellenmez.

Bu dört madde ticari kural niteliğinde olduğu için onayınız olmadan uygulanmadı.
