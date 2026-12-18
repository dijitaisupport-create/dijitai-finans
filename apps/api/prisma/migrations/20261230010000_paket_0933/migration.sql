-- Paket 09.33: personel operasyonları (yalnız ekleme; mevcut veri ve eski kod korunur)

-- 1) Gerçek mola kaydı. Mesai kaydına (work_record) bağlıdır; planlanan mola (work_shift.breakMinutes/breakStart) ayrı
-- kalır ve otomatik gerçekleşmiş sayılmaz. Kişide aynı anda tek açık mola; molalar birbiriyle çakışamaz.
CREATE TABLE "work_break" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "workRecordId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "startedAt" TIMESTAMP(0) NOT NULL,
  "endedAt" TIMESTAMP(0),
  "source" TEXT NOT NULL DEFAULT 'MOBILE',
  "startKey" TEXT,
  "endKey" TEXT,
  "createdById" UUID,
  "endedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "work_break_pkey" PRIMARY KEY ("id"),
  CONSTRAINT wb_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT wb_source CHECK ("source" IN ('MOBILE', 'CORRECTION', 'MANAGER', 'SHIFT_END')),
  CONSTRAINT wb_order CHECK ("endedAt" IS NULL OR "endedAt" > "startedAt"),
  CONSTRAINT wb_length CHECK ("endedAt" IS NULL OR "endedAt" - "startedAt" <= interval '12 hours'),
  CONSTRAINT wb_no_overlap EXCLUDE USING gist ("tenantId" WITH =, "employeeId" WITH =, tsrange("startedAt", COALESCE("endedAt", 'infinity'::timestamp)) WITH &&)
);
ALTER TABLE "work_break" ADD CONSTRAINT wb_record_fk FOREIGN KEY ("tenantId", "workRecordId") REFERENCES "work_record"("tenantId", "id");
ALTER TABLE "work_break" ADD CONSTRAINT wb_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "work_break" ADD CONSTRAINT wb_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE UNIQUE INDEX wb_one_open ON "work_break"("tenantId", "employeeId") WHERE "endedAt" IS NULL;
CREATE UNIQUE INDEX wb_start_key ON "work_break"("tenantId", "startKey") WHERE "startKey" IS NOT NULL;
CREATE UNIQUE INDEX wb_end_key ON "work_break"("tenantId", "endKey") WHERE "endKey" IS NOT NULL;
CREATE INDEX wb_record_idx ON "work_break"("tenantId", "workRecordId");
CREATE INDEX wb_branch_open_idx ON "work_break"("tenantId", "branchId", "startedAt");

-- 2) Mola düzeltme talebi mevcut düzeltme akışında (karar başka yetkilide, önceki/sonraki değer saklı)
ALTER TABLE "work_correction" ADD COLUMN "breakId" UUID;
ALTER TABLE "work_correction" DROP CONSTRAINT wc_kind;
ALTER TABLE "work_correction" ADD CONSTRAINT wc_kind CHECK ("kind" IN ('START', 'END', 'BOTH', 'BREAK'));
ALTER TABLE "work_correction" DROP CONSTRAINT wc_times;
ALTER TABLE "work_correction" ADD CONSTRAINT wc_times CHECK (("kind" <> 'START' OR "claimedStart" IS NOT NULL) AND ("kind" <> 'END' OR "claimedEnd" IS NOT NULL) AND ("kind" NOT IN ('BOTH', 'BREAK') OR ("claimedStart" IS NOT NULL AND "claimedEnd" IS NOT NULL)));
ALTER TABLE "work_correction" ADD CONSTRAINT wc_break_record CHECK ("kind" <> 'BREAK' OR "workRecordId" IS NOT NULL);

