-- Kasa defteri ve belgesiz (faturasız) nakit kasaları. Elle yazıldı.
-- 1) Ortak/patron cari hesabı: patrona teslim edilen ve patrondan gelen para (gelir/gider değildir)
ALTER TYPE "LedgerKind" ADD VALUE IF NOT EXISTS 'OWNER';

-- 2) Belgesiz kasa işareti: bu kasanın hareketleri varsayılan olarak faturasız girilir; defteri ayrı izin ister
ALTER TABLE "money_account" ADD COLUMN "informal" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "money_account" ADD CONSTRAINT ma_informal_cash CHECK (NOT "informal" OR "kind" = 'CASH');

-- 3) Faturasız/belgesiz hareket: eksik belge listesine düşmez. Kayıtla birlikte yazılır, sonradan değiştirilmez.
ALTER TABLE "journal" ADD COLUMN "invoiceless" BOOLEAN NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION finans_immutable_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt silinemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  IF (NEW."tenantId", NEW."businessId", NEW."type", NEW."date", NEW."idempotencyKey", NEW."reversalOfId", NEW."transferId", NEW."importRowId", NEW."leaseId", NEW."employeeId", NEW."recurringExpenseId", NEW."recurringPeriod", NEW."rentPeriod", NEW."salaryPeriod", NEW."loanInstallmentId", NEW."invoiceless")
     IS DISTINCT FROM (OLD."tenantId", OLD."businessId", OLD."type", OLD."date", OLD."idempotencyKey", OLD."reversalOfId", OLD."transferId", OLD."importRowId", OLD."leaseId", OLD."employeeId", OLD."recurringExpenseId", OLD."recurringPeriod", OLD."rentPeriod", OLD."salaryPeriod", OLD."loanInstallmentId", OLD."invoiceless")
     OR (OLD."reversedById" IS NOT NULL AND NEW."reversedById" IS DISTINCT FROM OLD."reversedById") THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- 4) Gider kaleminin kasa defterindeki grubu: fatura, kira, maaş, malzeme, diğer
ALTER TABLE "expense_category" ADD COLUMN "cashGroup" TEXT NOT NULL DEFAULT 'OTHER';
ALTER TABLE "expense_category" ADD CONSTRAINT ec_cash_group CHECK ("cashGroup" IN ('BILL', 'RENT', 'PAYROLL', 'SUPPLY', 'OTHER'));
UPDATE "expense_category" SET "cashGroup" = CASE
  WHEN "kind" = 'COGS' THEN 'SUPPLY'
  WHEN lower("name") ~ '(maaş|bordro|sgk|ücret)' THEN 'PAYROLL'
  WHEN lower("name") ~ 'kira' THEN 'RENT'
  WHEN lower("name") ~ '(elektrik|doğalgaz|dogalgaz|internet|telefon|iletişim|fatura)' OR lower(btrim("name")) = 'su' THEN 'BILL'
  ELSE 'OTHER' END;

-- 5) Gelir kaynakları: gelen paranın nereden geldiği yönetilen listeden seçilir (gelir satırının kalemi olur)
CREATE TABLE "income_source" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "income_source_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "income_source_tenantId_id_key" ON "income_source"("tenantId", "id");
CREATE UNIQUE INDEX "income_source_name_key" ON "income_source"("tenantId", lower(btrim("name")));
ALTER TABLE "income_source" ADD CONSTRAINT is_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");
ALTER TABLE "income_source" ADD CONSTRAINT is_name_len CHECK (length(btrim("name")) BETWEEN 2 AND 60);
ALTER TABLE "income_source" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "income_source" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "income_source" TO finans_app;
    REVOKE DELETE ON "income_source" FROM finans_app; -- silinmez, pasife alınır
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "income_source" TO finans_backup;
  END IF;
END $$;

INSERT INTO "income_source" ("id", "tenantId", "name")
SELECT gen_random_uuid(), t.id, v.name
FROM "tenant" t CROSS JOIN (VALUES ('Otopark günlük hasılat'), ('Otopark abonelik'), ('Kafe satışı'), ('Kira geliri'), ('Diğer gelir')) AS v(name)
ON CONFLICT DO NOTHING;
