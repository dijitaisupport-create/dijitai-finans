-- Paket 05: entegrasyon merkezi. İşletme bazında bağlantı tanımı (aktarım yolu ve API ayarları; sır saklanmaz).
-- Elle yazıldı; yalnız ekleyici. "VERIFIED" yalnız gerçek bir API istemcisi başarılı çağrı yaptığında yazılır.
CREATE TABLE "integration_connection" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  -- NONE: kullanılmıyor; FILE: dosya ile aktarım; API: doğrudan bağlantı (istemci yoksa doğrulanmamış kalır)
  "mode" TEXT NOT NULL DEFAULT 'FILE',
  "config" JSONB NOT NULL DEFAULT '{}',
  "apiState" TEXT NOT NULL DEFAULT 'NOT_VERIFIED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastAttemptAt" TIMESTAMP(3),
  "lastApiSuccessAt" TIMESTAMP(3),
  "lastError" TEXT,
  "lastErrorAt" TIMESTAMP(3),
  "updatedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "integration_connection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX ic_tenant_id_uq ON "integration_connection" ("tenantId", "id");
CREATE UNIQUE INDEX ic_business_kind_uq ON "integration_connection" ("tenantId", "businessId", "kind");
ALTER TABLE "integration_connection" ADD CONSTRAINT ic_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "integration_connection" ADD CONSTRAINT ic_user_fk FOREIGN KEY ("tenantId", "updatedById") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "integration_connection" ADD CONSTRAINT ic_values CHECK (
  "kind" IN ('NETTEFATURA', 'LUCA', 'GENRESMAN', 'BANK', 'POS', 'MEAL_CARD', 'DEPO_OPERASYON')
  AND "mode" IN ('NONE', 'FILE', 'API')
  AND "apiState" IN ('NOT_VERIFIED', 'VERIFIED', 'ERROR')
  AND ("apiState" <> 'VERIFIED' OR "lastApiSuccessAt" IS NOT NULL)
  AND ("lastError" IS NULL OR char_length("lastError") <= 500));

DO $$
BEGIN
  ALTER TABLE "integration_connection" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON "integration_connection" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "integration_connection" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "integration_connection" TO finans_backup;
  END IF;
END $$;
