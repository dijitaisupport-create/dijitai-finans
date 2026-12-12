-- Bütçe: işletme + ay + kalem bazında hedef. Finansal kayıt değildir; düzenlenebilir, değişiklik denetim kaydına yazılır. Elle yazıldı.
CREATE TABLE "budget_line" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "month" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT '',
  "amount" DECIMAL(18,2) NOT NULL,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "budget_line_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "budget_line_key" ON "budget_line"("tenantId", "businessId", "month", "kind", "category");
ALTER TABLE "budget_line" ADD CONSTRAINT budget_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "budget_line" ADD CONSTRAINT budget_month CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "budget_line" ADD CONSTRAINT budget_kind CHECK ("kind" IN ('REVENUE', 'OPEX', 'COGS'));
ALTER TABLE "budget_line" ADD CONSTRAINT budget_category CHECK (("kind" = 'REVENUE') = ("category" = ''));
ALTER TABLE "budget_line" ADD CONSTRAINT budget_amount CHECK ("amount" >= 0);

ALTER TABLE "budget_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "budget_line" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "budget_line" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "budget_line" TO finans_backup;
  END IF;
END $$;
