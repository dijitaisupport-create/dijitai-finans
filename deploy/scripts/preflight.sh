#!/usr/bin/env bash
# Dijitai Finans — yayın öncesi kontrol (sunucuda root ile, yayından hemen önce).
# Canlı veritabanına YAZMAZ. Adımlar:
#  1) canlı sağlık + yayındaki sürüm  2) canlı veri özeti (snapshot.sql, salt okunur)
#  3) yeni şifreli yedek (dijitai-finans-backup.service) + sunucu dışı kopya doğrulaması
#  4) yedeği geçici veritabanına aç (restore-test.key)  5) geçici kopyanın özeti canlıyla aynı mı
#  6) yeni sürümün migration'larını geçici kopyada uygula  7) migration sonrası özet: veri kaybı / bakiye değişimi yok mu
#  8) geçici veritabanını sil. Sonuç ve özet dosyaları /root/dijitai-finans-preflight/<zaman> altında kalır.
# Kullanım: preflight.sh <sha>
# Yerel deneme için: BACKUP_FILE=<dosya.age> verilirse yedek servisi çalıştırılmaz; REL_DIR, PG_AS, SKIP_HEALTH ile ayarlanır.
set -euo pipefail
umask 077
REF="${1:?yayınlanacak sha}"
BASE="${BASE:-/opt/dijitai-finans}"; ETC="${ETC:-/etc/dijitai-finans}"; APP_USER="${APP_USER:-dijitai-finans}"
API_PORT="${API_PORT:-4100}"
PG_AS="${PG_AS:-sudo -u postgres}"
here="$(cd "$(dirname "$0")" && pwd)"
ts="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT_DIR:-/root/dijitai-finans-preflight}/$ts"; mkdir -p "$OUT"
log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*" | tee -a "$OUT/sonuc.txt"; }
tmpdb="finans_preflight_${ts,,}"; tmpdb="${tmpdb//[^a-z0-9_]/_}"
cleanup() { $PG_AS dropdb --if-exists "$tmpdb" >/dev/null 2>&1 || true; }
trap cleanup EXIT
set -a; . "$ETC/backup.env"; set +a
PROD="${PROD_DB:-$PGDATABASE}"
snap() { $PG_AS psql -X -q -v ON_ERROR_STOP=1 -d "$1" < "$here/snapshot.sql" > "$2"; }

log "1) Canlı durum"
if [ -z "${SKIP_HEALTH:-}" ]; then
  log "   yayındaki sürüm: $(basename "$(readlink -f "$BASE/current")")"
  curl -fsS -m 5 "http://127.0.0.1:$API_PORT/api/saglik" >/dev/null && log "   sağlık: tamam" || { log "HATA: canlı sağlık kontrolü başarısız"; exit 10; }
fi
log "   uygulanmış migration sayısı: $($PG_AS psql -X -tAc 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL' -d "$PROD")"

log "2) Canlı veri özeti (salt okunur)"
snap "$PROD" "$OUT/canli-once.txt"
log "   $(grep -c '^count|' "$OUT/canli-once.txt") tablo, $(awk -F'|' '$1=="count" && $2=="journal"{print $3}' "$OUT/canli-once.txt") yevmiye, dengesiz: $(awk -F'|' '$1=="unbalanced"{print $2}' "$OUT/canli-once.txt")"

log "3) Şifreli yedek"
if [ -n "${BACKUP_FILE:-}" ]; then file="$BACKUP_FILE"
else
  systemctl start dijitai-finans-backup.service || { log "HATA: yedek servisi başarısız"; journalctl -u dijitai-finans-backup -n 20 --no-pager | tee -a "$OUT/sonuc.txt"; exit 11; }
  file=$(ls -1t "$BACKUP_DIR"/finans_*.dump.age | head -1)
  (cd "$BACKUP_DIR" && sha256sum -c "$(basename "$file").sha256" >/dev/null) || { log "HATA: yedek özeti tutmuyor"; exit 12; }
  sudo -u dijitai-finans-backup rclone --config "$RCLONE_CONFIG" lsf "$OFFSITE_TARGET/" --include "$(basename "$file")" | grep -q . \
    || { log "HATA: yedek sunucu dışında bulunamadı"; exit 13; }
  log "   sunucu dışı kopya doğrulandı"
