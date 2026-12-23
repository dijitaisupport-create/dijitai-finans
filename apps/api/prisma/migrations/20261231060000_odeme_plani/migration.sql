-- Sistem zinciri F4 — tedarikçi ödeme planı: bir borç kaydının (vadeli gider/maliyet, e-Fatura) tutarını tarihli
-- taksitlere böler. Ekleyici; defter (journal, journal_line) değişmez. Plan yalnız vade dağılımıdır: ödenecekler,
-- yaşlandırma, nakit tahmini ve vade hatırlatmaları taksit tarihlerini kullanır; ödemeler en eski taksitten düşer.
CREATE TABLE "payment_plan_installment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "journalId" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "dueDate" DATE NOT NULL,
  "amount" NUMERIC(18, 2) NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_plan_installment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_plan_installment_tenant_id_key" UNIQUE ("tenantId", "id"),
  CONSTRAINT "payment_plan_installment_seq_key" UNIQUE ("tenantId", "journalId", "seq"),
  CONSTRAINT "payment_plan_installment_tenant_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_plan_installment_journal_fkey" FOREIGN KEY ("tenantId", "journalId") REFERENCES "journal"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_plan_installment_user_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT ppi_amount CHECK ("amount" > 0),
  CONSTRAINT ppi_seq CHECK ("seq" BETWEEN 1 AND 60)
);
CREATE INDEX "payment_plan_installment_journal_idx" ON "payment_plan_installment" ("tenantId", "journalId");

ALTER TABLE "payment_plan_installment" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_plan_installment" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, DELETE ON "payment_plan_installment" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "payment_plan_installment" TO finans_backup;
  END IF;
END $$;
