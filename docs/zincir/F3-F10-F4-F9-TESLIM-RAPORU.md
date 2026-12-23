# Sistem zinciri: Finans F3, F10, F4, F9 teslim raporu

Onay: 24.12.2026 00:03 TSİ, "tamam başlayalım sırasıyla". Dal `claude/zincir-finans-f3-f10-f4-f9` (canlı e3d57d2 + `cf09f50` belgeleri üstüne). **Yayında değil.** Yayın ancak "yeni sürümü yayınla" ile yapılır. Canlıda 55 migration var, bu dalla 59 olur. Dört migration da yalnız ekleme yapar, mevcut veri değişmez.

| Madde | Commit | Migration | Ne yapıldı |
|---|---|---|---|
| F3 Yemek kartı ve online platform tahsilatı | 566e672 | 56 `tahsilat_kanali` | Bekleyen tahsilat hesabına kanal (kart, yemek kartı, online) ve ödeme süresi eklendi. Gün sonunda satış günü gelir ve alacak kaydı oluşur. Bankadaki toplu ödeme en eski günden başlayarak eşleşir, komisyon bir kez yazılır. Ödeme süresi aşılırsa kontrol kuyruğuna düşer. Nakit tahmininde ödeme günü görünür. |
| F10 Tutar bazlı onay limiti | 9f1ea73 | 57 `onay_limiti` | Kullanıcı başına isteğe bağlı limit (boş = sınırsız). Şube masrafı, masraf iadesi, gelen e-Fatura, doğrudan gider/ödeme/elden çıkış ve kasa defteri gider satırları limite tabi. Limit üstü işlem beklemede kalır. Limiti yalnız merkez yöneticisi ayarlar. |
| F4 Tedarikçi ödeme planı | 8fafe15 | 58 `odeme_plani` | Borç kaydı 2–60 tarihli taksite bölünür, toplam borca eşit olmalı. Defter değişmez. Ödenecekler, yaşlandırma, nakit tahmini ve hatırlatmalar taksit vadelerini kullanır, ödeme en eski taksitten düşer. |
| F9 Müşavir mutabakatı iskeleti | 18f8454 | 59 `musavir_mutabakati` | Ay sonu › Müşavir mutabakatı ekranı. Yedi ölçüde sistem (faturalı) değeri ile Luca değeri yan yana, fark ve açıklama durumu. Faturasız ve belgesiz kasa ayrı gösterilir. Stok değeri "kaynak yok". CSV dışa aktarım. |

Ayrıntılı kurallar: `FINANCIAL_RULES.md` bölüm 4zf3, 4zf10, 4zf4, 4zf9.

## Test sonuçları (yerel, izole PostgreSQL, sentetik veri)

- Çekirdek: 259/259.
- API: 358/358 (3 atlanan, önceden de atlanıyordu). `planlama-kontrol` testi ayın 24'ünden sonra geçersiz gün (29) ürettiği için düştü. Bu, takvime bağlı ve önceden var olan bir test hatasıydı. Test gün 28 ile sınırlanarak düzeltildi, uygulama kodu değişmedi.
- Uçtan uca (masaüstü + dar mobil): 174/174. Yeni: f3, f4, f9 ve f10 testleri.
- API ve web tip kontrolü, lint ve derleme: geçti. Otomatik uç taraması (yetki ve müşteri ayrımı) yeni uçlar dahil geçti.

## Uydurulmayanlar (sizden beklenen bilgi)

- Yemek kartı ve platform adları, komisyon oranları, ödeme süreleri. Banka ve kasa › "Tahsilat kanalı ekle" ile siz girersiniz.
- Onay limiti tutarları. Kullanıcılar › "Onay limiti" ile siz girersiniz. Varsayılan sınırsız olduğu için bugünkü davranış değişmez.
- Müşavirin istediği rapor biçimi (ör. Luca mizanı) ve hesap eşlemesi. O netleşince resmî değerler otomatik aktarılabilir.
- Stok değeri HolyCup Master'dan gelecek. Master bu çalışmanın kapsamı dışında.

## Bilinçli olarak dışarıda bırakılanlar

- Onay limiti satışa, tahsilata, transfere, gün sonu satış kararına, banka eşleştirmesine ve kredi taksitine uygulanmaz. Bu alanlar için ayrı karar gerekir.
- Ödeme planı yalnız tek borç satırlı kayıtlarda çalışır. Alacak (müşteri) taksitlendirme kapsamda değil.

## Yayın durumu

Değerlendirildi, yayına hazır aday. Kritik testler geçti. Yayın öncesinde mevcut süreç uygulanır: şifreli yedek, migration provası, geri dönüş `release.sh e3d57d2a2a8f32bf718ffe85ce48008c7b5c6d6f` (yalnız kod; yeni tablolar boş kalır). Gerçek kullanıcı testi yapılmadı.
