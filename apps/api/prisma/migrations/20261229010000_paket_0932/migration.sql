-- Paket 09.32: şube yöneticisi ve ekip yönetim merkezi. Ekleyici: mevcut tablo ve sütunlar silinmez,
-- eski kod (09.30) bu şemada çalışmaya devam eder. Finans, stok ve bordro tablolarına dokunulmaz.

-- 1) Departman kataloğu (merkezden yönetilir). Unvan, departman ve sistem yetkisi birbirinden bağımsızdır.
CREATE TABLE "department" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 100,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "department_pkey" PRIMARY KEY ("id"),
  CONSTRAINT dep_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT dep_name CHECK (length(btrim("name")) BETWEEN 2 AND 60)
);
CREATE UNIQUE INDEX dep_name_once ON "department"("tenantId", lower(btrim("name")));

-- Mevcut serbest metin departmanlar kataloğa taşınır (metin sütunu korunur)
INSERT INTO "department" ("tenantId", "name")
SELECT DISTINCT ON ("tenantId", lower(btrim("department"))) "tenantId", btrim("department")
FROM "employee" WHERE "department" IS NOT NULL AND length(btrim("department")) BETWEEN 2 AND 60
ORDER BY "tenantId", lower(btrim("department")), btrim("department");

ALTER TABLE "employee" ADD COLUMN "departmentId" UUID;
ALTER TABLE "employee" ADD CONSTRAINT employee_department_fk FOREIGN KEY ("tenantId", "departmentId") REFERENCES "department"("tenantId", "id");
UPDATE "employee" e SET "departmentId" = d."id" FROM "department" d
WHERE d."tenantId" = e."tenantId" AND e."department" IS NOT NULL AND lower(btrim(d."name")) = lower(btrim(e."department"));

-- Vardiyaya özel departman (geçici olarak başka bölümde çalışma); boşsa personelin departmanı
ALTER TABLE "work_shift" ADD COLUMN "departmentId" UUID;
ALTER TABLE "work_shift" ADD CONSTRAINT ws_department_fk FOREIGN KEY ("tenantId", "departmentId") REFERENCES "department"("tenantId", "id");

-- 2) Departman bazlı ihtiyaç: görev VEYA departman (tam olarak biri)
ALTER TABLE "staffing_need" ALTER COLUMN "jobRoleId" DROP NOT NULL;
ALTER TABLE "staffing_need" ADD COLUMN "departmentId" UUID;
ALTER TABLE "staffing_need" ADD CONSTRAINT sn_department_fk FOREIGN KEY ("tenantId", "departmentId") REFERENCES "department"("tenantId", "id");
ALTER TABLE "staffing_need" ADD CONSTRAINT sn_one_target CHECK (("jobRoleId" IS NULL) <> ("departmentId" IS NULL));

-- 3) Vardiya grupları: şablon şube bazında ad + saat + grup
ALTER TABLE "shift_template" ADD COLUMN "groupKind" TEXT;
ALTER TABLE "shift_template" ADD CONSTRAINT st_group_kind CHECK ("groupKind" IS NULL OR "groupKind" IN ('MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM'));
UPDATE "shift_template" SET "groupKind" = CASE
  WHEN "startTime" IS NULL THEN 'CUSTOM'
  WHEN "startTime" >= '05:00' AND "startTime" < '10:00' THEN 'MORNING'
  WHEN "startTime" >= '10:00' AND "startTime" < '14:00' THEN 'MID'
  WHEN "startTime" >= '14:00' AND "startTime" < '20:00' THEN 'EVENING'
  ELSE 'NIGHT' END
WHERE "kind" = 'WORK';

-- Raporlu (sağlık raporu) izin türü
ALTER TABLE "shift_template" DROP CONSTRAINT st_kind;
ALTER TABLE "shift_template" ADD CONSTRAINT st_kind CHECK ("kind" IN ('WORK','WEEKLY_OFF','ANNUAL_LEAVE','OTHER_LEAVE','SICK_LEAVE'));
ALTER TABLE "work_shift" DROP CONSTRAINT ws_kind;
ALTER TABLE "work_shift" ADD CONSTRAINT ws_kind CHECK ("kind" IN ('WORK','WEEKLY_OFF','ANNUAL_LEAVE','OTHER_LEAVE','SICK_LEAVE'));

-- Geç kalma toleransı (dakika)
ALTER TABLE "branch_setting" ADD COLUMN "lateGraceMinutes" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_late_grace CHECK ("lateGraceMinutes" BETWEEN 0 AND 120);

