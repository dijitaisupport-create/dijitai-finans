#!/usr/bin/env bash
# Dijitai Finans — Paket 04 (şube personeli rolü) ve Paket 05 için geri dönüş uyumluluğu.
# 2bd07df ve öncesi `UserRole` içinde BRANCH_STAFF değerini tanımaz: bu roldeki bir hesap varken eski sürümde
# Kullanıcılar listesi ve o hesabın girişi 500 verir. Bu betik eski sürüme dönmeden ÖNCE şube personeli hesaplarını
# geçici olarak "kapalı finans çalışanı, kapsamsız, izinsiz" yapar ve özgün rol/durum/kapsamı ayrı tabloda saklar;
# yeni sürüme yeniden geçtikten SONRA geri yükler. Finansal kayıtlara dokunmaz. Oturumlar düşer (scopeVersion artar).
#
# Kullanım (sunucuda, sahip rolüyle):
#   sudo deploy/scripts/rollback-compat.sh hazirla [veritabanı]   # release.sh <eski sürüm> ÖNCESİ
#   sudo deploy/scripts/rollback-compat.sh geri-al [veritabanı]   # release.sh <yeni sürüm> SONRASI
#   sudo deploy/scripts/rollback-compat.sh durum   [veritabanı]   # yalnız okur, tablo oluşturmaz
# Yerelde: PSQL="psql postgresql://finans_owner:...@localhost/finans_rb" deploy/scripts/rollback-compat.sh hazirla
set -euo pipefail
mode="${1:?hazirla | geri-al | durum}"
db="${2:-finans_prod}"
PSQL="${PSQL:-sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d $db}"
run() { $PSQL -v ON_ERROR_STOP=1 -X -q "$@"; }

# Bekletme tablosu yalnız "hazirla" ile oluşturulur ve "geri-al" sonunda kaldırılır. "durum" hiçbir şey yazmaz.
# Tablo yedek rolüne okunur kılınır: aksi halde pg_dump (finans_backup) "permission denied" ile yedeği bozar.
create_hold() {
  run <<'SQL'
SET client_min_messages = warning;
CREATE TABLE IF NOT EXISTS ops_rollback_role_hold (
  "userId" uuid PRIMARY KEY,
  "tenantId" uuid NOT NULL,
  role text NOT NULL,
  status text NOT NULL,
  permissions text[] NOT NULL,
  scopes jsonb NOT NULL,
  "heldAt" timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ops_rollback_role_hold FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN GRANT SELECT ON ops_rollback_role_hold TO finans_backup; END IF;
END $$;
SQL
}
has_hold() { [ "$(run -At -c "SELECT to_regclass('public.ops_rollback_role_hold') IS NOT NULL")" = "t" ]; }

case "$mode" in
  hazirla)
    create_hold
    run <<'SQL'
BEGIN;
INSERT INTO ops_rollback_role_hold ("userId", "tenantId", role, status, permissions, scopes)
SELECT u.id, u."tenantId", u.role::text, u.status::text, u.permissions::text[],
       coalesce((SELECT jsonb_agg(jsonb_build_object('businessId', s."businessId", 'branchId', s."branchId")) FROM user_scope s WHERE s."userId" = u.id), '[]'::jsonb)
FROM app_user u WHERE u.role::text = 'BRANCH_STAFF'
ON CONFLICT ("userId") DO NOTHING;
DELETE FROM user_scope s USING ops_rollback_role_hold h WHERE s."userId" = h."userId";
UPDATE app_user u SET role = 'FINANCE_STAFF', status = 'DISABLED', permissions = '{}', "scopeVersion" = u."scopeVersion" + 1
FROM ops_rollback_role_hold h WHERE u.id = h."userId";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE role::text = 'BRANCH_STAFF') THEN RAISE EXCEPTION 'BRANCH_STAFF hesabı kaldı'; END IF;
END $$;
COMMIT;
SQL
    ;;
  geri-al)
    has_hold || { echo "Bekletilen hesap tablosu yok; geri alınacak bir şey yok"; exit 0; }
    run <<'SQL'
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'UserRole' AND e.enumlabel = 'BRANCH_STAFF') THEN
    RAISE EXCEPTION 'Önce Paket 04 veya sonrası sürüme geçin (UserRole içinde BRANCH_STAFF yok)';
  END IF;
END $$;
UPDATE app_user u SET role = h.role::"UserRole", status = h.status::"UserStatus", permissions = h.permissions, "scopeVersion" = u."scopeVersion" + 1
FROM ops_rollback_role_hold h WHERE u.id = h."userId";
INSERT INTO user_scope (id, "tenantId", "userId", "businessId", "branchId")
SELECT gen_random_uuid(), h."tenantId", h."userId", (x->>'businessId')::uuid, (x->>'branchId')::uuid
FROM ops_rollback_role_hold h, jsonb_array_elements(h.scopes) x;
DELETE FROM ops_rollback_role_hold;
DROP TABLE ops_rollback_role_hold;
COMMIT;
SQL
    ;;
  durum) ;;
  *) echo "Bilinmeyen komut: $mode"; exit 2 ;;
esac
if has_hold; then run -At -c "SELECT 'bekleyen_hesap=' || count(*) FROM ops_rollback_role_hold"; else echo "bekleyen_hesap=0"; fi
run -At -c "SELECT 'sube_personeli=' || count(*) FROM app_user WHERE role::text = 'BRANCH_STAFF'"
# Paket 05 (6fc1bc2'ye dönüşten önce sıfır olmalı): eski sürüm bunları göstermez veya farklı işler.
# Tablo/sütun yoksa (Paket 05 migration'ı uygulanmadı) satır yazılmaz.
for q in \
  "SELECT 'onay_bekleyen_gun_sonu=' || count(*) FROM shift WHERE \"salesStatus\" = 'PENDING'" \
  "SELECT 'teslim_alinmamis_nakit=' || count(*) FROM cash_remittance WHERE status = 'PENDING'" \
  "SELECT 'onay_bekleyen_sayim_farki=' || count(*) FROM cash_count WHERE \"diffStatus\" = 'PENDING'" \
  "SELECT 'kendiliginden_onay_acik_musteri=' || count(*) FROM control_setting WHERE \"branchAutoApprove\""; do
  run -At -c "$q" 2>/dev/null || true
done
