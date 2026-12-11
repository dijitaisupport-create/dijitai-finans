#!/usr/bin/env bash
# Dijitai Finans — şifreli yedekten geri yükleme.
# Kullanım: restore.sh <yedek.dump.age> <hedef_veritabanı> <age_özel_anahtar_dosyası>
# Güvenlik: varsayılan olarak yalnız BOŞ veya yeni oluşturulacak bir hedefe yükler.
# Üretim veritabanının üzerine yazmak için CONFIRM_OVERWRITE=<hedef_adı> gerekir ve önce o anki durumun yedeği alınmalıdır
# (DEPLOYMENT.md §9 geri dönüş planı). Bu betik canlıda yalnız yetkili kişi tarafından elle çalıştırılır.
set -euo pipefail
umask 077
file="${1:?yedek dosyası}"; target="${2:?hedef veritabanı}"; identity="${3:?age özel anahtar dosyası}"

[[ "$target" =~ ^[a-z0-9_]+$ ]] || { echo "Geçersiz veritabanı adı"; exit 2; }
if [ -f "$file.sha256" ]; then
  (cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256") || { echo "Özet doğrulanamadı"; exit 3; }
fi

exists=$(psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${target}'")
if [ "$exists" = "1" ]; then
  tables=$(psql -d "$target" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='public'")
  if [ "$tables" != "0" ] && [ "${CONFIRM_OVERWRITE:-}" != "$target" ]; then
    echo "Hedef '$target' boş değil. Üzerine yazmak için CONFIRM_OVERWRITE=$target verin."; exit 4
  fi
else
  createdb --template=template0 --encoding=UTF8 "$target"
fi
psql -d "$target" -c "CREATE EXTENSION IF NOT EXISTS btree_gist" >/dev/null

age --decrypt --identity "$identity" "$file" \
  | pg_restore --dbname="$target" --no-owner --no-privileges --clean --if-exists --exit-on-error --single-transaction
echo "Geri yükleme tamamlandı: $target. Rolleri ve hakları deploy/sql ile ve migration'larla yeniden uygulayın."
