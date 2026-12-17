-- Paket 09.16–09.21 son tamamlamalar. Ekleyici; mevcut kayıtlar değişmez, eski sürüm yeni sütunları yok sayar.

-- 09.16: cari kartı kurum türü (taraf yönü "kind" aynen kalır). TRADE ticari, BANK banka, PUBLIC kamu kurumu, OTHER diğer
ALTER TABLE "counterparty" ADD COLUMN "partyClass" TEXT NOT NULL DEFAULT 'TRADE';
ALTER TABLE "counterparty" ADD CONSTRAINT counterparty_party_class CHECK ("partyClass" IN ('TRADE','BANK','PUBLIC','OTHER'));

-- 09.18: şube personel ihtiyacı (görev × saat aralığı). Kapsam: WEEKDAY, WEEKEND, DOW (haftanın günü), DATE (tarih / özel gün)
CREATE TABLE "staffing_need" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "scope" TEXT NOT NULL,
  "weekday" INTEGER,
  "date" DATE,
  "label" TEXT,
  "jobRoleId" UUID NOT NULL,
  "startTime" TEXT NOT NULL,
  "endTime" TEXT NOT NULL,
  "count" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staffing_need_pkey" PRIMARY KEY ("id"),
  CONSTRAINT sn_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT sn_scope CHECK (
    ("scope" IN ('WEEKDAY','WEEKEND') AND "weekday" IS NULL AND "date" IS NULL)
    OR ("scope" = 'DOW' AND "weekday" BETWEEN 1 AND 7 AND "date" IS NULL)
    OR ("scope" = 'DATE' AND "date" IS NOT NULL AND "weekday" IS NULL)),
  CONSTRAINT sn_times CHECK ("startTime" ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$' AND "endTime" ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$'),
  CONSTRAINT sn_count CHECK ("count" BETWEEN 1 AND 99),
  CONSTRAINT sn_label CHECK ("label" IS NULL OR length(btrim("label")) BETWEEN 1 AND 60)
);
ALTER TABLE "staffing_need" ADD CONSTRAINT sn_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "staffing_need" ADD CONSTRAINT sn_role_fk FOREIGN KEY ("tenantId", "jobRoleId") REFERENCES "job_role"("tenantId", "id");
CREATE INDEX sn_branch_idx ON "staffing_need"("tenantId", "branchId") WHERE "active";

-- 09.18: vardiya molasının başlangıcı (isteğe bağlı; yoksa mola vardiyanın ortasına yerleştirilir ve tahmini sayılır)
ALTER TABLE "work_shift" ADD COLUMN "breakStart" TIMESTAMP(0);
ALTER TABLE "work_shift" ADD CONSTRAINT ws_break_start CHECK (
  "breakStart" IS NULL OR ("kind" = 'WORK' AND "breakMinutes" > 0 AND "breakStart" >= "startsAt" AND "breakStart" + "breakMinutes" * interval '1 minute' <= "endsAt"));

-- 09.19: personel kartından açılan hesap için tek kullanımlık davet (belirteç yalnız sha256 özeti). Kullanıcı kendi parolasını belirler.
CREATE TABLE "user_invite" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_invite_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ui_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT ui_token UNIQUE ("tokenHash")
);
ALTER TABLE "user_invite" ADD CONSTRAINT ui_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
CREATE INDEX ui_user_idx ON "user_invite"("tenantId", "userId");

-- Davet bağlantısı: giriş öncesi (müşteri bağlamı yokken) yalnız ad, geçerlilik ve müşteri/kullanıcı kimliği
CREATE OR REPLACE FUNCTION user_invite_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, "userId" uuid, "userName" text, valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i."tenantId", i."userId", u.name,
         (i."usedAt" IS NULL AND i."revokedAt" IS NULL AND i."expiresAt" > now() AND u.status = 'ACTIVE')
  FROM "user_invite" i JOIN "app_user" u ON u.id = i."userId" AND u."tenantId" = i."tenantId"
  WHERE i."tokenHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION user_invite_lookup(text) FROM PUBLIC;

-- 09.21: OCR test sonucunun örnek türü. REAL gerçek belge, SYNTHETIC sentetik; eski kayıtlar UNKNOWN (gerçek sayılmaz)
ALTER TABLE "ocr_test_run" ADD COLUMN "sampleOrigin" TEXT NOT NULL DEFAULT 'UNKNOWN';
ALTER TABLE "ocr_test_run" ADD CONSTRAINT ocr_test_run_origin CHECK ("sampleOrigin" IN ('REAL','SYNTHETIC','UNKNOWN'));

ALTER TABLE "staffing_need" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_invite" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "staffing_need" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "user_invite" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "staffing_need", "user_invite" TO finans_app;
    GRANT EXECUTE ON FUNCTION user_invite_lookup(text) TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "staffing_need", "user_invite" TO finans_backup;
  END IF;
END $$;
