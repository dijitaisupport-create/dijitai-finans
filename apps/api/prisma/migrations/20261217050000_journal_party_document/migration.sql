-- Belgenin karşı tarafı (cari) kayıt düzeyinde; peşin ödenen alışlar da cariye bağlanabilir.
-- Aynı işletmede aynı carinin aynı fatura numarası ikinci kez gider/maliyet oluşturamaz (ters çevrilmiş kayıt hariç).
ALTER TABLE "journal" ADD COLUMN "counterpartyId" UUID;
ALTER TABLE "journal" ADD CONSTRAINT journal_counterparty_fk FOREIGN KEY ("tenantId","counterpartyId") REFERENCES "counterparty"("tenantId","id");
CREATE INDEX "journal_counterparty_idx" ON "journal"("tenantId", "counterpartyId") WHERE "counterpartyId" IS NOT NULL;
CREATE UNIQUE INDEX "journal_document_uq" ON "journal"("tenantId", "businessId", COALESCE("counterpartyId", '00000000-0000-0000-0000-000000000000'::uuid), upper(btrim("documentNo")))
  WHERE "documentNo" IS NOT NULL AND "reversalOfId" IS NULL AND "reversedById" IS NULL;
CREATE OR REPLACE FUNCTION finans_immutable_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt silinemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  IF (NEW."tenantId", NEW."businessId", NEW."type", NEW."date", NEW."idempotencyKey", NEW."reversalOfId", NEW."transferId", NEW."importRowId", NEW."leaseId", NEW."employeeId", NEW."recurringExpenseId", NEW."recurringPeriod", NEW."rentPeriod", NEW."salaryPeriod", NEW."loanInstallmentId", NEW."invoiceless", NEW."documentNo", NEW."waybillNo", NEW."counterpartyId")
     IS DISTINCT FROM (OLD."tenantId", OLD."businessId", OLD."type", OLD."date", OLD."idempotencyKey", OLD."reversalOfId", OLD."transferId", OLD."importRowId", OLD."leaseId", OLD."employeeId", OLD."recurringExpenseId", OLD."recurringPeriod", OLD."rentPeriod", OLD."salaryPeriod", OLD."loanInstallmentId", OLD."invoiceless", OLD."documentNo", OLD."waybillNo", OLD."counterpartyId")
     OR (OLD."reversedById" IS NOT NULL AND NEW."reversedById" IS DISTINCT FROM OLD."reversedById") THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
