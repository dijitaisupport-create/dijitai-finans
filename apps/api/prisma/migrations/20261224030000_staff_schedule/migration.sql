-- Paket 09.8–09.12: personel kartı genişletme, merkezden yönetilen görev tanımları, görev/şube tarihçesi, şube vardiya
-- şablonları, haftalık program (taslak/yayımlanmış), vardiya satırları ve gerçekleşen çalışma (puantaj). Ekleyici; mevcut
-- personel kayıtları değişmez. Kasa vardiyası (shift) ile personel çalışma vardiyası (work_shift) AYRI kavramlardır.
-- Bordro hareketi, maaş kesintisi veya yasal fazla mesai hesabı üretilmez.

-- Görev tanımları (merkezden; şube müdürü, barista, kasiyer…). Varsayılan liste uygulama tarafından ilk kullanımda eklenir.
CREATE TABLE "job_role" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 100,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "job_role_pkey" PRIMARY KEY ("id"),
  CONSTRAINT job_role_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT job_role_name CHECK (length(btrim("name")) BETWEEN 2 AND 60)
);
CREATE UNIQUE INDEX job_role_name_uq ON "job_role"("tenantId", lower(btrim("name")));

-- Personel kartı: görev, ek görevler, departman, bağlı yönetici, hedef saat, varsayılan vardiya, izin günü tercihi,
-- sistem erişimi (kullanıcı hesabı bağlantısı; kart hesap AÇMAZ)
ALTER TABLE "employee" ADD COLUMN "jobRoleId" UUID;
ALTER TABLE "employee" ADD COLUMN "extraRoleIds" UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE "employee" ADD COLUMN "department" TEXT;
ALTER TABLE "employee" ADD COLUMN "managerId" UUID;
ALTER TABLE "employee" ADD COLUMN "weeklyTargetMinutes" INTEGER;
ALTER TABLE "employee" ADD COLUMN "defaultTemplateId" UUID;
ALTER TABLE "employee" ADD COLUMN "offDayPrefs" INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE "employee" ADD COLUMN "userId" UUID;
ALTER TABLE "employee" ADD CONSTRAINT emp_job_role_fk FOREIGN KEY ("tenantId", "jobRoleId") REFERENCES "job_role"("tenantId", "id");
ALTER TABLE "employee" ADD CONSTRAINT emp_manager_fk FOREIGN KEY ("tenantId", "managerId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "employee" ADD CONSTRAINT emp_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "employee" ADD CONSTRAINT emp_target CHECK ("weeklyTargetMinutes" IS NULL OR "weeklyTargetMinutes" BETWEEN 0 AND 4200);
ALTER TABLE "employee" ADD CONSTRAINT emp_offdays CHECK ("offDayPrefs" <@ ARRAY[1,2,3,4,5,6,7]);
ALTER TABLE "employee" ADD CONSTRAINT emp_not_own_manager CHECK ("managerId" IS NULL OR "managerId" <> "id");
CREATE UNIQUE INDEX emp_user_uq ON "employee"("tenantId", "userId") WHERE "userId" IS NOT NULL;

-- Şube / görev / departman tarihçesi (maaş tarihçesi employee_pay_history'de kalır)
CREATE TABLE "employee_assignment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID,
  "jobRoleId" UUID,
  "department" TEXT,
  "reason" TEXT,
  "changedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_assignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ea_tenant_id UNIQUE ("tenantId", "id")
);
ALTER TABLE "employee_assignment" ADD CONSTRAINT ea_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
CREATE INDEX ea_employee_idx ON "employee_assignment"("tenantId", "employeeId", "effectiveFrom");

-- Vardiya şablonları (şube bazında; branchId boşsa müşterinin varsayılanı)
CREATE TABLE "shift_template" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "startTime" TEXT,
  "endTime" TEXT,
  "breakMinutes" INTEGER NOT NULL DEFAULT 0,
  "sortOrder" INTEGER NOT NULL DEFAULT 100,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shift_template_pkey" PRIMARY KEY ("id"),
  CONSTRAINT st_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT st_kind CHECK ("kind" IN ('WORK','WEEKLY_OFF','ANNUAL_LEAVE','OTHER_LEAVE')),
  CONSTRAINT st_times CHECK (
    ("startTime" IS NULL OR "startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') AND ("endTime" IS NULL OR "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    AND ("kind" = 'WORK' OR ("startTime" IS NULL AND "endTime" IS NULL AND "breakMinutes" = 0))
    AND (("startTime" IS NULL) = ("endTime" IS NULL))),
  CONSTRAINT st_break CHECK ("breakMinutes" BETWEEN 0 AND 240),
  CONSTRAINT st_name CHECK (length(btrim("name")) BETWEEN 1 AND 40)
);
ALTER TABLE "shift_template" ADD CONSTRAINT st_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE UNIQUE INDEX st_name_uq ON "shift_template"("tenantId", COALESCE("branchId", '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim("name"))) WHERE "active";
ALTER TABLE "employee" ADD CONSTRAINT emp_template_fk FOREIGN KEY ("tenantId", "defaultTemplateId") REFERENCES "shift_template"("tenantId", "id");

-- Haftalık program: şube + hafta (pazartesi) başına tek. DRAFT (taslak) veya PUBLISHED (yayımlandı; personel görür)
CREATE TABLE "schedule_week" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "weekStart" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 0,
  "publishedAt" TIMESTAMP(3),
  "publishedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "schedule_week_pkey" PRIMARY KEY ("id"),
  CONSTRAINT sw_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT sw_once UNIQUE ("tenantId", "branchId", "weekStart"),
  CONSTRAINT sw_monday CHECK (EXTRACT(ISODOW FROM "weekStart") = 1),
  CONSTRAINT sw_status CHECK ("status" IN ('DRAFT','PUBLISHED'))
);
ALTER TABLE "schedule_week" ADD CONSTRAINT sw_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");

-- Vardiya satırı. Saatler İstanbul yerel saatidir (gece yarısını geçen vardiyada bitiş ertesi gün). Bölünmüş vardiya aynı
-- güne iki satırdır. Aynı kişinin çalışma saatleri hiçbir şubede çakışamaz (veritabanı kısıtı); izin günü tek satırdır.
CREATE TABLE "work_shift" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "weekId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "workDate" DATE NOT NULL,
  "kind" TEXT NOT NULL,
  "startsAt" TIMESTAMP(0),
  "endsAt" TIMESTAMP(0),
  "breakMinutes" INTEGER NOT NULL DEFAULT 0,
  "jobRoleId" UUID,
  "templateId" UUID,
  "note" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "work_shift_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ws_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT ws_kind CHECK ("kind" IN ('WORK','WEEKLY_OFF','ANNUAL_LEAVE','OTHER_LEAVE')),
  CONSTRAINT ws_times CHECK (
    ("kind" = 'WORK' AND "startsAt" IS NOT NULL AND "endsAt" IS NOT NULL AND "endsAt" > "startsAt" AND "endsAt" - "startsAt" <= interval '16 hours'
      AND "startsAt"::date = "workDate" AND "breakMinutes" * interval '1 minute' < "endsAt" - "startsAt")
    OR ("kind" <> 'WORK' AND "startsAt" IS NULL AND "endsAt" IS NULL AND "breakMinutes" = 0)),
  CONSTRAINT ws_break CHECK ("breakMinutes" BETWEEN 0 AND 240),
  CONSTRAINT ws_no_overlap EXCLUDE USING gist ("tenantId" WITH =, "employeeId" WITH =, tsrange("startsAt", "endsAt") WITH &&) WHERE ("kind" = 'WORK')
);
ALTER TABLE "work_shift" ADD CONSTRAINT ws_week_fk FOREIGN KEY ("tenantId", "weekId") REFERENCES "schedule_week"("tenantId", "id") ON DELETE CASCADE;
ALTER TABLE "work_shift" ADD CONSTRAINT ws_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "work_shift" ADD CONSTRAINT ws_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "work_shift" ADD CONSTRAINT ws_role_fk FOREIGN KEY ("tenantId", "jobRoleId") REFERENCES "job_role"("tenantId", "id");
CREATE UNIQUE INDEX ws_leave_once ON "work_shift"("tenantId", "employeeId", "workDate") WHERE "kind" <> 'WORK';
CREATE INDEX ws_week_idx ON "work_shift"("tenantId", "weekId");
CREATE INDEX ws_date_idx ON "work_shift"("tenantId", "workDate");

-- Gerçekleşen çalışma (puantaj). Planlanan vardiyadan AYRI; vardiya saatinin başlaması çalışıldığı anlamına gelmez.
-- Kasa vardiyası çalışma kaydı sayılmaz. Bordro hareketi üretmez.
CREATE TABLE "work_record" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "workDate" DATE NOT NULL,
  "shiftId" UUID,
  "status" TEXT NOT NULL,
  "actualStart" TIMESTAMP(0),
  "actualEnd" TIMESTAMP(0),
  "breakMinutes" INTEGER NOT NULL DEFAULT 0,
  "note" TEXT,
  "managerConfirmedById" UUID,
  "managerConfirmedAt" TIMESTAMP(3),
  "centerCheckedById" UUID,
  "centerCheckedAt" TIMESTAMP(3),
  "createdById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "work_record_pkey" PRIMARY KEY ("id"),
  CONSTRAINT wr_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT wr_status CHECK ("status" IN ('STARTED','WORKED','ABSENT','LEAVE')),
  CONSTRAINT wr_times CHECK (
    ("status" IN ('ABSENT','LEAVE') AND "actualStart" IS NULL AND "actualEnd" IS NULL)
    OR ("status" = 'STARTED' AND "actualStart" IS NOT NULL AND "actualEnd" IS NULL)
    OR ("status" = 'WORKED' AND "actualStart" IS NOT NULL AND "actualEnd" IS NOT NULL AND "actualEnd" > "actualStart" AND "actualEnd" - "actualStart" <= interval '20 hours')),
  CONSTRAINT wr_break CHECK ("breakMinutes" BETWEEN 0 AND 600)
);
ALTER TABLE "work_record" ADD CONSTRAINT wr_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "work_record" ADD CONSTRAINT wr_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "work_record" ADD CONSTRAINT wr_shift_fk FOREIGN KEY ("tenantId", "shiftId") REFERENCES "work_shift"("tenantId", "id") ON DELETE SET NULL ("shiftId");
CREATE UNIQUE INDEX wr_shift_once ON "work_record"("tenantId", "shiftId") WHERE "shiftId" IS NOT NULL;
CREATE INDEX wr_date_idx ON "work_record"("tenantId", "workDate");
ALTER TABLE "work_record" ADD CONSTRAINT wr_no_overlap EXCLUDE USING gist ("tenantId" WITH =, "employeeId" WITH =, tsrange("actualStart", COALESCE("actualEnd", "actualStart" + interval '1 minute')) WITH &&) WHERE ("actualStart" IS NOT NULL);

-- Vardiya programı bildirimi (uygulama içi)
ALTER TABLE "notification" DROP CONSTRAINT notification_kind;
ALTER TABLE "notification" ADD CONSTRAINT notification_kind CHECK ("kind" IN ('DUE_REMINDER','OVERDUE','ESCALATION','EXPECTED_INVOICE','DIGEST','TEST','SYSTEM','SCHEDULE'));

ALTER TABLE "job_role" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "employee_assignment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shift_template" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "schedule_week" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_shift" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_record" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "job_role" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "employee_assignment" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "shift_template" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "schedule_week" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "work_shift" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "work_record" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "job_role", "employee_assignment", "shift_template", "schedule_week", "work_record" TO finans_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "work_shift" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "job_role", "employee_assignment", "shift_template", "schedule_week", "work_shift", "work_record" TO finans_backup;
  END IF;
END $$;
