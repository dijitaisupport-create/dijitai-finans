-- Alış kayıtlarında fatura ve irsaliye numarası (cari ekstresinde ve fatura listesinde görünür; kayıtla yazılır, değiştirilmez)
ALTER TABLE "journal" ADD COLUMN "documentNo" TEXT;
ALTER TABLE "journal" ADD COLUMN "waybillNo" TEXT;
ALTER TABLE "journal" ADD CONSTRAINT journal_document_no_len CHECK (("documentNo" IS NULL OR char_length("documentNo") <= 40) AND ("waybillNo" IS NULL OR char_length("waybillNo") <= 40));
CREATE OR REPLACE FUNCTION finans_immutable_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt silinemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  IF (NEW."tenantId", NEW."businessId", NEW."type", NEW."date", NEW."idempotencyKey", NEW."reversalOfId", NEW."transferId", NEW."importRowId", NEW."leaseId", NEW."employeeId", NEW."recurringExpenseId", NEW."recurringPeriod", NEW."rentPeriod", NEW."salaryPeriod", NEW."loanInstallmentId", NEW."invoiceless", NEW."documentNo", NEW."waybillNo")
     IS DISTINCT FROM (OLD."tenantId", OLD."businessId", OLD."type", OLD."date", OLD."idempotencyKey", OLD."reversalOfId", OLD."transferId", OLD."importRowId", OLD."leaseId", OLD."employeeId", OLD."recurringExpenseId", OLD."recurringPeriod", OLD."rentPeriod", OLD."salaryPeriod", OLD."loanInstallmentId", OLD."invoiceless", OLD."documentNo", OLD."waybillNo")
     OR (OLD."reversedById" IS NOT NULL AND NEW."reversedById" IS DISTINCT FROM OLD."reversedById") THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
