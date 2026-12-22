#!/usr/bin/env bash
# Dijitai Finans — otomatik geri yükleme doğrulaması.
# En son yedeği geçici bir veritabanına açar, temel bütünlük kontrollerini çalıştırır, veritabanını siler.
# Üretim veritabanına yazmaz. Anahtarları değiştirmez.
#
# RESTORE_SOURCE=offsite (Paket 06 varsayılanı, OFFSITE_TARGET tanımlıysa): sunucu dışındaki EN SON kopya indirilir,
# sha256 dosyasıyla karşılaştırılır ve o kopya açılır; böylece gerçekten kurtarmada kullanılacak dosya sınanır.
# RESTORE_SOURCE=local: yerel en son dosya kullanılır. Sonuç OPS_STATUS_DIR/restore-test.json dosyasına yazılır.
# 2026-12-22: açılan kopya canlıyla da karşılaştırılır: uygulanmış migration listesi (kopyada canlıda olmayan migration
# varsa hata; canlı daha yeniyse yalnız "geride" sayısı), tablo listesi (farklıysa hata), her tablonun satır sayısı
# (yedekten sonra veri değişebildiği için fark yalnız raporlanır) ve silinemeyen yevmiye tablolarında kopyanın canlıdan
# fazla satırı olmaması (hata). Yalnız sayı okunur; satır içeriği okunmaz, yazılmaz.
set -euo pipefail
umask 077
export LC_COLLATE=C  # sort/join/comm aynı sıralamayı kullansın
: "${BACKUP_DIR:?}" "${AGE_IDENTITY_FILE:?}" "${PGDATABASE:?}"
here="$(cd "$(dirname "$0")" && pwd)"
OPS_STATUS_DIR="${OPS_STATUS_DIR:-}"
source_kind="${RESTORE_SOURCE:-$([ -n "${OFFSITE_TARGET:-}" ] && echo offsite || echo local)}"
started="$(date -u +%FT%TZ)"
tmpdb="finans_restore_test_$(date -u +%Y%m%d%H%M%S)"
work="$(mktemp -d)"
file=""; journals=""; unbalanced=""; overlaps=""; prod_journals=""; dur=0
migrations=""; prod_migrations=""; migrations_behind=""; tables=""; prod_tables=""; rows=""; prod_rows=""; tables_differing=""

