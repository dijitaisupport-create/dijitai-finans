-- Paket 05: belgeden masraf taslağı (fiş fotoğrafı → okunan alanlar → personel onayı → merkez onayı).
-- Elle yazıldı; yalnız ekleyici. Önceki sürüm (6fc1bc2) yeni sütun ve tabloyu kullanmaz, okuma ve yazma bozulmaz.

ALTER TABLE "branch_expense" ADD COLUMN "counterpartyId" UUID;
ALTER TABLE "branch_expense" ADD COLUMN "documentNo" TEXT;
-- MANUAL: elle girildi; DOCUMENT: belgeden okunan taslaktan (merkez onayı zorunlu)
ALTER TABLE "branch_expense" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "branch_expense" ADD CONSTRAINT be_counterparty_fk FOREIGN KEY ("tenantId", "counterpartyId") REFERENCES "counterparty"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_source_chk CHECK ("source" IN ('MANUAL', 'DOCUMENT') AND ("documentNo" IS NULL OR char_length("documentNo") <= 60));

CREATE TABLE "expense_draft" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- READING: okunuyor; READY: okundu, personel kontrol eder; MANUAL: okuma yok/başarısız, personel doldurur;
  -- SUBMITTED: masraf olarak gönderildi; DISCARDED: personel vazgeçti
  "status" TEXT NOT NULL DEFAULT 'READING',
  "readResult" JSONB,
  "suggestion" JSONB,
  "readNote" TEXT,
  "branchExpenseId" UUID,
  CONSTRAINT "expense_draft_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX ed_tenant_id_uq ON "expense_draft" ("tenantId", "id");
CREATE UNIQUE INDEX ed_document_uq ON "expense_draft" ("tenantId", "documentId");
CREATE INDEX ed_open_idx ON "expense_draft" ("tenantId", "branchId", "status", "createdAt");
ALTER TABLE "expense_draft" ADD CONSTRAINT ed_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "expense_draft" ADD CONSTRAINT ed_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "expense_draft" ADD CONSTRAINT ed_document_fk FOREIGN KEY ("tenantId", "documentId") REFERENCES "document"("tenantId", "id");
ALTER TABLE "expense_draft" ADD CONSTRAINT ed_created_by_fk FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "expense_draft" ADD CONSTRAINT ed_expense_fk FOREIGN KEY ("tenantId", "branchExpenseId") REFERENCES "branch_expense"("tenantId", "id");
ALTER TABLE "expense_draft" ADD CONSTRAINT ed_values CHECK ("status" IN ('READING', 'READY', 'MANUAL', 'SUBMITTED', 'DISCARDED') AND ("status" = 'SUBMITTED') = ("branchExpenseId" IS NOT NULL));

DO $$
BEGIN
  ALTER TABLE "expense_draft" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON "expense_draft" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "expense_draft" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "expense_draft" TO finans_backup;
  END IF;
END $$;

-- Taslak belgesi henüz masrafa veya vardiyaya bağlı değildir: şubeye bağlı olması yeterli (kural gevşetildi, eski kayıtlar etkilenmez)
ALTER TABLE "document" DROP CONSTRAINT doc_one_target;
ALTER TABLE "document" ADD CONSTRAINT doc_one_target CHECK (num_nonnulls("journalId", "eInvoiceId", "leaseId") <= 1 AND num_nonnulls("journalId", "eInvoiceId", "leaseId", "branchExpenseId", "shiftId", "branchId") >= 1);
