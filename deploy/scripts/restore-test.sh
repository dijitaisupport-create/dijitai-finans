#!/usr/bin/env bash
# Dijitai Finans — otomatik geri yükleme testi.
# En son yedeği geçici bir veritabanına açar, temel bütünlük kontrollerini çalıştırır, veritabanını siler.
# Üretim veritabanına yazmaz.
set -euo pipefail
umask 077
: "${BACKUP_DIR:?}" "${AGE_IDENTITY_FILE:?}" "${PGDATABASE:?}"
here="$(cd "$(dirname "$0")" && pwd)"
latest=$(ls -1t "$BACKUP_DIR"/finans_*.dump.age 2>/dev/null | head -1)
[ -n "$latest" ] || { echo "Yedek bulunamadı"; exit 1; }
tmpdb="finans_restore_test_$(date -u +%Y%m%d%H%M%S)"
cleanup() { dropdb --if-exists "$tmpdb" >/dev/null 2>&1 || true; }
trap cleanup EXIT

start=$(date +%s)
"$here/restore.sh" "$latest" "$tmpdb" "$AGE_IDENTITY_FILE"
q() { psql -d "$tmpdb" -tAc "$1"; }

journals=$(q 'SELECT count(*) FROM journal')
unbalanced=$(q 'SELECT count(*) FROM (SELECT "journalId", "businessId" FROM journal_line GROUP BY 1,2 HAVING sum(amount) <> 0) x')
overlaps=$(q "SELECT count(*) FROM branch_assignment a JOIN branch_assignment b ON a.\"branchId\"=b.\"branchId\" AND a.id<b.id AND daterange(a.\"validFrom\", a.\"validTo\", '[]') && daterange(b.\"validFrom\", b.\"validTo\", '[]')")
prod_journals=$(psql -d "$PGDATABASE" -tAc 'SELECT count(*) FROM journal')
dur=$(( $(date +%s) - start ))

echo "geri yükleme testi: dosya=$(basename "$latest") süre=${dur}s yevmiye=$journals (canlı=$prod_journals) dengesiz=$unbalanced çakışan_bağ=$overlaps"
[ "$unbalanced" = "0" ] || { echo "HATA: dengesiz kayıt"; exit 2; }
[ "$overlaps" = "0" ] || { echo "HATA: çakışan şube bağı"; exit 3; }
[ "$journals" -gt 0 ] || [ "$prod_journals" = "0" ] || { echo "HATA: boş geri yükleme"; exit 4; }
echo "geri yükleme testi geçti"
