-- Paket 10.2 — belge alanı dolduğunda finansal kaydı kaybetmemek için eksik belge kaydı. Ekleyici; mevcut veri değişmez.
-- Kritik belge (gider belgesi, Z raporu, POS gün sonu, ödeme dekontu) belge alanı ve %10 ek alan da dolu olduğu için
-- saklanamazsa kayıt yine oluşur ve burada "belgesi eksik" olarak işaretlenir. Aynı kayda daha sonra belge yüklenince
-- satır kapanır (resolvedAt). Dosyanın kendisi, adı veya içeriği burada saklanmaz; yalnız tür ve boyut.
CREATE TABLE "document_gap" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID,
  "branchExpenseId" UUID,
  "shiftId" UUID,
  "journalId" UUID,
  "docType" TEXT NOT NULL,
  "reason" TEXT NOT NULL DEFAULT 'QUOTA',
  "fileSize" INTEGER NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  "resolvedDocumentId" UUID,
  CONSTRAINT "document_gap_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_gap_tenant_id_key" UNIQUE ("tenantId", "id"),
  CONSTRAINT "document_gap_tenant_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_business_fkey" FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_branch_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_expense_fkey" FOREIGN KEY ("tenantId", "branchExpenseId") REFERENCES "branch_expense"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_shift_fkey" FOREIGN KEY ("tenantId", "shiftId") REFERENCES "shift"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_journal_fkey" FOREIGN KEY ("tenantId", "journalId") REFERENCES "journal"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_document_fkey" FOREIGN KEY ("tenantId", "resolvedDocumentId") REFERENCES "document"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_gap_user_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT dg_target CHECK ("branchExpenseId" IS NOT NULL OR "shiftId" IS NOT NULL OR "journalId" IS NOT NULL),
  CONSTRAINT dg_reason CHECK ("reason" IN ('QUOTA')),
  CONSTRAINT dg_doc_type CHECK ("docType" IN ('GIDER_BELGESI', 'Z_RAPORU', 'POS_SLIP', 'DEKONT')),
  CONSTRAINT dg_resolved CHECK (("resolvedAt" IS NULL) = ("resolvedDocumentId" IS NULL))
);
-- Aynı kayıt ve tür için tek açık eksik belge (tekrar denemeler yeni satır açmaz)
CREATE UNIQUE INDEX "document_gap_open_key" ON "document_gap" ("tenantId",
  coalesce("branchExpenseId", '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce("shiftId", '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce("journalId", '00000000-0000-0000-0000-000000000000'::uuid), "docType") WHERE "resolvedAt" IS NULL;
CREATE INDEX "document_gap_open_idx" ON "document_gap" ("tenantId", "createdAt") WHERE "resolvedAt" IS NULL;

ALTER TABLE "document_gap" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "document_gap" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "document_gap" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "document_gap" TO finans_backup;
  END IF;
END $$;
