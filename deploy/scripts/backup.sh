#!/usr/bin/env bash
# Dijitai Finans — günlük şifreli, sunucu dışı yedek.
# pg_dump (custom format) → age ile şifreleme → sha256 → rclone ile sunucu dışına kopya → bayt bayt doğrulama → saklama süresi.
# Şifresiz döküm diske yazılmaz (boru hattı). Yalnız finans_prod veritabanını yedekler. Şifreleme anahtarlarına dokunmaz.
#
# Paket 06: sunucu dışı adımlar artan beklemeyle yeniden denenir (OFFSITE_ATTEMPTS, varsayılan 4: 0/30/90/270 sn);
# kopya indirilerek yerel dosyayla karşılaştırılır (rclone check --download) ve uzak sha256 dosyası doğrulanır.
# Sonuç OPS_STATUS_DIR/backup.json dosyasına yazılır (uygulama bu dosyayı okuyup yöneticiye bildirim üretir).
# Durum dosyasında sır, anahtar veya bağlantı bilgisi bulunmaz.
#
# Paket 10.2 — saatlik yedek: BACKUP_KIND=hourly ile aynı betik saatlik çalışır. Saatlik yedekler ayrı klasörde
# ($BACKUP_DIR/saatlik, $OFFSITE_TARGET/saatlik) ve ayrı saklama süresiyle (varsayılan 48 saat) tutulur; günlük yedeklerin
# adı, yeri ve 35 günlük saklaması değişmez. Günlük ve saatlik iş aynı kilidi kullanır (flock): biri sürerken diğeri bekler,
# aynı anda iki döküm alınmaz. Durum: günlük backup.json, saatlik backup-hourly.json. WAL arşivleme veya PostgreSQL ayarı
# gerektirmez (yalnız pg_dump).
set -euo pipefail
umask 077

: "${PGDATABASE:?}" "${BACKUP_DIR:?}" "${AGE_RECIPIENTS_FILE:?}" "${OFFSITE_TARGET:?}"
BACKUP_KIND="${BACKUP_KIND:-daily}"
LOCAL_KEEP_DAYS="${LOCAL_KEEP_DAYS:-7}"
OFFSITE_KEEP_DAYS="${OFFSITE_KEEP_DAYS:-35}"
HOURLY_KEEP_HOURS="${HOURLY_KEEP_HOURS:-48}"
LOCK_FILE="${LOCK_FILE:-${BACKUP_DIR}/.yedek.lock}"
case "$BACKUP_KIND" in
  daily) LOCK_WAIT_SEC="${LOCK_WAIT_SEC:-3600}"; STATUS_NAME=backup; HIST_LINES=90 ;;
  hourly) LOCK_WAIT_SEC="${LOCK_WAIT_SEC:-1500}"; STATUS_NAME=backup-hourly; HIST_LINES=72
          BACKUP_DIR="${BACKUP_DIR}/saatlik"; OFFSITE_TARGET="${OFFSITE_TARGET%/}/saatlik"
          HEALTHCHECK_URL="${HEALTHCHECK_URL_HOURLY:-}" ;;
  *) echo "BACKUP_KIND daily veya hourly olmalı" >&2; exit 2 ;;
esac
OFFSITE_ATTEMPTS="${OFFSITE_ATTEMPTS:-4}"
RETRY_BASE_SEC="${RETRY_BASE_SEC:-30}"
DRY_RUN="${DRY_RUN:-0}"
OPS_STATUS_DIR="${OPS_STATUS_DIR:-}"
# R2 için önerilen: kova önceden var ve anahtar kovaya kısıtlı → kova oluşturma denemesi yapılmaz (ilk denemedeki 501/403'ün olası nedeni)
RCLONE_FLAGS=(--config "${RCLONE_CONFIG:-/dev/null}" --retries 1 --low-level-retries 5 ${RCLONE_EXTRA_FLAGS:-})

ts="$(date -u +%Y%m%dT%H%M%SZ)"
started="$(date -u +%FT%TZ)"
started_s="$(date +%s)"
data_at=""
name="finans_${PGDATABASE}_${ts}.dump.age"
out="${BACKUP_DIR}/${name}"
mkdir -p "$BACKUP_DIR"
size=0; sha=""; offsite="skipped"; attempts=0; step="başlangıç"

log() { printf '%s yedek (%s): %s\n' "$(date -u +%FT%TZ)" "$BACKUP_KIND" "$*"; }
json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r' | cut -c1-300; }
write_status() {
  [ -n "$OPS_STATUS_DIR" ] || return 0
  mkdir -p "$OPS_STATUS_DIR" 2>/dev/null || return 0
  local tmp="$OPS_STATUS_DIR/.${STATUS_NAME}.json.$$"
  printf '{"kind":"backup","schedule":"%s","status":"%s","dataAt":"%s","startedAt":"%s","finishedAt":"%s","file":"%s","size":%s,"sha256":"%s","offsite":"%s","offsiteAttempts":%s,"durationSec":%s,"step":"%s","error":"%s"}\n' \
    "$BACKUP_KIND" "$1" "$data_at" "$started" "$(date -u +%FT%TZ)" "$name" "$size" "$sha" "$offsite" "$attempts" "$(( $(date +%s) - started_s ))" "$(json_str "$step")" "$(json_str "${2:-}")" > "$tmp" || return 0
  chmod 0640 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$OPS_STATUS_DIR/${STATUS_NAME}.json" || true
  # Geçmiş: günlükte son 90, saatlikte son 72 satır
  { cat "$OPS_STATUS_DIR/${STATUS_NAME}.json"; [ ! -f "$OPS_STATUS_DIR/${STATUS_NAME}-history.jsonl" ] || head -n $((HIST_LINES - 1)) "$OPS_STATUS_DIR/${STATUS_NAME}-history.jsonl"; } > "$tmp.h" 2>/dev/null && chmod 0640 "$tmp.h" && mv -f "$tmp.h" "$OPS_STATUS_DIR/${STATUS_NAME}-history.jsonl" || rm -f "$tmp.h"
}
fail() {
  trap - ERR
  log "HATA ($step): $*"
  write_status fail "$*"
  [ -n "${HEALTHCHECK_URL:-}" ] && curl -fsS -m 10 "${HEALTHCHECK_URL}/fail" >/dev/null || true
  exit 1
}
trap 'fail "beklenmeyen hata, satır $LINENO"' ERR

