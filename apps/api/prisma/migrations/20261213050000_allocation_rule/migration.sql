-- Ortak gider dağıtım kuralı (yönetimsel görünüm). Defter kaydı üretmez; şube kârlılığı raporunda kullanılır. Elle yazıldı.
CREATE TABLE "allocation_rule" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "validFromMonth" TEXT NOT NULL,
  "basis" TEXT NOT NULL,
  "weights" JSONB,
  "note" TEXT,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "allocation_rule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "allocation_rule_key" ON "allocation_rule"("tenantId", "businessId", "validFromMonth");
ALTER TABLE "allocation_rule" ADD CONSTRAINT alloc_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "allocation_rule" ADD CONSTRAINT alloc_month CHECK ("validFromMonth" ~ '^\d{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "allocation_rule" ADD CONSTRAINT alloc_basis CHECK ("basis" IN ('REVENUE', 'HEADCOUNT', 'EQUAL', 'FIXED'));
ALTER TABLE "allocation_rule" ADD CONSTRAINT alloc_weights CHECK (("basis" = 'FIXED') = ("weights" IS NOT NULL));

ALTER TABLE "allocation_rule" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "allocation_rule" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "allocation_rule" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "allocation_rule" TO finans_backup;
  END IF;
END $$;
