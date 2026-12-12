> Arşiv: cihaz oturumunun `claude/kurumsal-kimlik` dalındaki denetim notu (12.12.2026). Bulguların çoğu `claude/ilk-surum` dalında uygulandı; güncel durum DECISIONS.md'de. Dal silinmeden önce buraya alındı.

# Dijitai Kurumsal Tasarım Standardı V1.0 — Finans Kontrol Merkezi uyum denetimi

**Tarih:** 12.12.2026 · **Kapsam:** `apps/web` (tokenlar, font, uygulama kabuğu, giriş, bileşenler, tema, grafik) ve logo varlıkları.
**Yöntem:** Kod incelemesi ve kontrast hesabı (WCAG göreli parlaklık formülü). Ekran okuyucu, gerçek cihaz ve kullanıcı testi **yapılmadı**.
Bu belge plan ve bulgudur; kod değişikliği ve yayın ayrı onaya bağlıdır.

## 1. Logo varlıkları

| Dosya | Açıklama |
|---|---|
| `assets/brand/dijitai-logo-kaynak.pdf` | `Kurumsal Kimlik/Logo/dijitailogo.pdf` dosyasının birebir kopyası (vektör, gömülü görsel yok) |
| `assets/brand/dijitai-logo.svg` | PDF'teki vektör yolların birebir aktarımı. Yeniden çizim yok. Sayfa kenar boşluğu kırpıldı (logo çevresinde 24 birim boşluk). |

- "a" harfinin dolgusu PDF'te eksenel degrade (`Sh0`: `#6A00F8` → `#4D02C8`). MuPDF'in SVG çıktısı bunu PNG'ye çeviriyordu; PDF'teki degrade tanımı ve dönüşüm matrisi okunup aynı koordinatlarla SVG `linearGradient`'e aktarıldı. Tarayıcıda görsel olarak kaynakla karşılaştırıldı.
- `dijitailogo.ai` depoya alınmadı (düzenleme kaynağı, web için gerekmiyor).

**Eksik varlık (engelleyici):** Yalnız **açık zemin** varyantı var. "dijit" rengi `#0A1327`, standarttaki lacivert sidebar `#15182F` üzerinde **1.06:1** kontrastla görünmez; "ai" `#6A00F8` aynı zeminde 2.47:1. Standart §2 logonun rastgele yeniden renklendirilmesini yasaklıyor. Bu yüzden **onaylı koyu zemin varyantı** (örn. beyaz/açık "dijit") gerekli. Gelene kadar lacivert menüde logo kullanılmaz; logo yalnız açık zeminlerde (giriş ekranı, açık üst bar) kullanılabilir.

**Renk farkı (karar gerekiyor):** Logo dosyasındaki renkler standardın marka tokenlarından farklı:

| | Logo PDF | Standart §3.1 |
|---|---|---|
| Lacivert | `#0A1327` | `brand.navy #15182F` |
| Mor (noktalar, i) | `#6701F0`–`#6901F3`, `#5F00E3` | `brand.purple #7044D7` |
| Mor degrade (a) | `#6A00F8` → `#4D02C8` | — |

Logo kendi renkleriyle kullanılır (değiştirilmez). Arayüz tokenları için standart değerler kullanılır; ikisinin uyumu marka sahibince onaylanmalı.

## 2. Bulgular

