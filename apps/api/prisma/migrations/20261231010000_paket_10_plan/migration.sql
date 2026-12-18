-- Paket 10: müşteri lisansı ve kotaları. Ekleyici. Satır yoksa veya sınır boşsa sınırsız (mevcut davranış değişmez).
-- Uygulama rolü yalnız okur; sınırları yalnız sahip rolüyle çalışan sunucu komutu (plan-cli) yazar.
CREATE TABLE "tenant_plan" (
  "tenantId" UUID NOT NULL,
  "planName" TEXT,
  "maxBusinesses" INTEGER,
  "maxBranches" INTEGER,
  "maxActiveUsers" INTEGER,
  "maxActiveEmployees" INTEGER,
  "maxDocumentMb" INTEGER,
  "validUntil" DATE,
  "note" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tenant_plan_pkey" PRIMARY KEY ("tenantId"),
  CONSTRAINT "tenant_plan_tenant_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT tp_limits CHECK (
    ("maxBusinesses" IS NULL OR "maxBusinesses" >= 1) AND ("maxBranches" IS NULL OR "maxBranches" >= 0) AND
    ("maxActiveUsers" IS NULL OR "maxActiveUsers" >= 1) AND ("maxActiveEmployees" IS NULL OR "maxActiveEmployees" >= 0) AND
    ("maxDocumentMb" IS NULL OR "maxDocumentMb" >= 0))
);

ALTER TABLE "tenant_plan" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenant_plan" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT ON "tenant_plan" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "tenant_plan" TO finans_backup;
  END IF;
END $$;
