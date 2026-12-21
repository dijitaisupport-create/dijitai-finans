# Sahip yedek anahtarı — ikinci güvenli kopya kılavuzu (Paket 10.1)

Bu kılavuz kullanıcının kendisinin uygulaması içindir. Claude anahtarı görmez, taşımaz ve değiştirmez.

## Neden gerekli

Gece yedekleri `age` ile iki alıcıya şifrelenir: sunucudaki geri yükleme testi anahtarı ve sahip anahtarı. Sahip
anahtarının tek kopyası kullanıcının bilgisayarında (`Belgeler\Dijitai-Finans-Yedek`). Sunucu tamamen kaybolursa
sunucudaki test anahtarı da kaybolur. Bilgisayar da kaybolursa, bozulursa veya fidye yazılımı bulaşırsa **hiçbir yedek
açılamaz**. İkinci kopya bu tek arıza noktasını kaldırır.

## Anahtar asla nereye yazılmaz

- Sohbet ekranına (Claude dahil hiçbir yapay zekâ veya destek sohbetine).
- Git deposuna, e-postaya, mesajlaşma uygulamasına, ekran görüntüsüne.
- Uygulama veritabanına veya sunucudaki `/etc/dijitai-finans` dışındaki herhangi bir dosyaya.
- Teslim raporlarına, günlüklere, bilet sistemlerine.

Anahtar dosyası `AGE-SECRET-KEY-1…` ile başlayan tek satırdır. Ortak (public) karşılığı `age1…` ile başlar. Ortak anahtar
sır değildir; sunucuda `/etc/dijitai-finans/backup-recipients.txt` içinde durur.

## Önerilen ikinci kopya seçenekleri

En az ikisini birlikte kullanmanız önerilir. Biri bilgisayarınızdan fiziksel olarak ayrı bir yerde olmalı.

| Seçenek | Nasıl | Artı | Dikkat |
|---|---|---|---|
| A. Şifreli USB bellek (önerilen) | Donanım şifreli USB veya VeraCrypt/BitLocker To Go ile şifreli bir USB'ye dosyayı kopyalayın. USB'yi kasada veya güvenilir ikinci bir adreste saklayın. | İnternete bağlı değil, fidye yazılımından etkilenmez | USB şifresini ayrı bir yerde (parola yöneticisi) tutun. Yılda bir okunabildiğini deneyin. |
| B. Parola yöneticisi | Kurumsal parola yöneticisinde (iki aşamalı doğrulama açık) "Güvenli not" olarak saklayın. | Bilgisayar kaybolsa da erişilir | Parola yöneticisinin kurtarma anahtarı da güvende olmalı. Paylaşılan kasaya koymayın. |
| C. Kâğıt kopya | Dosyanın tek satırını yazıcıdan basın (ağ yazıcısı değil, doğrudan bağlı) veya elle yazın. Mühürlü zarfta kasada saklayın. | Elektronik saldırıdan etkilenmez | Elle yazımda tek karakter hatası anahtarı bozar; aşağıdaki doğrulamayı mutlaka yapın. |

Kopyayı aldıktan sonra geçici dosyaları (indirilenler, geri dönüşüm kutusu) temizleyin.

## İkinci kopyanın çalıştığını doğrulama

Gerçek müşteri verisini açmadan, yalnız örnek bir şifreli dosyayla doğrulanır. Komutlar Windows PowerShell için;
`age` aracı kurulu olmalıdır (`winget install FiloSottile.age`).

1. Ortak anahtarı yazın (sır değildir). İkinci kopyadan alınan anahtar dosyası `ikinci.txt` olsun:
   ```powershell
   age-keygen -y ikinci.txt
   ```
   Çıktı, sunucudaki `/etc/dijitai-finans/backup-recipients.txt` içindeki sahip satırıyla **birebir aynı** olmalı. Değilse
   kopya hatalıdır.
2. Örnek bir dosyayı yalnız bu ortak anahtara şifreleyin ve ikinci kopyayla açın:
   ```powershell
   "dijitai deneme $(Get-Date -Format s)" | Out-File deneme.txt -Encoding utf8
   age -r (age-keygen -y ikinci.txt) -o deneme.txt.age deneme.txt
   age -d -i ikinci.txt -o deneme-acik.txt deneme.txt.age
   Compare-Object (Get-Content deneme.txt) (Get-Content deneme-acik.txt)   # çıktı boş olmalı
   Remove-Item deneme.txt, deneme-acik.txt, deneme.txt.age
   ```