| Alan | Şu an | Standart | Durum |
|---|---|---|---|
| Ana renk | Mavi `--dj-brand #1c4fc4` | Mor `--primary #7044D7` | Kaldı |
| Menü zemini | `#0f1f3d`, `globals.css` içinde **sabit HEX** (token değil) | `--nav-bg #15182F` | Kaldı |
| Aktif menü | Beyaz %16 saydam zemin | `#27345A` zemin + `#A379EF` gösterge | Kaldı |
| Sidebar genişliği | 240 px | 248 px | Küçük fark |
| Font | `system-ui` | Manrope (başlık) + Inter (gövde), yerel ve lisanslı | Kaldı |
| Ağırlık | `--dj-weight-bold: 650` | 600–800 gerçek ağırlıklar, yapay bold yok | Kaldı (font gelince) |
| Köşe | 6 / 10 / 14 px | 6 küçük, 8 input/buton, 12 kart, 16 modal | Kaldı |
| Boşluk | 4–48 ölçek | 4–64 ölçek | Uyumlu (genişletilebilir) |
| Durum renkleri | `#0b6e1c`, `#8a5a00`, `#b42324`; bilgi = marka mavisi | `#166534`, `#92400E`, `#B91C1C`, bilgi `#1D4ED8` | Kaldı (değerler yakın) |
| Koyu tema | Yok | Açık/koyu/sistem + kalıcı tercih | Kaldı |
| Ürün adı | Menü ve mobil üst barda "Dijitai Finans", Patron Özeti'nde "Dijitai Finans · Patron Özeti" | `Dijitai \| Finans Kontrol Merkezi`, ayırıcı ince ve mor | Kaldı |
| Logo | Hiç kullanılmıyor | Üstte orijinal logo + ürün adı | Kaldı (koyu varyant eksik) |
| Giriş ekranı | "Dijitai" küçük metin + başlık | Orijinal logo + ürün adı | Kaldı |
| Sayfa başlığı (`<title>`) | `Dijitai \| Finans Kontrol Merkezi` | Aynı | Geçti |
| İkon ailesi | Yok | Tek çizgisel aile (öneri Lucide) | Uygulanamaz/opsiyonel; menü metin etiketli |
| Grafik serileri | Mavi / turuncu / yeşil | Mor temel seri olabilir; karşılaştırmada farklı renk + etiket | Gözden geçirilmeli |
| Tabular rakam, sağa hizalı | `.num` sınıfı var | Zorunlu | Geçti |
| Odak halkası | 3px `--dj-focus` | focus-visible, ≥3:1 | Geçti (renk mora döner) |
| Dokunma hedefi | `--dj-touch: 44px` | ≥44 px | Geçti |
| Ortak bileşenler | `components/ui` tek kaynak; mükerrer gönderim, kritik onay, aranabilir seçici, süreç notu `claude/ilk-surum` dalında eklendi (155d8ae) | §7 | Büyük ölçüde geçti |

## 3. Kontrast kontrolü (önerilen açık tema tokenları)

| Ön plan / zemin | Oran | Hedef |
|---|---:|---|
| Beyaz / `#7044D7` (birincil buton) | 6.01:1 | 4.5 ✓ |
| `#7044D7` / beyaz (bağlantı) | 6.01:1 | 4.5 ✓ |
| `#7044D7` / `#F1ECFD` (seçili) | 5.19:1 | 4.5 ✓ |
| `#5D6173` / beyaz, / `#F6F5FA` | 6.14 / 5.66:1 | 4.5 ✓ |
| `#15182F` / `#F6F5FA` | 16.09:1 | 4.5 ✓ |
| `#B9BDD2` / `#15182F` (menü ikincil) | 9.37:1 | 4.5 ✓ |
| `#A379EF` / `#15182F` (aktif gösterge) | 5.43:1 | 3 ✓ |
| `#F6F5FA` / `#27345A` (aktif menü metni) | 11.22:1 | 4.5 ✓ |
| `#85899C` / beyaz (input sınırı) | 3.47:1 | 3 ✓ |
| `#E4E3EE` / beyaz (dekoratif ayırıcı) | 1.27:1 | Yalnız dekoratif; form sınırında kullanılmaz |
| Durum metni / hafif zemin (başarı, uyarı, hata, bilgi) | 6.49 / 6.37 / 5.30 / 5.49:1 | 4.5 ✓ |
| Koyu: `#15182F` / `#A379EF`, `#B9BDD2` / `#1B2038`, `#FCA5A5` / `#43252D` | 5.43 / 8.60 / 7.18:1 | 4.5 ✓ |
| Logo "dijit" `#0A1327` / `#15182F` | 1.06:1 | ✗ koyu varyant gerekli |

