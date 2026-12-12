-- Kredi ve taksit planı. Anapara faaliyet sonucuna girmez; faiz gider olarak yazılır. Elle yazıldı.
CREATE TABLE "loan" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "lender" TEXT NOT NULL,
  "principal" DECIMAL(18,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'TRY',
  "startDate" DATE NOT NULL,
  "disbursementJournalId" UUID,
  "note" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "loan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "loan_tenantId_id_key" ON "loan"("tenantId", "id");
ALTER TABLE "loan" ADD CONSTRAINT loan_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "loan" ADD CONSTRAINT loan_disb_fk FOREIGN KEY ("tenantId","disbursementJournalId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "loan" ADD CONSTRAINT loan_principal CHECK ("principal" > 0);
ALTER TABLE "loan" ADD CONSTRAINT loan_currency CHECK ("currency" = 'TRY');

CREATE TABLE "loan_installment" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "loanId" UUID NOT NULL,
  "no" INTEGER NOT NULL,
  "dueDate" DATE NOT NULL,
  "principal" DECIMAL(18,2) NOT NULL,
  "interest" DECIMAL(18,2) NOT NULL,
  CONSTRAINT "loan_installment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "loan_installment_tenantId_id_key" ON "loan_installment"("tenantId", "id");
CREATE UNIQUE INDEX "loan_installment_no_key" ON "loan_installment"("tenantId", "loanId", "no");
ALTER TABLE "loan_installment" ADD CONSTRAINT loan_inst_loan_fk FOREIGN KEY ("tenantId","loanId") REFERENCES "loan"("tenantId","id");
ALTER TABLE "loan_installment" ADD CONSTRAINT loan_inst_amounts CHECK ("principal" >= 0 AND "interest" >= 0 AND "principal" + "interest" > 0 AND "no" > 0);

-- Taksit ödemesi kaydı taksite bağlanır; bir taksit için tek geçerli ödeme
ALTER TABLE "journal" ADD COLUMN "loanInstallmentId" UUID;
ALTER TABLE "journal" ADD CONSTRAINT j_loan_inst_fk FOREIGN KEY ("tenantId","loanInstallmentId") REFERENCES "loan_installment"("tenantId","id");
CREATE UNIQUE INDEX "journal_loan_installment_uq" ON "journal"("tenantId", "loanInstallmentId")
  WHERE "loanInstallmentId" IS NOT NULL AND "reversedById" IS NULL AND "reversalOfId" IS NULL;

CREATE OR REPLACE FUNCTION finans_immutable_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt silinemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  IF (NEW."tenantId", NEW."businessId", NEW."type", NEW."date", NEW."idempotencyKey", NEW."reversalOfId", NEW."transferId", NEW."importRowId", NEW."leaseId", NEW."employeeId", NEW."recurringExpenseId", NEW."recurringPeriod", NEW."rentPeriod", NEW."salaryPeriod", NEW."loanInstallmentId")
     IS DISTINCT FROM (OLD."tenantId", OLD."businessId", OLD."type", OLD."date", OLD."idempotencyKey", OLD."reversalOfId", OLD."transferId", OLD."importRowId", OLD."leaseId", OLD."employeeId", OLD."recurringExpenseId", OLD."recurringPeriod", OLD."rentPeriod", OLD."salaryPeriod", OLD."loanInstallmentId")
     OR (OLD."reversedById" IS NOT NULL AND NEW."reversedById" IS DISTINCT FROM OLD."reversedById") THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE "loan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "loan_installment" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "loan" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "loan_installment" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "loan" TO finans_app;
    GRANT SELECT, INSERT ON "loan_installment" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "loan", "loan_installment" TO finans_backup;
  END IF;
END $$;
