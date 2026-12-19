#!/usr/bin/env bash
# Dijitai Finans — şifreli yedekten geri yükleme.
# Kullanım: restore.sh <yedek.dump.age> <hedef_veritabanı> <age_özel_anahtar_dosyası>
# Güvenlik: varsayılan olarak yalnız BOŞ veya yeni oluşturulacak bir hedefe yükler.
# Üretim veritabanının üzerine yazmak için CONFIRM_OVERWRITE=<hedef_adı> gerekir ve önce o anki durumun yedeği alınmalıdır
# (DEPLOYMENT.md §9 geri dönüş planı). Bu betik canlıda yalnız yetkili kişi tarafından elle çalıştırılır.
# KEEP_OWNERSHIP=1 (felaket kurtarma, docs/FELAKET-KURTARMA.md): sahiplik ve tablo hakları yedekteki gibi geri yüklenir,
# böylece uygulama rolü (RLS, kısıtlı haklar) hemen çalışır. Hedef sunucuda finans_owner/finans_app/finans_backup
# rolleri önceden (deploy/sql/01-roles.sql) bulunmalıdır. Varsayılan (0) geri yükleme testi içindir.
# Paket 10.1: KEEP_OWNERSHIP=1 yalnız tablo haklarını (GRANT/REVOKE) içeren yedekle çalışır. 2026-12-19 öncesi
# yedekler `--no-privileges` ile alındığı için hak içermez; betik bunu algılar ve durur (çıkış 6).
# DATA_ONLY=1 (eski yedekler için felaket kurtarma): hedef veritabanı önceden yedekle AYNI migration listesine kadar
# `prisma migrate deploy` ile kurulmuş olmalıdır (şema, sahiplik ve haklar depodaki migration'lardan gelir). Betik
# migration listelerini karşılaştırır, hedefteki tabloları boşaltır ve yalnız veriyi tetikleyiciler kapalı, tek işlemde yükler.
set -euo pipefail
umask 077
file="${1:?yedek dosyası}"; target="${2:?hedef veritabanı}"; identity="${3:?age özel anahtar dosyası}"

[[ "$target" =~ ^[a-z0-9_]+$ ]] || { echo "Geçersiz veritabanı adı"; exit 2; }
if [ -f "$file.sha256" ]; then
  (cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256") || { echo "Özet doğrulanamadı"; exit 3; }
fi

exists=$(psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${target}'")

if [ "${DATA_ONLY:-0}" = "1" ]; then
  [ "$exists" = "1" ] || { echo "DATA_ONLY: hedef '$target' yok. Önce oluşturup 'prisma migrate deploy' ile kurun."; exit 7; }
  have=$(psql -d "$target" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='_prisma_migrations'")
  [ "$have" = "1" ] || { echo "DATA_ONLY: hedefte migration tablosu yok. Önce 'prisma migrate deploy' çalıştırın."; exit 7; }
  rows=$(psql -d "$target" -tAc "SELECT count(*) FROM tenant")
  if [ "$rows" != "0" ] && [ "${CONFIRM_OVERWRITE:-}" != "$target" ]; then
    echo "Hedef '$target' veri içeriyor. Üzerine yazmak için CONFIRM_OVERWRITE=$target verin."; exit 4
  fi
  # Yedekteki ve hedefteki uygulanmış migration listeleri aynı olmalı (sütun 4 = migration_name, sütun 6 = rolled_back_at)
  dump_m=$(set +o pipefail; age --decrypt --identity "$identity" "$file" | pg_restore --data-only --table=_prisma_migrations -f - \
    | awk -F'\t' '/^COPY /{on=1;next} /^\\\.$/{on=0} on && $6=="\\N"{print $4}' | sort)
  tgt_m=$(psql -d "$target" -tAc "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1" | sort)
  [ -n "$dump_m" ] || { echo "DATA_ONLY: yedekte migration listesi okunamadı"; exit 8; }
  if [ "$dump_m" != "$tgt_m" ]; then
    echo "DATA_ONLY: migration listeleri farklı (yedek $(echo "$dump_m" | wc -l), hedef $(echo "$tgt_m" | wc -l)). Yedeğin sürümüyle aynı uygulama sürümünü kurun."
    diff <(echo "$dump_m") <(echo "$tgt_m") | head -20 || true
    exit 8
  fi
  tables=$(psql -d "$target" -tAc "SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') FROM pg_tables WHERE schemaname='public'")
  psql -d "$target" -v ON_ERROR_STOP=1 -c "TRUNCATE $tables CASCADE" >/dev/null
  age --decrypt --identity "$identity" "$file" \
    | pg_restore --dbname="$target" --data-only --disable-triggers --exit-on-error --single-transaction
  echo "Geri yükleme tamamlandı: $target (yalnız veri; şema, sahiplik ve haklar migration'lardan)."
  exit 0
fi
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
  # Yedek tablo haklarını içeriyor mu? (pg_restore içerik listesinde ACL satırları)
  acl=$(set +o pipefail; age --decrypt --identity "$identity" "$file" | pg_restore -l | grep -c ' ACL ' || true)
  if [ "${acl:-0}" = "0" ]; then
    echo "Bu yedekte tablo hakları (GRANT/REVOKE) yok; KEEP_OWNERSHIP ile açılan veritabanında uygulama rolü hiçbir tabloyu okuyamaz."
    echo "Eski yedekler için DATA_ONLY=1 yöntemini kullanın (docs/FELAKET-KURTARMA.md)."
    [ "$exists" = "1" ] || dropdb "$target" 2>/dev/null || true
    exit 6
  fi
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
