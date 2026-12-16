#!/usr/bin/env bash
# Dijitai Finans — otomatik geri yükleme doğrulaması.
# En son yedeği geçici bir veritabanına açar, temel bütünlük kontrollerini çalıştırır, veritabanını siler.
# Üretim veritabanına yazmaz. Anahtarları değiştirmez.
#
# RESTORE_SOURCE=offsite (Paket 06 varsayılanı, OFFSITE_TARGET tanımlıysa): sunucu dışındaki EN SON kopya indirilir,
# sha256 dosyasıyla karşılaştırılır ve o kopya açılır; böylece gerçekten kurtarmada kullanılacak dosya sınanır.
# RESTORE_SOURCE=local: yerel en son dosya kullanılır. Sonuç OPS_STATUS_DIR/restore-test.json dosyasına yazılır.
set -euo pipefail
umask 077
: "${BACKUP_DIR:?}" "${AGE_IDENTITY_FILE:?}" "${PGDATABASE:?}"
here="$(cd "$(dirname "$0")" && pwd)"
OPS_STATUS_DIR="${OPS_STATUS_DIR:-}"
source_kind="${RESTORE_SOURCE:-$([ -n "${OFFSITE_TARGET:-}" ] && echo offsite || echo local)}"
started="$(date -u +%FT%TZ)"
tmpdb="finans_restore_test_$(date -u +%Y%m%d%H%M%S)"
work="$(mktemp -d)"
file=""; journals=""; unbalanced=""; overlaps=""; prod_journals=""; dur=0

json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r' | cut -c1-300; }
write_status() {
  [ -n "$OPS_STATUS_DIR" ] || return 0
  mkdir -p "$OPS_STATUS_DIR" 2>/dev/null || return 0
  local tmp="$OPS_STATUS_DIR/.restore-test.json.$$"
  printf '{"kind":"restore-test","status":"%s","startedAt":"%s","finishedAt":"%s","source":"%s","file":"%s","durationSec":%s,"journals":"%s","prodJournals":"%s","unbalanced":"%s","overlaps":"%s","error":"%s"}\n' \
    "$1" "$started" "$(date -u +%FT%TZ)" "$source_kind" "$(basename "${file:-}")" "$dur" "$journals" "$prod_journals" "$unbalanced" "$overlaps" "$(json_str "${2:-}")" > "$tmp" || return 0
  chmod 0640 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$OPS_STATUS_DIR/restore-test.json" || true
}
cleanup() { dropdb --if-exists "$tmpdb" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
fail() { trap - ERR; echo "HATA: $*"; write_status fail "$*"; exit "${2:-1}"; }
trap 'fail "beklenmeyen hata, satır $LINENO"' ERR

start=$(date +%s)
if [ "$source_kind" = "offsite" ]; then
  : "${OFFSITE_TARGET:?}" "${RCLONE_CONFIG:?}"
  latest=$(rclone lsf --config "$RCLONE_CONFIG" --files-only --include 'finans_*.dump.age' "$OFFSITE_TARGET/" | sort | tail -1)
  [ -n "$latest" ] || fail "sunucu dışında yedek bulunamadı"
  rclone copy --config "$RCLONE_CONFIG" --include "$latest" --include "$latest.sha256" "$OFFSITE_TARGET/" "$work/" \
    || fail "sunucu dışı yedek indirilemedi"
  file="$work/$latest"
  [ -f "$file.sha256" ] || fail "sunucu dışı yedeğin sha256 dosyası yok"
else
  file=$(ls -1t "$BACKUP_DIR"/finans_*.dump.age 2>/dev/null | head -1)
  [ -n "$file" ] || fail "yerel yedek bulunamadı"
fi
# restore.sh sha256 dosyası varsa önce özeti doğrular
"$here/restore.sh" "$file" "$tmpdb" "$AGE_IDENTITY_FILE" || fail "geri yükleme başarısız"
q() { psql -d "$tmpdb" -tAc "$1"; }

journals=$(q 'SELECT count(*) FROM journal')
unbalanced=$(q 'SELECT count(*) FROM (SELECT "journalId", "businessId" FROM journal_line GROUP BY 1,2 HAVING sum(amount) <> 0) x')
overlaps=$(q "SELECT count(*) FROM branch_assignment a JOIN branch_assignment b ON a.\"branchId\"=b.\"branchId\" AND a.id<b.id AND daterange(a.\"validFrom\", a.\"validTo\", '[]') && daterange(b.\"validFrom\", b.\"validTo\", '[]')")
prod_journals=$(psql -d "$PGDATABASE" -tAc 'SELECT count(*) FROM journal')
dur=$(( $(date +%s) - start ))

echo "geri yükleme testi: kaynak=$source_kind dosya=$(basename "$file") süre=${dur}s yevmiye=$journals (canlı=$prod_journals) dengesiz=$unbalanced çakışan_bağ=$overlaps"
[ "$unbalanced" = "0" ] || fail "dengesiz kayıt" 2
[ "$overlaps" = "0" ] || fail "çakışan şube bağı" 3
[ "$journals" -gt 0 ] || [ "$prod_journals" = "0" ] || fail "boş geri yükleme" 4
write_status ok ""
echo "geri yükleme testi geçti"