-- 4) Sorumluluk dağılımı: yeni türler, kritik işaret, gün/vardiya bazında geçici atama
ALTER TABLE "responsibility_template" DROP CONSTRAINT rt_kind;
ALTER TABLE "responsibility_template" ADD CONSTRAINT rt_kind CHECK ("kind" IN ('GOODS_RECEIPT','STOCK_COUNT','WASTE','CASH','CLEANING','GENERAL','OPENING','CLOSING','BAR','STORAGE','FLOOR','SHIFT_LEAD'));
ALTER TABLE "responsibility_template" ADD COLUMN "critical" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "responsibility_template" ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 100;
ALTER TABLE "employee_responsibility" DROP CONSTRAINT er_kind;
ALTER TABLE "employee_responsibility" ADD CONSTRAINT er_kind CHECK ("kind" IN ('GOODS_RECEIPT','STOCK_COUNT','WASTE','CASH','CLEANING','GENERAL','OPENING','CLOSING','BAR','STORAGE','FLOOR','SHIFT_LEAD'));
ALTER TABLE "employee_responsibility" ADD COLUMN "forDate" DATE;
ALTER TABLE "employee_responsibility" ADD COLUMN "shiftGroup" TEXT;
ALTER TABLE "employee_responsibility" ADD COLUMN "critical" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "employee_responsibility" ADD CONSTRAINT er_shift_group CHECK ("shiftGroup" IS NULL OR ("forDate" IS NOT NULL AND "shiftGroup" IN ('MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM')));
DROP INDEX er_live_once;
CREATE UNIQUE INDEX er_live_once ON "employee_responsibility"("tenantId", "employeeId", "branchId", lower("name"), COALESCE("forDate", DATE '1900-01-01'), COALESCE("shiftGroup", '')) WHERE "endedAt" IS NULL;
CREATE INDEX er_branch_day ON "employee_responsibility"("tenantId", "branchId", "forDate") WHERE "endedAt" IS NULL;

-- 5) İzin talebi. Karar veren talep edenden farklı olmalı; onay mevcut vardiya programına izin satırı yazar.
CREATE TABLE "leave_request" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "dateFrom" DATE NOT NULL,
  "dateTo" DATE NOT NULL,
  "note" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "requestedById" UUID NOT NULL,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  "decisionNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "leave_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT lr_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT lr_kind CHECK ("kind" IN ('ANNUAL_LEAVE', 'OTHER_LEAVE', 'SICK_LEAVE')),
  CONSTRAINT lr_status CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT lr_dates CHECK ("dateTo" >= "dateFrom" AND "dateTo" - "dateFrom" <= 30),
  CONSTRAINT lr_note CHECK ("note" IS NULL OR length("note") <= 300),
  CONSTRAINT lr_decision_note CHECK ("decisionNote" IS NULL OR length("decisionNote") <= 300),
  CONSTRAINT lr_not_self CHECK ("decidedById" IS NULL OR "decidedById" <> "requestedById")
);
ALTER TABLE "leave_request" ADD CONSTRAINT lr_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "leave_request" ADD CONSTRAINT lr_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE INDEX lr_branch_idx ON "leave_request"("tenantId", "branchId", "status");

-- 6) Uyarı onayı: hesaplanan uyarı bir kez "görüldü" işaretlenince aynı gün yeniden gösterilmez
CREATE TABLE "staff_alert_ack" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "alertKey" TEXT NOT NULL,
  "forDate" DATE NOT NULL,
  "ackById" UUID NOT NULL,
  "ackAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_alert_ack_pkey" PRIMARY KEY ("id"),
  CONSTRAINT saa_key CHECK (length("alertKey") BETWEEN 3 AND 200)
);
ALTER TABLE "staff_alert_ack" ADD CONSTRAINT saa_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE UNIQUE INDEX saa_once ON "staff_alert_ack"("tenantId", "branchId", "alertKey", "forDate");

-- 7) Eksik personel bildirimi (şube → merkez). Kayıt; finans/stok etkisi yok.
CREATE TABLE "staffing_report" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "forDate" DATE NOT NULL,
  "departmentId" UUID,
  "jobRoleId" UUID,
  "count" INTEGER NOT NULL,
  "startTime" TEXT,
  "endTime" TEXT,
  "note" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedById" UUID,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "staffing_report_pkey" PRIMARY KEY ("id"),
  CONSTRAINT srp_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT srp_count CHECK ("count" BETWEEN 1 AND 20),
  CONSTRAINT srp_status CHECK ("status" IN ('OPEN', 'RESOLVED')),
  CONSTRAINT srp_note CHECK ("note" IS NULL OR length("note") <= 300),
  CONSTRAINT srp_time CHECK (("startTime" IS NULL OR "startTime" ~ '^[0-2][0-9]:[0-5][0-9]$') AND ("endTime" IS NULL OR "endTime" ~ '^[0-2][0-9]:[0-5][0-9]$'))
);
ALTER TABLE "staffing_report" ADD CONSTRAINT srp_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "staffing_report" ADD CONSTRAINT srp_department_fk FOREIGN KEY ("tenantId", "departmentId") REFERENCES "department"("tenantId", "id");
ALTER TABLE "staffing_report" ADD CONSTRAINT srp_role_fk FOREIGN KEY ("tenantId", "jobRoleId") REFERENCES "job_role"("tenantId", "id");
CREATE INDEX srp_branch_idx ON "staffing_report"("tenantId", "branchId", "status");

ALTER TABLE "department" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_request" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "staff_alert_ack" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "staffing_report" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "department" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "leave_request" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "staff_alert_ack" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "staffing_report" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "department", "leave_request", "staffing_report" TO finans_app;
    GRANT SELECT, INSERT ON "staff_alert_ack" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "department", "leave_request", "staff_alert_ack", "staffing_report" TO finans_backup;
  END IF;
END $$;
