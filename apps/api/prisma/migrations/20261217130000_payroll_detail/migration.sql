-- Personel ve SGK ayrıntısı. Mevzuat oranı tutulmaz ve hesaplanmaz: tüm tutarlar bordrodan elle girilir. Elle yazıldı.
-- 1) Kartta brüt ücret, prim, yemek, yol, işçi SGK payı ve ödeme kanalı (net ücret = monthlySalary, işveren payı = sgkMonthly)
ALTER TABLE "employee" ADD COLUMN "grossSalary" DECIMAL(18,2);
ALTER TABLE "employee" ADD COLUMN "bonusMonthly" DECIMAL(18,2);
ALTER TABLE "employee" ADD COLUMN "mealAllowance" DECIMAL(18,2);
ALTER TABLE "employee" ADD COLUMN "transportAllowance" DECIMAL(18,2);
ALTER TABLE "employee" ADD COLUMN "sgkEmployee" DECIMAL(18,2);
ALTER TABLE "employee" ADD COLUMN "payChannel" TEXT;
ALTER TABLE "employee" ADD CONSTRAINT emp_pay_nonneg CHECK (
  ("grossSalary" IS NULL OR "grossSalary" >= 0) AND ("bonusMonthly" IS NULL OR "bonusMonthly" >= 0) AND
  ("mealAllowance" IS NULL OR "mealAllowance" >= 0) AND ("transportAllowance" IS NULL OR "transportAllowance" >= 0) AND
  ("sgkEmployee" IS NULL OR "sgkEmployee" >= 0));
ALTER TABLE "employee" ADD CONSTRAINT emp_pay_channel CHECK ("payChannel" IS NULL OR "payChannel" IN ('BANK','CASH','MIXED'));

-- 2) Maaş değişiklik geçmişi (yalnız bordro izniyle görünür; silinmez)
CREATE TABLE "employee_pay_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "monthlySalary" DECIMAL(18,2) NOT NULL,
  "officialSalary" DECIMAL(18,2),
  "grossSalary" DECIMAL(18,2),
  "bonusMonthly" DECIMAL(18,2),
  "mealAllowance" DECIMAL(18,2),
  "transportAllowance" DECIMAL(18,2),
  "sgkEmployee" DECIMAL(18,2),
  "sgkEmployer" DECIMAL(18,2),
  "payChannel" TEXT,
  "reason" TEXT,
  "changedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_pay_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX eph_emp_idx ON "employee_pay_history" ("tenantId", "employeeId", "effectiveFrom" DESC, "createdAt" DESC);
ALTER TABLE "employee_pay_history" ADD CONSTRAINT eph_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
-- Mevcut kartların bugünkü değerleri ilk kayıt olur
INSERT INTO "employee_pay_history" ("tenantId", "employeeId", "effectiveFrom", "monthlySalary", "officialSalary", "sgkEmployer", "reason", "createdAt")
SELECT e."tenantId", e.id, COALESCE(e."startDate", CURRENT_DATE), e."monthlySalary", e."officialSalary", e."sgkMonthly", 'İlk kayıt (mevcut kart)', CURRENT_TIMESTAMP FROM "employee" e;

-- 3) Elden maaş teslimi incelemesi: yetkili kişi belge ve tutarı kontrol edip onaylar veya düzeltme ister
CREATE TABLE "payroll_cash_review" (
  "journalId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "status" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "reviewedById" UUID NOT NULL,
  "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payroll_cash_review_pkey" PRIMARY KEY ("journalId"),
  CONSTRAINT pcr_status CHECK ("status" IN ('APPROVED','NEEDS_FIX')),
  CONSTRAINT pcr_note CHECK (length(btrim("note")) >= 3)
);
ALTER TABLE "payroll_cash_review" ADD CONSTRAINT pcr_journal_fk FOREIGN KEY ("tenantId", "journalId") REFERENCES "journal"("tenantId", "id");

-- 4) İşçi SGK payı gider kalemi (işveren payı kalemi zaten var)
INSERT INTO "expense_category" ("id", "tenantId", "name", "kind", "cashGroup")
SELECT gen_random_uuid(), t.id, 'SGK işçi payı', 'OPEX', 'SGK' FROM "tenant" t
WHERE NOT EXISTS (SELECT 1 FROM "expense_category" c WHERE c."tenantId" = t.id AND c.name = 'SGK işçi payı');

ALTER TABLE "employee_pay_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payroll_cash_review" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "employee_pay_history" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "payroll_cash_review" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT ON "employee_pay_history" TO finans_app;
    GRANT SELECT, INSERT, UPDATE ON "payroll_cash_review" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "employee_pay_history", "payroll_cash_review" TO finans_backup;
  END IF;
END $$;
