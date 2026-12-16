#!/usr/bin/env bash
# Dijitai Finans — SECRETS_KEY üretimi ve şifreli kurtarma kopyası (Paket 04).
# - Anahtar sunucuda `openssl rand` ile üretilir; ekrana, loga veya depoya YAZILMAZ (yalnız api.env'e, 0640).
# - Zaten tanımlıysa yeniden üretilmez (yeniden üretmek kayıtlı SMTP parolası / VAPID özel anahtarını açılamaz kılar).
# - Kurtarma kopyası: yalnız SECRETS_KEY satırı, yedeklerle aynı age alıcılarına şifrelenir ve R2'de ayrı klasöre
#   (…/anahtar/, yedek saklama süresi temizliğinin dışında) değiştirilemez olarak konur. Sunucudaki geri yükleme
#   test anahtarıyla açılıp özet karşılaştırılarak doğrulanır; değer yazdırılmaz.
# Kullanım: sudo deploy/scripts/secrets-key.sh
set -euo pipefail
umask 077
[ "$(id -u)" = 0 ] || { echo "root ile çalıştırın (sudo)"; exit 1; }
ETC=/etc/dijitai-finans
ENVF="$ETC/api.env"
set -a; . "$ETC/backup.env"; set +a
: "${AGE_RECIPIENTS_FILE:?}" "${AGE_IDENTITY_FILE:?}" "${OFFSITE_TARGET:?}" "${RCLONE_CONFIG:?}" "${BACKUP_DIR:?}"

ts="$(date -u +%Y%m%dT%H%M%SZ)"
if grep -q '^SECRETS_KEY=' "$ENVF"; then
  mode="mevcut anahtar korundu"
else
  cp -p "$ENVF" "$ENVF.bak-$ts"
  key="$(openssl rand -base64 32)"
  [ "$(printf '%s' "$key" | base64 -d | wc -c)" = 32 ] || { echo "HATA: anahtar 32 bayt değil"; exit 1; }
  printf 'SECRETS_KEY=%s\n' "$key" >> "$ENVF"
  unset key
  mode="yeni anahtar üretildi"
fi
grep -q '^OCR_ENABLED=' "$ENVF" || printf 'OCR_ENABLED=off\n' >> "$ENVF"
[ "$(grep -c '^SECRETS_KEY=' "$ENVF")" = 1 ] || { echo "HATA: api.env'de birden çok SECRETS_KEY satırı"; exit 1; }

tmp="$(mktemp -d /root/finans-sk.XXXX)"
trap 'rm -rf "$tmp"' EXIT
grep '^SECRETS_KEY=' "$ENVF" | age --encrypt --recipients-file "$AGE_RECIPIENTS_FILE" --output "$tmp/k.age"
want="$(grep '^SECRETS_KEY=' "$ENVF" | sha256sum | cut -d' ' -f1)"
got="$(age --decrypt --identity "$AGE_IDENTITY_FILE" "$tmp/k.age" | sha256sum | cut -d' ' -f1)"
[ "$want" = "$got" ] || { echo "HATA: kurtarma kopyası doğrulanamadı"; exit 1; }

name="anahtar-secrets_key-$ts.age"
dest="${OFFSITE_TARGET%/*}/anahtar"
install -m 600 "$tmp/k.age" "$BACKUP_DIR/$name"
rclone copy --config "$RCLONE_CONFIG" --immutable "$BACKUP_DIR/$name" "$dest/"
rclone check --config "$RCLONE_CONFIG" --one-way --include "$name" "$BACKUP_DIR" "$dest/"
echo "Tamam: $mode. Şifreli kurtarma kopyası: $dest/$name (yerel kopya $BACKUP_DIR/$name)."
