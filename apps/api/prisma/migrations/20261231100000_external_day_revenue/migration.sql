-- A7b (Holy Cup): dış sistemden şube gün cirosu (Holy Cup Master → Finans). Merkez onayıyla deftere yazılır.

CREATE TABLE "external_source_key" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "keyHash" TEXT NOT NULL,
  "keyPrefix" TEXT NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  "lastUsedAt" TIMESTAMP(3),
  CONSTRAINT "external_source_key_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_source_key_source_check" CHECK ("source" IN ('HOLY_CUP_MASTER')),
  CONSTRAINT "external_source_key_hash_check" CHECK ("keyHash" ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX "external_source_key_hash_key" ON "external_source_key"("keyHash");
CREATE INDEX "external_source_key_tenantId_source_idx" ON "external_source_key"("tenantId", "source");
-- Kaynak başına tek etkin anahtar
CREATE UNIQUE INDEX "external_source_key_active_key" ON "external_source_key"("tenantId", "source") WHERE "revokedAt" IS NULL;

CREATE TABLE "external_branch_map" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "externalCode" TEXT NOT NULL,
  "branchId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "external_branch_map_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_branch_map_branch_fkey" FOREIGN KEY ("branchId") REFERENCES "branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "external_branch_map_key" ON "external_branch_map"("tenantId", "source", "externalCode");

CREATE TABLE "external_payment_map" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "externalCode" TEXT NOT NULL,
  "branchId" UUID,
  "mode" TEXT NOT NULL,
  "moneyAccountId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "external_payment_map_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_payment_map_mode_check" CHECK (("mode" = 'ACCOUNT' AND "moneyAccountId" IS NOT NULL) OR ("mode" = 'REVIEW' AND "moneyAccountId" IS NULL)),
  CONSTRAINT "external_payment_map_branch_fkey" FOREIGN KEY ("branchId") REFERENCES "branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "external_payment_map_account_fkey" FOREIGN KEY ("moneyAccountId") REFERENCES "money_account"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "external_payment_map_key" ON "external_payment_map"("tenantId", "source", "externalCode", COALESCE("branchId", '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE "external_day_revenue" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "externalRef" TEXT NOT NULL,
  "externalBranch" TEXT NOT NULL,
  "branchName" TEXT NOT NULL,
  "businessDate" DATE NOT NULL,
  "revision" INTEGER NOT NULL,
  "lastEventId" UUID NOT NULL,
  "status" TEXT NOT NULL,
  "gross" DECIMAL(18,2) NOT NULL,
  "net" DECIMAL(18,2) NOT NULL,
  "vat" DECIMAL(18,2) NOT NULL,
  "payload" JSONB NOT NULL,
  "history" JSONB NOT NULL DEFAULT '[]',
  "pendingRevision" JSONB,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "branchId" UUID,
  "businessId" UUID,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  "decision" TEXT,
  "note" TEXT,
  "journals" JSONB,
  "verifyResult" JSONB,
  CONSTRAINT "external_day_revenue_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_day_revenue_status_check" CHECK ("status" IN ('PENDING', 'POSTED', 'SKIPPED')),
  CONSTRAINT "external_day_revenue_revision_check" CHECK ("revision" >= 1),
  CONSTRAINT "external_day_revenue_branch_fkey" FOREIGN KEY ("branchId") REFERENCES "branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "external_day_revenue_key" ON "external_day_revenue"("tenantId", "source", "externalRef");
CREATE INDEX "external_day_revenue_tenantId_status_idx" ON "external_day_revenue"("tenantId", "status");

ALTER TABLE "external_source_key" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_branch_map" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_payment_map" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "external_day_revenue" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "external_source_key" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "external_branch_map" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "external_payment_map" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "external_day_revenue" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

-- Müşteri bağlamı kurulmadan anahtarın hangi müşteriye ait olduğu yalnız özetle bulunur (anahtar saklanmaz).
CREATE OR REPLACE FUNCTION external_key_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT k.id, k."tenantId", k.source FROM "external_source_key" k WHERE k."keyHash" = p_hash AND k."revokedAt" IS NULL LIMIT 1
$$;
REVOKE ALL ON FUNCTION external_key_lookup(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT EXECUTE ON FUNCTION external_key_lookup(text) TO finans_app;
    -- Anahtar silinmez, iptal edilir. Gelen gün cirosu silinmez; karar ve düzeltme geçmişi tutulur.
    GRANT SELECT, INSERT, UPDATE ON "external_source_key" TO finans_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "external_branch_map" TO finans_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "external_payment_map" TO finans_app;
    GRANT SELECT, INSERT, UPDATE ON "external_day_revenue" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "external_source_key", "external_branch_map", "external_payment_map", "external_day_revenue" TO finans_backup;
  END IF;
END $$;
