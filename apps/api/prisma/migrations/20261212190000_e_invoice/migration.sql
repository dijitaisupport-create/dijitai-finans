-- e-Fatura (UBL-TR) kayıtları ve yönetimsel KDV hesabı. Elle yazıldı.
ALTER TYPE "LedgerKind" ADD VALUE IF NOT EXISTS 'VAT';
CREATE TYPE "InvoiceDirection" AS ENUM ('IN', 'OUT');
CREATE TYPE "InvoiceStatus" AS ENUM ('PENDING', 'POSTED', 'IGNORED');

CREATE TABLE "e_invoice" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "direction" "InvoiceDirection" NOT NULL,
  "ettn" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "issueDate" DATE NOT NULL,
  "dueDate" DATE,
  "profile" TEXT,
  "typeCode" TEXT,
  "currency" TEXT NOT NULL,
  "partyName" TEXT NOT NULL,
  "partyTaxId" TEXT,
  "partyIsPerson" BOOLEAN NOT NULL DEFAULT false,
  "ownTaxId" TEXT,
  "counterpartyId" UUID,
  "taxExclusive" DECIMAL(18,2) NOT NULL,
  "taxAmount" DECIMAL(18,2) NOT NULL,
  "withholding" DECIMAL(18,2) NOT NULL,
  "payable" DECIMAL(18,2) NOT NULL,
  "lines" JSONB NOT NULL,
  "notes" JSONB NOT NULL,
  "source" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "fileSha256" TEXT NOT NULL,
  "status" "InvoiceStatus" NOT NULL DEFAULT 'PENDING',
  "journalId" UUID,
  "categoryId" UUID,
  "ignoreReason" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  CONSTRAINT "e_invoice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "e_invoice_tenantId_id_key" ON "e_invoice"("tenantId", "id");
CREATE UNIQUE INDEX "e_invoice_tenantId_ettn_key" ON "e_invoice"("tenantId", "ettn");
CREATE INDEX "e_invoice_tenantId_status_idx" ON "e_invoice"("tenantId", "status");
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_counterparty_fk FOREIGN KEY ("tenantId","counterpartyId") REFERENCES "counterparty"("tenantId","id");
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_journal_fk FOREIGN KEY ("tenantId","journalId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_category_fk FOREIGN KEY ("tenantId","categoryId") REFERENCES "expense_category"("tenantId","id");
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_tax_id CHECK ("partyTaxId" IS NULL OR "partyTaxId" ~ '^\d{10}$');
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_posted CHECK (("status" = 'POSTED') = ("journalId" IS NOT NULL));

ALTER TABLE "e_invoice" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "e_invoice" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "e_invoice" TO finans_app;
    REVOKE DELETE ON "e_invoice" FROM finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "e_invoice" TO finans_backup;
  END IF;
END $$;
