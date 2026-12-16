-- Paket 06/A: sistem uyarısı bildirim türü ve gerçek kullanıcı kabul testi kayıtları (ekleyici).
ALTER TABLE "notification" DROP CONSTRAINT notification_kind;
ALTER TABLE "notification" ADD CONSTRAINT notification_kind CHECK ("kind" IN ('DUE_REMINDER','OVERDUE','ESCALATION','EXPECTED_INVOICE','DIGEST','TEST','SYSTEM'));

-- Kabul testi oturumu: bir kişi bir senaryoyu gerçek ekranda uygular; gözlemci adım sonuçlarını kaydeder.
CREATE TABLE "uat_run" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "scenarioKey" TEXT NOT NULL,
  "testerLabel" TEXT NOT NULL,
  "testerRole" TEXT NOT NULL,
  "environment" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
  "note" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "createdById" UUID NOT NULL,
  CONSTRAINT "uat_run_pkey" PRIMARY KEY ("id"),
  CONSTRAINT uat_run_status CHECK ("status" IN ('IN_PROGRESS','PASSED','FAILED','BLOCKED','CANCELLED')),
  CONSTRAINT uat_run_env CHECK ("environment" IN ('PILOT','TEST','DEMO'))
);
CREATE UNIQUE INDEX "uat_run_tenantId_id_key" ON "uat_run"("tenantId", "id");
CREATE INDEX "uat_run_tenant_started_idx" ON "uat_run"("tenantId", "startedAt");
ALTER TABLE "uat_run" ADD CONSTRAINT uat_run_user_fk FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id");

CREATE TABLE "uat_step_result" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "runId" UUID NOT NULL,
  "stepKey" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "durationSec" INTEGER,
  "helpNeeded" BOOLEAN NOT NULL DEFAULT false,
  "errorCount" INTEGER NOT NULL DEFAULT 0,
  "clicks" INTEGER,
  "note" TEXT,
  "recordedById" UUID NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "uat_step_result_pkey" PRIMARY KEY ("id"),
  CONSTRAINT uat_step_result CHECK ("result" IN ('PASS','FAIL','BLOCKED','SKIPPED')),
  CONSTRAINT uat_step_nums CHECK (("durationSec" IS NULL OR "durationSec" BETWEEN 0 AND 86400) AND "errorCount" BETWEEN 0 AND 1000 AND ("clicks" IS NULL OR "clicks" BETWEEN 0 AND 10000))
);
CREATE UNIQUE INDEX "uat_step_result_run_step_key" ON "uat_step_result"("tenantId", "runId", "stepKey");
ALTER TABLE "uat_step_result" ADD CONSTRAINT uat_step_run_fk FOREIGN KEY ("tenantId", "runId") REFERENCES "uat_run"("tenantId", "id");
ALTER TABLE "uat_step_result" ADD CONSTRAINT uat_step_user_fk FOREIGN KEY ("tenantId", "recordedById") REFERENCES "app_user"("tenantId", "id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['uat_run', 'uat_step_result'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO finans_app', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN EXECUTE format('GRANT SELECT ON %I TO finans_backup', t); END IF;
  END LOOP;
END $$;
