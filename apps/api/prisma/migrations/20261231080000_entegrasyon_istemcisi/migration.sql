-- Dijitai Pass ↔ Adisyon: sunucudan sunucuya entegrasyon istemcisi. Ekleyici; mevcut veri değişmez.
-- Adisyon kasası personelin Dijitai Pass kartı + PIN'ini Finans'a doğrulatır; Finans yalnız kimliği (personel kimliği,
-- ad, şube, kasa yetkisi) döner, oturum açmaz, finansal kayıt oluşturmaz. Anahtar yalnız özetiyle saklanır,
-- bir kez gösterilir; izinli şubeler dışında kullanılamaz; iptal edilince hemen geçersizdir.
CREATE TABLE "integration_client" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "tokenHint" TEXT NOT NULL,
  "branchIds" UUID[] NOT NULL DEFAULT '{}',
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  CONSTRAINT "integration_client_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "integration_client_tenant_id_key" UNIQUE ("tenantId", "id"),
  CONSTRAINT "integration_client_token_key" UNIQUE ("tokenHash"),
  CONSTRAINT "integration_client_tenant_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "integration_client_user_fkey" FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "integration_client_revoker_fkey" FOREIGN KEY ("tenantId", "revokedById") REFERENCES "app_user"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT ic_kind CHECK ("kind" IN ('ADISYON')),
  CONSTRAINT ic_label CHECK (length("label") BETWEEN 2 AND 80),
  CONSTRAINT ic_branches CHECK (cardinality("branchIds") BETWEEN 1 AND 200)
);

ALTER TABLE "integration_client" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "integration_client" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

-- Müşteri bağlamı olmadan anahtardan istemciyi bulur (branch_device_lookup ile aynı yaklaşım)
CREATE OR REPLACE FUNCTION integration_client_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, kind text, "branchIds" uuid[], valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c."tenantId", c.kind, c."branchIds", (c."revokedAt" IS NULL)
  FROM "integration_client" c WHERE c."tokenHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION integration_client_lookup(text) FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "integration_client" TO finans_app;
    GRANT EXECUTE ON FUNCTION integration_client_lookup(text) TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "integration_client" TO finans_backup;
  END IF;
END $$;