3. Tam dosya denemesi (önerilen: ikinci kopyayı aldığınızda bir kez, sonra yılda bir). R2'den bir gece yedeğini ve yanındaki
   `.sha256` dosyasını indirin. Önce dosyanın indirme sırasında bozulmadığını, sonra **dosyanın tamamının** ikinci kopyayla
   çözülebildiğini doğrulayın. Çözülen veri diske yazılmaz (`-o NUL`, Windows'un boş aygıtı):
   ```powershell
   $f = "finans_finans_prod_<tarih>.dump.age"
   (Get-FileHash -Algorithm SHA256 $f).Hash.ToLower() -eq (Get-Content "$f.sha256").Split(' ')[0]   # True olmalı
   age -d -i ikinci.txt -o NUL $f; $LASTEXITCODE                                                   # 0 olmalı
   ```
   - İlk satır `True` değilse dosya eksik veya bozuk indirilmiştir; yeniden indirin.
   - `age`, şifreli dosyayı 64 KB'lık parçalar hâlinde çözer ve **her parçanın** doğruluk etiketini denetler; son parçayı
     da ayrıca işaretler. Bu nedenle `0` sonucu yalnız başlığın değil, dosyanın baştan sona eksiksiz ve değiştirilmeden
     çözüldüğünü gösterir. Anahtar yanlışsa, dosya kesikse veya bir bayt bile değişmişse komut `1` döner
     (`failed to decrypt and authenticate payload chunk` veya `no identity matched any of the recipients`).
   - Eski yöntem (`| Select-Object -First 1`) yalnız ilk satırı okuyup durduğu için tam doğrulama sayılmaz; kullanmayın.
   - Komut anahtarı veya veriyi ekrana yazmaz. Yedeği açıp içeriğine bakmayın; deneme bitince indirdiğiniz dosyaları silin.
   - Sunucu tarafında aynı denetim her gece geri yükleme testiyle yapılır (yedek ayrı bir deneme veritabanına tamamen açılır).

Kâğıt kopya için: önce kâğıttaki satırı bir dosyaya elle yazın, sonra 1. ve 2. adımları uygulayın.

## Şifreleme alıcısı değişirse eski yedekler

`age` dosyası, şifrelendiği andaki alıcıların anahtarıyla açılır. Alıcı listesi değişince:

- **Yeni yedekler** yalnız yeni listedeki anahtarlarla açılır.
- **Eski yedekler** (35 gün R2'de, 7 gün sunucuda) eski anahtarlarla açılmaya devam eder. Bu yüzden eski sahip anahtarı,
  ondan sonra alınmış en eski yedeğin saklama süresi dolana kadar **silinmez**: en az 35 gün, tercihen 90 gün.
- Anahtar ele geçirildiği için değiştiriliyorsa: yeni anahtarı ekleyin, eski anahtarı listeden çıkarın, sonra eski
  yedekleri R2'den silmeyi değerlendirin (eski anahtarla açılabilirler). Bu silme geri alınamaz; yedeksiz dönem
  oluşmaması için önce yeni anahtarla en az bir başarılı yedek ve geri yükleme doğrulaması görülmelidir.
- Eski bir yedeği yeni anahtara taşımak gerekirse (yeniden şifreleme), sunucu dışında güvenli bir makinede:
  `age -d -i eski.txt eski.dump.age | age -r <yeni_ortak> -o yeni.dump.age`. Şifresiz döküm diske yazılmaz (boru hattı).
- Alıcı listesini sunucuda değiştirmek yayın işlemi değildir ama canlı ayar değişikliğidir; kullanıcı onayıyla ve
  `setup-offsite-r2.sh` ile yapılır. Değişiklikten sonraki ilk gece yedeği ve geri yükleme testi Sistem durumu ekranında
  kontrol edilir.

## Kayıt

İkinci kopyayı aldığınızda yalnız şunu not edin (anahtarın kendisini değil): tarih, hangi seçenek(ler), doğrulama sonucu.
Bu not DECISIONS.md'ye veya proje notlarına yazılabilir.
