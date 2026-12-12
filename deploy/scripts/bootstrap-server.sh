#!/usr/bin/env bash
# Dijitai Finans — sunucuya ilk SSH erişimini hazırlar. Sunucu konsolunda root olarak BİR KEZ çalıştırılır.
#
#   sudo bash bootstrap-server.sh "ssh-ed25519 AAAA... dijitai-finans-deploy"
#
# Yaptıkları (yalnız bu ürün için, geri alınabilir):
#  - `dijitai-deploy` kullanıcısı: yalnız SSH anahtarıyla giriş (parolası kilitli)
#  - Verilen AÇIK anahtarı bu kullanıcının authorized_keys dosyasına ekler
#  - Kurulum dönemi için parolasız sudo (/etc/sudoers.d/dijitai-deploy); kurulum bitince daraltılır (DEPLOYMENT.md §4)
#  - Uygulama ve yedek servis kullanıcıları ile dizinler
# Yapmadıkları: sshd genel ayarlarını, güvenlik duvarını, mevcut kullanıcıları ve diğer servisleri DEĞİŞTİRMEZ.
# Geri alma: userdel -r dijitai-deploy && rm /etc/sudoers.d/dijitai-deploy
set -euo pipefail
PUBKEY="${1:?Kullanım: bootstrap-server.sh \"ssh-ed25519 AAAA... yorum\"}"
[ "$(id -u)" = 0 ] || { echo "root olarak çalıştırın (sudo)"; exit 1; }
case "$PUBKEY" in ssh-ed25519\ *) ;; *) echo "Yalnız ssh-ed25519 açık anahtarı kabul edilir"; exit 2;; esac
case "$PUBKEY" in *PRIVATE*) echo "Bu bir GİZLİ anahtar; yalnız .pub içeriğini verin"; exit 3;; esac

. /etc/os-release; echo "Sistem: $PRETTY_NAME"
[ "${VERSION_ID:-}" = "24.04" ] || echo "UYARI: Ubuntu 24.04 bekleniyordu"

# 1) Dağıtım kullanıcısı
id dijitai-deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --comment "Dijitai Finans dagitim" dijitai-deploy
passwd -l dijitai-deploy >/dev/null
install -d -m 700 -o dijitai-deploy -g dijitai-deploy /home/dijitai-deploy/.ssh
AK=/home/dijitai-deploy/.ssh/authorized_keys
touch "$AK"; grep -qxF "$PUBKEY" "$AK" || echo "$PUBKEY" >> "$AK"
chown dijitai-deploy:dijitai-deploy "$AK"; chmod 600 "$AK"

# 2) Kurulum dönemi sudo (daraltılacak)
echo 'dijitai-deploy ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/dijitai-deploy
chmod 440 /etc/sudoers.d/dijitai-deploy
visudo -cf /etc/sudoers.d/dijitai-deploy >/dev/null

# 3) Uygulama ve yedek servis kullanıcıları (oturum açamaz)
id dijitai-finans >/dev/null 2>&1 || useradd --system --home /opt/dijitai-finans --shell /usr/sbin/nologin dijitai-finans
id dijitai-finans-backup >/dev/null 2>&1 || useradd --system --home /var/backups/dijitai-finans --shell /usr/sbin/nologin dijitai-finans-backup
install -d -m 755 -o dijitai-finans -g dijitai-finans /opt/dijitai-finans /opt/dijitai-finans/releases
install -d -m 750 -o root -g dijitai-finans /etc/dijitai-finans
install -d -m 750 -o dijitai-finans -g dijitai-finans /var/log/dijitai-finans
install -d -m 700 -o dijitai-finans-backup -g dijitai-finans-backup /var/backups/dijitai-finans

# 4) Bilgi: SSH portu ve parmak izi (bağlanacak tarafın doğrulaması için)
port=$( (sshd -T 2>/dev/null || true) | awk '/^port /{print $2; exit}')
echo "SSH portu: ${port:-22}"
if [ -f /etc/ssh/ssh_host_ed25519_key.pub ]; then
  echo "Sunucu anahtar parmak izi (bağlanırken bununla karşılaştırın):"
  ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
fi
echo "Tamam: dijitai-deploy kullanıcısı hazır. Diğer servisler ve ayarlar değiştirilmedi."
