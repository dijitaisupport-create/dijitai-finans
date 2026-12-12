#!/usr/bin/env bash
# Sunucu dışı yedek hedefi: Cloudflare R2 (S3 uyumlu) + age anahtarları. Sunucuda root olarak, ETKİLEŞİMLİ çalıştırılır:
#   sudo /opt/dijitai-finans/current/deploy/scripts/setup-offsite-r2.sh
# - R2 erişim bilgileri klavyeden okunur (gizli anahtar ekrana ve geçmişe yazılmaz), /etc/dijitai-finans/rclone.conf'a yazılır.
# - age: (1) sahip anahtarı — özel kısmı /root/dijitai-finans-yedek-sahip-anahtari.txt'ye yazılır; sunucudan
#   kopyalanıp güvenli yerde saklandıktan sonra SİLİNMELİDİR. (2) restore-test.key — haftalık otomatik geri
#   yükleme testi için sunucuda kalır (DEPLOYMENT.md §7). Yedekler iki alıcıya şifrelenir.
# - Bağlantı, küçük bir deneme nesnesi yazılıp silinerek doğrulanır. Yedek zamanlayıcılarını AÇMAZ:
#   ardından `install-app.sh yedek` çalıştırılır.
set -euo pipefail
ETC=/etc/dijitai-finans
BK_USER=dijitai-finans-backup
[ "$(id -u)" = 0 ] || { echo "root olarak çalıştırın (sudo)"; exit 1; }
for c in rclone age age-keygen; do command -v "$c" >/dev/null || { echo "HATA: $c kurulu değil (apt install rclone age)"; exit 1; }; done

echo "Cloudflare R2 bilgileri (Cloudflare panelinde R2 > API token: yalnız bu kova için Object Read & Write)"
read -rp "Account ID: " ACCOUNT
read -rp "Kova adı [dijitai-finans-yedek]: " BUCKET; BUCKET=${BUCKET:-dijitai-finans-yedek}
read -rp "Access Key ID: " KEY_ID
read -rsp "Secret Access Key (ekranda görünmez): " SECRET; echo
[[ "$ACCOUNT" =~ ^[0-9a-f]{32}$ ]] || { echo "HATA: Account ID 32 haneli onaltılık olmalı"; exit 1; }
[ -n "$KEY_ID" ] && [ -n "$SECRET" ] || { echo "HATA: anahtar boş"; exit 1; }

umask 077
tmp=$(mktemp)
cat > "$tmp" <<EOF
[finans-yedek]
type = s3
provider = Cloudflare
access_key_id = $KEY_ID
secret_access_key = $SECRET
endpoint = https://$ACCOUNT.r2.cloudflarestorage.com
acl = private
no_check_bucket = true
EOF
unset SECRET
install -m 640 -o root -g "$BK_USER" "$tmp" "$ETC/rclone.conf"; rm -f "$tmp"

# Hedef yolu backup.env ile eşle
sed -i "s|^OFFSITE_TARGET=.*|OFFSITE_TARGET=finans-yedek:$BUCKET/prod|" "$ETC/backup.env"

echo "Bağlantı sınanıyor…"
probe="baglanti-denemesi-$(date +%s).txt"
echo ok > "/tmp/$probe"; chmod 644 "/tmp/$probe"
sudo -u "$BK_USER" rclone --config "$ETC/rclone.conf" copyto "/tmp/$probe" "finans-yedek:$BUCKET/prod/$probe"
sudo -u "$BK_USER" rclone --config "$ETC/rclone.conf" deletefile "finans-yedek:$BUCKET/prod/$probe"
rm -f "/tmp/$probe"
echo "R2 yazma/silme denemesi başarılı."

OWNER_KEY=/root/dijitai-finans-yedek-sahip-anahtari.txt
if [ ! -s "$ETC/backup-recipients.txt" ]; then
  age-keygen -o "$OWNER_KEY" 2>/dev/null
  [ -s "$ETC/restore-test.key" ] || { age-keygen -o "$ETC/restore-test.key" 2>/dev/null; chown root:"$BK_USER" "$ETC/restore-test.key"; chmod 640 "$ETC/restore-test.key"; }
  { age-keygen -y "$OWNER_KEY"; age-keygen -y "$ETC/restore-test.key"; } > "$ETC/backup-recipients.txt"
  chown root:"$BK_USER" "$ETC/backup-recipients.txt"; chmod 644 "$ETC/backup-recipients.txt"
  echo "age anahtarları üretildi. SAHİP ÖZEL ANAHTARI: $OWNER_KEY"
  echo "  → Bu dosyayı sunucudan kopyalayıp güvenli yerde saklayın, sonra sunucuda silin: shred -u $OWNER_KEY"
else
  echo "backup-recipients.txt zaten var; anahtarlar değiştirilmedi."
fi
echo "Sonraki adım: sudo /opt/dijitai-finans/current/deploy/scripts/install-app.sh yedek"
