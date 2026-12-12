-- Belge ve dekontlar. İçerik veritabanında (şifreli günlük yedeğe girer, RLS ile müşteriye bağlı). Elle yazıldı.
CREATE TYPE "DocumentKind" AS ENUM ('INVOICE', 'RECEIPT', 'CONTRACT', 'OTHER');

CREATE TABLE "document" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "journalId" UUID,
  "eInvoiceId" UUID,
  "leaseId" UUID,
  "kind" "DocumentKind" NOT NULL,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "note" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedAt" TIMESTAMP(3),
  "removedById" UUID,
  "removeReason" TEXT,
  CONSTRAINT "document_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "document_tenantId_id_key" ON "document"("tenantId", "id");
CREATE INDEX "document_tenant_journal_idx" ON "document"("tenantId", "journalId");
CREATE INDEX "document_tenant_einvoice_idx" ON "document"("tenantId", "eInvoiceId");
-- Aynı dosya aynı kayda ikinci kez eklenmez (kaldırılanlar hariç)
CREATE UNIQUE INDEX "document_same_file_uq" ON "document"("tenantId", "sha256", COALESCE("journalId", "eInvoiceId", "leaseId")) WHERE "removedAt" IS NULL;
ALTER TABLE "document" ADD CONSTRAINT doc_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "document" ADD CONSTRAINT doc_journal_fk FOREIGN KEY ("tenantId","journalId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "document" ADD CONSTRAINT doc_einvoice_fk FOREIGN KEY ("tenantId","eInvoiceId") REFERENCES "e_invoice"("tenantId","id");
ALTER TABLE "document" ADD CONSTRAINT doc_lease_fk FOREIGN KEY ("tenantId","leaseId") REFERENCES "lease_contract"("tenantId","id");
ALTER TABLE "document" ADD CONSTRAINT doc_one_target CHECK (num_nonnulls("journalId", "eInvoiceId", "leaseId") = 1);
ALTER TABLE "document" ADD CONSTRAINT doc_size CHECK ("size" > 0 AND "size" <= 10485760);
ALTER TABLE "document" ADD CONSTRAINT doc_removed CHECK (("removedAt" IS NULL) = ("removeReason" IS NULL));

CREATE TABLE "document_content" (
  "documentId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "data" BYTEA NOT NULL,
  CONSTRAINT "document_content_pkey" PRIMARY KEY ("documentId")
);
ALTER TABLE "document_content" ADD CONSTRAINT doc_content_fk FOREIGN KEY ("tenantId","documentId") REFERENCES "document"("tenantId","id");

ALTER TABLE "document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_content" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "document" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "document_content" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "document" TO finans_app;
    GRANT SELECT, INSERT ON "document_content" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "document", "document_content" TO finans_backup;
  END IF;
END $$;
