#!/usr/bin/env bash
# Dijitai Finans — günlük şifreli, sunucu dışı yedek.
# pg_dump (custom format) → age ile şifreleme → sha256 → rclone ile sunucu dışına kopya → saklama süresi.
# Şifresiz döküm diske yazılmaz (boru hattı). Yalnız finans_prod veritabanını yedekler.
set -euo pipefail
umask 077

: "${PGDATABASE:?}" "${BACKUP_DIR:?}" "${AGE_RECIPIENTS_FILE:?}" "${OFFSITE_TARGET:?}"
LOCAL_KEEP_DAYS="${LOCAL_KEEP_DAYS:-7}"
OFFSITE_KEEP_DAYS="${OFFSITE_KEEP_DAYS:-35}"
DRY_RUN="${DRY_RUN:-0}"

ts="$(date -u +%Y%m%dT%H%M%SZ)"
name="finans_${PGDATABASE}_${ts}.dump.age"
out="${BACKUP_DIR}/${name}"
mkdir -p "$BACKUP_DIR"

log() { printf '%s yedek: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { log "HATA: $*"; [ -n "${HEALTHCHECK_URL:-}" ] && curl -fsS -m 10 "${HEALTHCHECK_URL}/fail" >/dev/null || true; exit 1; }
trap 'fail "satır $LINENO"' ERR

log "başladı ($PGDATABASE)"
pg_dump --format=custom --compress=6 --no-owner --no-privileges --serializable-deferrable "$PGDATABASE" \
  | age --encrypt --recipients-file "$AGE_RECIPIENTS_FILE" --output "$out.partial"
mv "$out.partial" "$out"
size=$(stat -c %s "$out")
[ "$size" -gt 1024 ] || fail "yedek dosyası beklenenden küçük ($size bayt)"
sha256sum "$out" | awk '{print $1"  '"$name"'"}' > "$out.sha256"
log "yerel dosya hazır: $name ($size bayt)"

if [ "$DRY_RUN" = "1" ]; then
  log "DRY_RUN=1: sunucu dışı kopya atlandı"
else
  rclone copy --config "${RCLONE_CONFIG:?}" --immutable "$out" "$OFFSITE_TARGET/"
  rclone copy --config "$RCLONE_CONFIG" --immutable "$out.sha256" "$OFFSITE_TARGET/"
  rclone check --config "$RCLONE_CONFIG" --one-way --include "$name" "$BACKUP_DIR" "$OFFSITE_TARGET/" \
    || fail "sunucu dışı kopya doğrulanamadı"
  rclone delete --config "$RCLONE_CONFIG" --min-age "${OFFSITE_KEEP_DAYS}d" --include 'finans_*' "$OFFSITE_TARGET/"
  log "sunucu dışı kopya doğrulandı"
fi

find "$BACKUP_DIR" -maxdepth 1 -name 'finans_*' -type f -mtime "+${LOCAL_KEEP_DAYS}" -delete
[ -n "${HEALTHCHECK_URL:-}" ] && curl -fsS -m 10 "$HEALTHCHECK_URL" >/dev/null || true
log "tamamlandı"
