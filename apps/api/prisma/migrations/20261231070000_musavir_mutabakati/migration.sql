-- Sistem zinciri F9 — aylık mali müşavir mutabakatı iskeleti. Ekleyici; defter değişmez.
-- Her işletme ve ay için ölçü başına resmî kayıttaki (Luca) değer ve açıklama elle girilir; sistem değeri her
-- açılışta defterden hesaplanır (saklanmaz). Rapor biçimi müşavirle netleşince ölçüler genişletilir.
CREATE TABLE "accountant_recon_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "month" TEXT NOT NULL,
  "metric" TEXT NOT NULL,
  "officialValue" NUMERIC(18, 2),
  "note" TEXT,
  "updatedById" UUID NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "accountant_recon_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accountant_recon_line_tenant_id_key" UNIQUE ("tenantId", "id"),
  CONSTRAINT "accountant_recon_line_key" UNIQUE ("tenantId", "businessId", "month", "metric"),
  CONSTRAINT "accountant_recon_line_tenant_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "accountant_recon_line_business_fkey" FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "accountant_recon_line_user_fkey" FOREIGN KEY ("tenantId", "updatedById") REFERENCES "app_user"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT arl_month CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT arl_metric CHECK ("metric" IN ('NET_REVENUE', 'COGS', 'OPEX', 'CASH_BANK', 'RECEIVABLES', 'PAYABLES', 'STOCK_VALUE')),
  CONSTRAINT arl_note CHECK ("note" IS NULL OR length("note") <= 500)
);

ALTER TABLE "accountant_recon_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accountant_recon_line" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "accountant_recon_line" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "accountant_recon_line" TO finans_backup;
  END IF;
END $$;