-- 3) İzin talebi: tür kataloğu genişler, saatlik izin, inceleme ve geri çekme. Vardiya türleri DEĞİŞMEZ (geri dönüş
-- uyumu): mazeret/ücretsiz/diğer vardiyada "Diğer izin" olarak, ayrıntı talepte tutulur.
ALTER TABLE "leave_request" DROP CONSTRAINT lr_kind;
ALTER TABLE "leave_request" ADD CONSTRAINT lr_kind CHECK ("kind" IN ('ANNUAL_LEAVE', 'WEEKLY_OFF', 'EXCUSE_LEAVE', 'UNPAID_LEAVE', 'SICK_LEAVE', 'OTHER_LEAVE'));
ALTER TABLE "leave_request" DROP CONSTRAINT lr_status;
ALTER TABLE "leave_request" ADD CONSTRAINT lr_status CHECK ("status" IN ('PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'));
ALTER TABLE "leave_request" ADD COLUMN "startTime" TEXT;
ALTER TABLE "leave_request" ADD COLUMN "endTime" TEXT;
ALTER TABLE "leave_request" ADD COLUMN "reviewedById" UUID;
ALTER TABLE "leave_request" ADD COLUMN "reviewedAt" TIMESTAMP(3);
ALTER TABLE "leave_request" ADD COLUMN "withdrawnAt" TIMESTAMP(3);
ALTER TABLE "leave_request" ADD COLUMN "resolution" TEXT;
ALTER TABLE "leave_request" ADD CONSTRAINT lr_hours CHECK (
  ("startTime" IS NULL AND "endTime" IS NULL)
  OR ("startTime" ~ '^[0-2][0-9]:[0-5][0-9]$' AND "endTime" ~ '^[0-2][0-9]:[0-5][0-9]$' AND "startTime" < "endTime" AND "dateFrom" = "dateTo" AND "kind" IN ('EXCUSE_LEAVE', 'UNPAID_LEAVE', 'OTHER_LEAVE'))
);
ALTER TABLE "leave_request" ADD CONSTRAINT lr_resolution CHECK ("resolution" IS NULL OR "resolution" IN ('REPLACED_SHIFTS', 'NO_CONFLICT', 'HOURLY'));
CREATE INDEX lr_employee_idx ON "leave_request"("tenantId", "employeeId", "dateFrom");

-- 4) İzin belgesi (sağlık raporu vb.). Finans belgelerinden AYRI tutulur; yalnız talep sahibi, merkez yöneticisi ve
-- bordro izinli kullanıcı içeriği görür. En çok 2 MB; PDF, JPEG, PNG.
CREATE TABLE "leave_attachment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "leaveRequestId" UUID NOT NULL,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "content" BYTEA NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "leave_attachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT la_mime CHECK ("mimeType" IN ('application/pdf', 'image/jpeg', 'image/png')),
  CONSTRAINT la_size CHECK ("size" BETWEEN 1 AND 2097152 AND octet_length("content") = "size"),
  CONSTRAINT la_name CHECK (length("fileName") BETWEEN 1 AND 120)
);
ALTER TABLE "leave_attachment" ADD CONSTRAINT la_request_fk FOREIGN KEY ("tenantId", "leaveRequestId") REFERENCES "leave_request"("tenantId", "id");
CREATE UNIQUE INDEX la_one_per_request ON "leave_attachment"("tenantId", "leaveRequestId");

-- 5) Vardiya grubunu elle seçme (boşsa şablondan, o da yoksa başlangıç saatinden önerilir)
ALTER TABLE "work_shift" ADD COLUMN "groupKind" TEXT;
ALTER TABLE "work_shift" ADD CONSTRAINT ws_group_kind CHECK ("groupKind" IS NULL OR "groupKind" IN ('MORNING', 'MID', 'EVENING', 'NIGHT', 'CUSTOM'));

-- 6) Şube ayarı: aynı anda molada olabilecek kişi sayısı (uyarı eşiği; boşsa varsayılan hesap)
ALTER TABLE "branch_setting" ADD COLUMN "maxConcurrentBreaks" INTEGER;
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_max_breaks CHECK ("maxConcurrentBreaks" IS NULL OR "maxConcurrentBreaks" BETWEEN 1 AND 50);

ALTER TABLE "work_break" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_attachment" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "work_break" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "leave_attachment" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "work_break" TO finans_app;
    GRANT SELECT, INSERT ON "leave_attachment" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "work_break", "leave_attachment" TO finans_backup;
  END IF;
END $$;