fi
log "   yedek: $(basename "$file") ($(stat -c %s "$file") bayt)"
# Not: yedek ile özet arasında yeni kayıt girilmiş olabilir; 5. adım farkı ayrıca gösterir.
snap "$PROD" "$OUT/canli-yedek-ani.txt"

log "4) Yedeği geçici veritabanına açma: $tmpdb"
$PG_AS createdb -O finans_owner -T template0 -E UTF8 "$tmpdb"
age --decrypt --identity "$AGE_IDENTITY_FILE" "$file" \
  | $PG_AS pg_restore --dbname="$tmpdb" --role=finans_owner --no-owner --no-privileges --exit-on-error --single-transaction \
  || { log "HATA: geri yükleme başarısız"; exit 14; }
log "   geri yükleme tamam"

log "5) Geri yüklenen kopya canlıyla aynı mı"
snap "$tmpdb" "$OUT/kopya-once.txt"
if cmp -s "$OUT/canli-yedek-ani.txt" "$OUT/kopya-once.txt"; then log "   kopya canlıyla birebir aynı"
elif "$here/compare-snapshot.sh" "$OUT/kopya-once.txt" "$OUT/canli-yedek-ani.txt" >> "$OUT/sonuc.txt" 2>&1; then
  log "   kopya canlıyla aynı (yalnız yedekten sonra eklenen kayıt farkı olabilir)"
else log "UYARI: kopya ile canlı arasında fark var (yedekten sonra kayıt girilmiş olabilir); ayrıntı sonuc.txt"; fi

log "6) Yeni sürümün migration'ları geçici kopyada: $REF"
REL="${REL_DIR:-}"
if [ -z "$REL" ]; then
  sudo -u "$APP_USER" -H git -C "$BASE/repo" fetch --tags origin
  SHA=$(sudo -u "$APP_USER" -H git -C "$BASE/repo" rev-parse --verify "$REF^{commit}")
  REL="$BASE/releases/$SHA"
  [ -d "$REL" ] || sudo -u "$APP_USER" -H git -C "$BASE/repo" worktree add --detach "$REL" "$SHA"
  (cd "$REL" && sudo -u "$APP_USER" -H env CI=true corepack pnpm install --frozen-lockfile >/dev/null)
fi
owner_url=$(grep '^DATABASE_OWNER_URL=' "$ETC/migrate.env" | cut -d= -f2- | tr -d '"')
tmp_url="${owner_url%/*}/$tmpdb"
mig_out="$OUT/migration-prova.txt"
if (cd "$REL/apps/api" && ${MIGRATE_AS:-sudo -u $APP_USER -H} env DATABASE_OWNER_URL="$tmp_url" corepack pnpm exec prisma migrate deploy) > "$mig_out" 2>&1; then
  log "   $(grep -c 'Applying migration' "$mig_out" || true) migration uygulandı"
else
  sed -E 's#postgresql://[^@]*@#postgresql://***@#g' "$mig_out" | tail -20 | tee -a "$OUT/sonuc.txt"; log "HATA: migration provası başarısız"; exit 15
fi

log "7) Migration sonrası karşılaştırma"
snap "$tmpdb" "$OUT/kopya-sonra.txt"
if "$here/compare-snapshot.sh" "$OUT/kopya-once.txt" "$OUT/kopya-sonra.txt" | tee -a "$OUT/sonuc.txt"; then
  log "ÖN KONTROL GEÇTİ. Yedek: $(basename "$file"). Yayın: release.sh $REF"
else
  log "ÖN KONTROL BAŞARISIZ: yayın yapmayın"; exit 16
fi
