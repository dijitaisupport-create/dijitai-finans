-- Kira takibi: sözleşmenin kiracı carisi, kira tahakkukunun dönemi ve dönem tekilliği. Elle yazıldı.
ALTER TABLE "lease_contract" ADD COLUMN "counterpartyId" UUID;
ALTER TABLE "lease_contract" ADD COLUMN "note" TEXT;
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_counterparty_fk FOREIGN KEY ("tenantId","counterpartyId") REFERENCES "counterparty"("tenantId","id");
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_due_day CHECK ("dueDay" BETWEEN 1 AND 28);
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_dates CHECK ("endDate" IS NULL OR "endDate" >= "startDate");

-- Mevcut sözleşmeler: kiracı adıyla birebir aynı (normalleştirilmiş) cari varsa bağlanır
UPDATE "lease_contract" l SET "counterpartyId" = c.id
  FROM "counterparty" c
  WHERE c."tenantId" = l."tenantId" AND lower(btrim(c.name)) = lower(btrim(l."lesseeName")) AND l."counterpartyId" IS NULL;

ALTER TABLE "journal" ADD COLUMN "rentPeriod" TEXT;
ALTER TABLE "journal" ADD CONSTRAINT j_rent_period CHECK ("rentPeriod" IS NULL OR ("leaseId" IS NOT NULL AND "type" = 'RENT_ACCRUAL' AND "rentPeriod" ~ '^\d{4}-(0[1-9]|1[0-2])$'));

-- Mevcut kira tahakkukları: sözleşme + ay için tek geçerli kayıt varsa dönemi yazılır (birden çoksa elle incelenir)
WITH c AS (
  SELECT j.id, to_char(j.date, 'YYYY-MM') AS p,
         count(*) OVER (PARTITION BY j."tenantId", j."leaseId", to_char(j.date, 'YYYY-MM')) AS n
  FROM "journal" j
  WHERE j.type = 'RENT_ACCRUAL' AND j."leaseId" IS NOT NULL AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
)
UPDATE "journal" j SET "rentPeriod" = c.p FROM c WHERE c.id = j.id AND c.n = 1;

CREATE UNIQUE INDEX "journal_rent_period_uq" ON "journal"("tenantId", "leaseId", "rentPeriod")
  WHERE "rentPeriod" IS NOT NULL AND "reversedById" IS NULL AND "reversalOfId" IS NULL;

ALTER TABLE "journal" ADD COLUMN "salaryPeriod" TEXT;
ALTER TABLE "journal" ADD CONSTRAINT j_salary_period CHECK ("salaryPeriod" IS NULL OR ("employeeId" IS NOT NULL AND "salaryPeriod" ~ '^\d{4}-(0[1-9]|1[0-2])$'));
CREATE UNIQUE INDEX "journal_salary_period_uq" ON "journal"("tenantId", "employeeId", "salaryPeriod")
  WHERE "salaryPeriod" IS NOT NULL AND "reversedById" IS NULL AND "reversalOfId" IS NULL;

-- Değişmezlik: dönem bağları da kayıttan sonra değiştirilemez
CREATE OR REPLACE FUNCTION finans_immutable_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt silinemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  IF (NEW."tenantId", NEW."businessId", NEW."type", NEW."date", NEW."idempotencyKey", NEW."reversalOfId", NEW."transferId", NEW."importRowId", NEW."leaseId", NEW."employeeId", NEW."recurringExpenseId", NEW."recurringPeriod", NEW."rentPeriod", NEW."salaryPeriod")
     IS DISTINCT FROM (OLD."tenantId", OLD."businessId", OLD."type", OLD."date", OLD."idempotencyKey", OLD."reversalOfId", OLD."transferId", OLD."importRowId", OLD."leaseId", OLD."employeeId", OLD."recurringExpenseId", OLD."recurringPeriod", OLD."rentPeriod", OLD."salaryPeriod")
     OR (OLD."reversedById" IS NOT NULL AND NEW."reversedById" IS DISTINCT FROM OLD."reversedById") THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- Personel kartı: işe giriş/çıkış ve not. Personel kaydı silinmez (geçmiş maaş kayıtları bağlıdır).
ALTER TABLE "employee" ADD COLUMN "startDate" DATE;
ALTER TABLE "employee" ADD COLUMN "endDate" DATE;
ALTER TABLE "employee" ADD COLUMN "note" TEXT;
ALTER TABLE "employee" ADD CONSTRAINT employee_dates CHECK ("endDate" IS NULL OR "startDate" IS NULL OR "endDate" >= "startDate");
ALTER TABLE "employee" ADD CONSTRAINT employee_salary CHECK ("monthlySalary" >= 0);

-- Sözleşme ve personel silinmez; bitiş tarihi veya pasif ile kapanır
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    REVOKE DELETE ON "lease_contract", "employee" FROM finans_app;
  END IF;
END $$;
