#!/usr/bin/env bash
# Dijitai Finans — şifreli yedekten geri yükleme.
# Kullanım: restore.sh <yedek.dump.age> <hedef_veritabanı> <age_özel_anahtar_dosyası>
# Güvenlik: varsayılan olarak yalnız BOŞ veya yeni oluşturulacak bir hedefe yükler.
# Üretim veritabanının üzerine yazmak için CONFIRM_OVERWRITE=<hedef_adı> gerekir ve önce o anki durumun yedeği alınmalıdır
# (DEPLOYMENT.md §9 geri dönüş planı). Bu betik canlıda yalnız yetkili kişi tarafından elle çalıştırılır.
# KEEP_OWNERSHIP=1 (felaket kurtarma, docs/FELAKET-KURTARMA.md): sahiplik ve tablo hakları yedekteki gibi geri yüklenir,
# böylece uygulama rolü (RLS, kısıtlı haklar) hemen çalışır. Hedef sunucuda finans_owner/finans_app/finans_backup
# rolleri önceden (deploy/sql/01-roles.sql) bulunmalıdır. Varsayılan (0) geri yükleme testi içindir.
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
  if [ "${KEEP_OWNERSHIP:-0}" = "1" ]; then
    createdb --template=template0 --encoding=UTF8 --owner=finans_owner "$target"
    psql -d postgres -v ON_ERROR_STOP=1 -c "REVOKE ALL ON DATABASE \"$target\" FROM PUBLIC" -c "GRANT CONNECT ON DATABASE \"$target\" TO finans_app, finans_backup" >/dev/null
  else
    createdb --template=template0 --encoding=UTF8 "$target"
  fi
fi
psql -d "$target" -c "CREATE EXTENSION IF NOT EXISTS btree_gist" >/dev/null

if [ "${KEEP_OWNERSHIP:-0}" = "1" ]; then
  for r in finans_owner finans_app finans_backup; do
    [ "$(psql -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='$r'")" = "1" ] || { echo "Rol eksik: $r (önce deploy/sql/01-roles.sql)"; exit 5; }
  done
  ownership=()
else
  ownership=(--no-owner --no-privileges)
fi
age --decrypt --identity "$identity" "$file" \
  | pg_restore --dbname="$target" "${ownership[@]}" --clean --if-exists --exit-on-error --single-transaction
if [ "${KEEP_OWNERSHIP:-0}" = "1" ]; then
  echo "Geri yükleme tamamlandı: $target (sahiplik ve haklar yedekteki gibi)."
else
  echo "Geri yükleme tamamlandı: $target (sahipsiz, haksız; yalnız doğrulama içindir)."
fi