Hesap token çiftleri içindir; gerçek ekranlarda (hover, disabled, grafik) ayrıca ölçülmelidir.

## 4. Aşamalı plan

Her aşama ayrı commit, mevcut testler (`pnpm typecheck && pnpm lint && pnpm build`, birim, e2e masaüstü + mobil) ve ekran görüntüsü karşılaştırmasıyla. API, veri modeli ve yetkiler değişmez. Yayın ayrı onaydır.

1. **Tokenları standarda bağla (düşük risk).** `styles/tokens.css` içinde standart §3.3 değişkenlerini tanımla; mevcut `--dj-*` adları korunup yeni değerlere eşlenir (ekranlar değişmeden renk alır). `globals.css`'teki sabit menü HEX'leri tokenlara taşınır. Köşe 8/12/16. Durum renkleri standart değerlere.
2. **Fontlar.** Manrope + Inter, yerel `woff2` (SIL OFL), `next/font/local` ile; `font-display: swap`, sistem fontu yedeği. Türkçe karakter ve ağırlık testi.
3. **Uygulama kabuğu ve ürün adı.** Lacivert sidebar, aktif menü göstergesi, `Dijitai | Finans Kontrol Merkezi` (mor ince ayırıcı) tüm başlıklarda. Giriş ekranında orijinal SVG logo (açık zemin). Koyu varyant gelene kadar menüde logo yok.
4. **Grafik paleti.** Mor temel seri + ayrışan karşılaştırma rengi; finansal yeşil/kırmızı yalnız gerçek anlamda. Dataviz doğrulayıcısıyla kontrol.
5. **Koyu tema.** `[data-theme='dark']` tokenları, açık/koyu/sistem seçici, tercih çerezde/`localStorage`'da yalnız tema değeri. Kart, tablo, form, modal, grafik tek tek kontrol.
6. **Kabul listesi** (standart §14) doldurulur, `PROGRESS.md`'ye işlenir.

## 5. Açık kararlar (marka sahibi)

1. Onaylı **koyu zemin logo varyantı** sağlanacak mı? (Yoksa menüde yalnız metin ürün adı.)
2. Logo renkleri (`#0A1327`, `#6A00F8`…) ile arayüz tokenları (`#15182F`, `#7044D7`) farkı bilinçli mi; arayüz tokenları standart değerlerle mi kalsın?
3. Varsayılan tema açık mı olsun? (Standart yeni kurumsal panellerde açık öneriyor.)

## 6. Uygulama durumu (12.12.2026, `claude/kurumsal-kimlik`)

Kullanıcı kararı (12.12.2026): görünüm `dijitai.tr/yonetim` ile aynı olsun; marka dizilimi "PLATFORM" yerine logoyla eşit büyüklükte `Dijitai | Finans`; logo beyaz zemin üzerinde kullanılmasın, gerekirse "dijit" beyaz yapılsın.

- Koyu zemin logosu `assets/brand/dijitai-logo-koyu-zemin.svg`: yalnız "dijit" `#ffffff`, geri kalan yollar ve renkler kaynakla aynı. `dijitai.tr`'deki `dijitai-premium-light.svg` aynı yaklaşımı kullanıyor (o dosyada "a" degradesi PNG; burada vektör). Web için sıkı kırpılmış kopyalar `apps/web/public/brand/`.
- Aşama 1 (tokenlar), 2 (Inter + Manrope, `next/font` ile derlemede yerel), 3 (lacivert kabuk, mor aktif gösterge, `BrandLockup`, iki bölmeli giriş ekranı, Patron Özeti üst barı) uygulandı.
- Kontrol: `typecheck`, `lint`, `build` geçti. Giriş ve kabuk ekranları masaüstü (1440 genişlikte ölçekli) ve mobil 375×812'de, sahte API ile yalnız görsel olarak kontrol edildi. API, veri modeli ve yetkiler değişmedi. Uçtan uca testler ve gerçek veriyle ekran kontrolü **yapılmadı**.
- Açık: grafik paleti (aşama 4), koyu tema (aşama 5), §14 kabul listesi.
