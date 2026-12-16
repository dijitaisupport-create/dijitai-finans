-- Paket 05/6: şube gün sonu satış bildirimi ve merkeze nakit teslimi (ekleyici; önceki sürüm bu kolon ve tabloları kullanmaz).

-- Gün sonu: personelin girdiği Z raporu ve kart toplamı merkez onayına kadar deftere yazılmaz.
-- Satış onaylanmadan kasa sayımı farkı hesaplanırsa satış tutarı sahte "sayım farkı" olur; bu yüzden sayım
-- (countPending) onaya kadar bekletilir ve satışlar yazıldıktan sonra kaydedilir.
ALTER TABLE "shift" ADD COLUMN "salesStatus" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "shift" ADD COLUMN "countPending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "shift" ADD COLUMN "salesDecidedById" UUID;
ALTER TABLE "shift" ADD COLUMN "salesDecidedAt" TIMESTAMP(3);
ALTER TABLE "shift" ADD COLUMN "salesNote" TEXT;
ALTER TABLE "shift" ADD CONSTRAINT shift_sales_status CHECK ("salesStatus" IN ('NONE', 'PENDING', 'POSTED', 'SKIPPED'));
ALTER TABLE "shift" ADD CONSTRAINT shift_sales_total CHECK ("salesStatus" <> 'PENDING' OR ("zReportTotal" IS NOT NULL AND COALESCE("cardTotal", 0) <= "zReportTotal"));
ALTER TABLE "shift" ADD CONSTRAINT shift_sales_decider_fk FOREIGN KEY ("tenantId", "salesDecidedById") REFERENCES "app_user"("tenantId", "id");
CREATE INDEX shift_sales_pending_idx ON "shift" ("tenantId", "branchId") WHERE "salesStatus" = 'PENDING';

-- Merkeze nakit teslimi: şube personeli gönderdiği tutarı bildirir, merkez sayıp aldığı hesaba onaylar.
-- Onayda aynı işletme içinde kasa → kasa/banka transferi (gelir/gider değil) alınan tutarla yazılır; fark incelemeye düşer.
CREATE TABLE "cash_remittance" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "fromAccountId" UUID NOT NULL,
  "shiftId" UUID,
  "idempotencyKey" TEXT NOT NULL,
  "declaredAmount" DECIMAL(18,2) NOT NULL,
  "declaredDate" DATE NOT NULL,
  "carrier" TEXT,
  "note" TEXT,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "toAccountId" UUID,
  "receivedAmount" DECIMAL(18,2),
  "difference" DECIMAL(18,2),
  "transferId" UUID,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  "responseNote" TEXT,
  CONSTRAINT "cash_remittance_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX cr_tenant_id_uq ON "cash_remittance" ("tenantId", "id");
CREATE UNIQUE INDEX cr_idem_uq ON "cash_remittance" ("tenantId", "idempotencyKey");
CREATE INDEX cr_pending_idx ON "cash_remittance" ("tenantId", "status", "createdAt");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_from_fk FOREIGN KEY ("tenantId", "fromAccountId") REFERENCES "money_account"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_to_fk FOREIGN KEY ("tenantId", "toAccountId") REFERENCES "money_account"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_shift_fk FOREIGN KEY ("tenantId", "shiftId") REFERENCES "shift"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_transfer_fk FOREIGN KEY ("tenantId", "transferId") REFERENCES "transfer"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_creator_fk FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_decider_fk FOREIGN KEY ("tenantId", "decidedById") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "cash_remittance" ADD CONSTRAINT cr_status CHECK (
  "status" IN ('PENDING', 'RECEIVED', 'DISPUTED', 'CANCELLED')
  AND "declaredAmount" > 0
  AND ("receivedAmount" IS NULL OR "receivedAmount" >= 0)
  AND (("status" IN ('RECEIVED', 'DISPUTED')) = ("receivedAmount" IS NOT NULL AND "toAccountId" IS NOT NULL))
  AND ("toAccountId" IS NULL OR "toAccountId" <> "fromAccountId"));

DO $$
BEGIN
  ALTER TABLE "cash_remittance" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON "cash_remittance" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "cash_remittance" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "cash_remittance" TO finans_backup;
  END IF;
END $$;