json_str() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r' | cut -c1-300; }
write_status() {
  [ -n "$OPS_STATUS_DIR" ] || return 0
  mkdir -p "$OPS_STATUS_DIR" 2>/dev/null || return 0
  local tmp="$OPS_STATUS_DIR/.restore-test.json.$$"
  printf '{"kind":"restore-test","status":"%s","startedAt":"%s","finishedAt":"%s","source":"%s","file":"%s","durationSec":%s,"journals":"%s","prodJournals":"%s","unbalanced":"%s","overlaps":"%s","migrations":"%s","prodMigrations":"%s","migrationsBehind":"%s","tables":"%s","prodTables":"%s","rows":"%s","prodRows":"%s","tablesDiffering":"%s","error":"%s"}\n' \
    "$1" "$started" "$(date -u +%FT%TZ)" "$source_kind" "$(basename "${file:-}")" "$dur" "$journals" "$prod_journals" "$unbalanced" "$overlaps" \
    "$migrations" "$prod_migrations" "$migrations_behind" "$tables" "$prod_tables" "$rows" "$prod_rows" "$tables_differing" "$(json_str "${2:-}")" > "$tmp" || return 0
  chmod 0640 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$OPS_STATUS_DIR/restore-test.json" || true
}
cleanup() { dropdb --if-exists "$tmpdb" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
fail() { trap - ERR; echo "HATA: $1"; write_status fail "$1"; exit "${2:-1}"; }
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

# Canlıyla karşılaştırma: migration listesi, tablo listesi, tablo başına satır sayısı
p() { psql -d "$PGDATABASE" -tAc "$1"; }
mig_sql='SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1'
mig_r=$(q "$mig_sql"); mig_p=$(p "$mig_sql")
migrations=$(printf '%s\n' "$mig_r" | grep -c . || true); prod_migrations=$(printf '%s\n' "$mig_p" | grep -c . || true)
unknown_mig=$(comm -23 <(printf '%s\n' "$mig_r" | sort) <(printf '%s\n' "$mig_p" | sort) | grep -c . || true)
migrations_behind=$(comm -13 <(printf '%s\n' "$mig_r" | sort) <(printf '%s\n' "$mig_p" | sort) | grep -c . || true)
# Tablo başına kesin satır sayısı: sorgu metni katalogdan üretilir (tablo adları format(%I) ile tırnaklanır)
count_sql="SELECT coalesce(string_agg(format('SELECT %L || ''|'' || count(*) FROM public.%I', tablename, tablename), ' UNION ALL ' ORDER BY tablename), 'SELECT NULL WHERE false') FROM pg_tables WHERE schemaname='public'"
cnt_r=$(q "$(q "$count_sql")" | sort); cnt_p=$(p "$(p "$count_sql")" | sort)
tables=$(printf '%s\n' "$cnt_r" | grep -c . || true); prod_tables=$(printf '%s\n' "$cnt_p" | grep -c . || true)
rows=$(printf '%s\n' "$cnt_r" | awk -F'|' '{s+=$2} END{print s+0}'); prod_rows=$(printf '%s\n' "$cnt_p" | awk -F'|' '{s+=$2} END{print s+0}')
table_set_diff=$(diff <(printf '%s\n' "$cnt_r" | cut -d'|' -f1) <(printf '%s\n' "$cnt_p" | cut -d'|' -f1) | grep -c '^[<>]' || true)
tables_differing=$(join -t'|' <(printf '%s\n' "$cnt_r") <(printf '%s\n' "$cnt_p") | awk -F'|' '$2!=$3' | grep -c . || true)
# Kesinleşen yevmiye silinmez (ters kayıtla düzeltilir): kopyada canlıdan fazla satır olamaz
grown=$(join -t'|' <(printf '%s\n' "$cnt_r") <(printf '%s\n' "$cnt_p") | awk -F'|' '($1=="journal"||$1=="journal_line") && $2>$3{print $1}' | paste -sd' ' -)
dur=$(( $(date +%s) - start ))

echo "geri yükleme testi: kaynak=$source_kind dosya=$(basename "$file") süre=${dur}s yevmiye=$journals (canlı=$prod_journals) dengesiz=$unbalanced çakışan_bağ=$overlaps"
[ "$unbalanced" = "0" ] || fail "dengesiz kayıt" 2
[ "$overlaps" = "0" ] || fail "çakışan şube bağı" 3
[ "$journals" -gt 0 ] || [ "$prod_journals" = "0" ] || fail "boş geri yükleme" 4
echo "karşılaştırma: migration=$migrations (canlı=$prod_migrations, geride=$migrations_behind) tablo=$tables (canlı=$prod_tables) satır=$rows (canlı=$prod_rows) sayısı_farklı_tablo=$tables_differing"
[ "$unknown_mig" = "0" ] || fail "yedekte canlıda olmayan $unknown_mig migration var" 5
[ "$migrations" -gt 0 ] || fail "yedekte migration listesi yok" 5
[ "$migrations_behind" = "0" ] || echo "UYARI: yedek canlıdan $migrations_behind migration geride (yedekten sonra yayın yapılmış); sonraki günlük yedekte düzelir"
[ "$table_set_diff" = "0" ] || [ "$migrations_behind" != "0" ] || fail "tablo listesi canlıyla farklı ($table_set_diff tablo)" 6
[ -z "$grown" ] || fail "yedekte canlıdan fazla yevmiye satırı: $grown" 7
write_status ok ""
echo "geri yükleme testi geçti"