# Sunucu dışı adımı yeniden dene: 1. deneme hemen, sonra RETRY_BASE_SEC × 1, 3, 9 sn bekle
offsite_once() {
  rclone copy "${RCLONE_FLAGS[@]}" --immutable "$out" "$OFFSITE_TARGET/" \
    && rclone copy "${RCLONE_FLAGS[@]}" --immutable "$out.sha256" "$OFFSITE_TARGET/" \
    && rclone check "${RCLONE_FLAGS[@]}" --one-way --download --include "$name" --include "$name.sha256" "$BACKUP_DIR" "$OFFSITE_TARGET/"
}

step="kilit"
# Günlük ve saatlik yedek aynı anda döküm almaz: kilit bekleme süresi dolarsa bu çalışma başarısız sayılır ve bildirilir
exec 9>"$LOCK_FILE"
if ! flock -w "$LOCK_WAIT_SEC" 9; then fail "başka bir yedek ${LOCK_WAIT_SEC} sn içinde bitmedi (çakışma); bu çalışma atlandı"; fi
# Dosya adı ve başlangıç zamanı kilit alındıktan sonra belirlenir (bekleme sonrası döküm anını yansıtsın)
ts="$(date -u +%Y%m%dT%H%M%SZ)"; started="$(date -u +%FT%TZ)"; started_s="$(date +%s)"
name="finans_${PGDATABASE}_${ts}.dump.age"; out="${BACKUP_DIR}/${name}"
log "başladı ($PGDATABASE)"
step="döküm ve şifreleme"
# Paket 10.1: sahiplik ve tablo hakları yedekte tutulur (felaket kurtarmada uygulama rolü hemen çalışsın).
# Haftalık geri yükleme testi hakları yine yüklemez (restore.sh varsayılan kipi --no-owner --no-privileges kullanır).
# Paket 10.2: verinin gerçek anı = döküm anlık görüntüsünün alındığı an (pg_dump başlangıcı). Kurtarma noktası bu zamana
# göre ölçülür; yükleme veya doğrulama bitişi veri kaybı penceresini olduğundan kısa göstermesin.
data_at="$(date -u +%FT%TZ)"
pg_dump --format=custom --compress=6 --serializable-deferrable "$PGDATABASE" \
  | age --encrypt --recipients-file "$AGE_RECIPIENTS_FILE" --output "$out.partial"
mv "$out.partial" "$out"
size=$(stat -c %s "$out")
[ "$size" -gt 1024 ] || fail "yedek dosyası beklenenden küçük ($size bayt)"
step="bütünlük özeti"
sha=$(sha256sum "$out" | awk '{print $1}')
printf '%s  %s\n' "$sha" "$name" > "$out.sha256"
# Şifreli dosyanın age biçiminde olduğunu doğrula (başlık)
head -c 22 "$out" | grep -q '^age-encryption.org/v1' || fail "dosya age biçiminde değil"
log "yerel dosya hazır: $name ($size bayt)"

if [ "$DRY_RUN" = "1" ]; then
  log "DRY_RUN=1: sunucu dışı kopya atlandı"
else
  step="sunucu dışı kopya"
  wait_s=0
  while :; do
    attempts=$((attempts + 1))
    if offsite_once; then offsite="verified"; break; fi
    if [ "$attempts" -ge "$OFFSITE_ATTEMPTS" ]; then offsite="failed"; fail "sunucu dışı kopya $attempts denemede doğrulanamadı"; fi
    wait_s=$(( attempts == 1 ? RETRY_BASE_SEC : wait_s * 3 ))
    log "sunucu dışı kopya denemesi $attempts başarısız; ${wait_s} sn sonra yeniden denenecek"
    sleep "$wait_s"
  done
  log "sunucu dışı kopya bayt bayt doğrulandı (deneme: $attempts)"
  step="saklama süresi"
  # Saklama: günlük 35 gün (yalnız kök klasör, saatlik alt klasöre dokunmaz), saatlik 48 saat (yalnız saatlik klasör)
  if [ "$BACKUP_KIND" = hourly ]; then keep="${HOURLY_KEEP_HOURS}h"; else keep="${OFFSITE_KEEP_DAYS}d"; fi
  rclone delete "${RCLONE_FLAGS[@]}" --max-depth 1 --min-age "$keep" --include 'finans_*' "$OFFSITE_TARGET/" \
    || log "uyarı: eski sunucu dışı yedekler silinemedi (yedek geçerli)"
fi

step="yerel saklama süresi"
if [ "$BACKUP_KIND" = hourly ]; then
  find "$BACKUP_DIR" -maxdepth 1 -name 'finans_*' -type f -mmin "+$((HOURLY_KEEP_HOURS * 60))" -delete
else
  find "$BACKUP_DIR" -maxdepth 1 -name 'finans_*' -type f -mtime "+${LOCAL_KEEP_DAYS}" -delete
fi
write_status ok ""
[ -n "${HEALTHCHECK_URL:-}" ] && curl -fsS -m 10 "$HEALTHCHECK_URL" >/dev/null || true
log "tamamlandı"
