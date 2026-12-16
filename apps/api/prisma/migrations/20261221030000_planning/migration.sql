-- Paket 07: finansal planlama (ekleyici). Ortak kartları, kaydın ortağı, şube bazlı bütçe, gider davranışı (sabit/değişken),
-- senaryo simülasyonları. Senaryolar ve gider davranışı finansal kayıt üretmez.

CREATE TABLE "partner" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sharePct" DECIMAL(7,4),
  "note" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "partner_pkey" PRIMARY KEY ("id"),
  CONSTRAINT partner_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT partner_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id"),
  CONSTRAINT partner_share CHECK ("sharePct" IS NULL OR ("sharePct" > 0 AND "sharePct" <= 100)),
  CONSTRAINT partner_name CHECK (length(btrim("name")) BETWEEN 2 AND 120)
);
CREATE UNIQUE INDEX partner_name_key ON "partner"("tenantId", "businessId", lower(btrim("name")));

ALTER TABLE "journal" ADD COLUMN "partnerId" UUID;
ALTER TABLE "journal" ADD CONSTRAINT journal_partner_fk FOREIGN KEY ("tenantId","partnerId") REFERENCES "partner"("tenantId","id");
CREATE INDEX journal_partner_idx ON "journal"("tenantId", "partnerId") WHERE "partnerId" IS NOT NULL;
-- Ortak hareketi türleri ortaksız kaydedilemez
ALTER TABLE "journal" ADD CONSTRAINT journal_partner_type CHECK ("type" NOT IN ('PARTNER_CAPITAL','PARTNER_DEPOSIT','PARTNER_WITHDRAWAL','PROFIT_DISTRIBUTION') OR "partnerId" IS NOT NULL OR "reversalOfId" IS NOT NULL);

-- Şube bütçesi: ayrı tablo. budget_line şeması ve benzersiz anahtarı değişmez (önceki sürüm aynı tabloyu sorunsuz kullanır).
CREATE TABLE "budget_branch_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "month" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT '',
  "amount" DECIMAL(18,2) NOT NULL,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "budget_branch_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT budget_branch_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id"),
  CONSTRAINT budget_branch_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id"),
  CONSTRAINT budget_branch_amount CHECK ("amount" >= 0),
  CONSTRAINT budget_branch_kind CHECK ("kind" IN ('REVENUE','OPEX','COGS'))
);
CREATE UNIQUE INDEX "budget_branch_line_key" ON "budget_branch_line"("tenantId", "businessId", "branchId", "month", "kind", "category");
CREATE INDEX "budget_branch_line_tenantId_businessId_month_idx" ON "budget_branch_line"("tenantId", "businessId", "month");
-- Bütçe satırı boşaltılınca silinir (bütçe finansal kayıt değildir)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT DELETE ON "budget_line" TO finans_app; END IF;
END $$;

-- Gider kaleminin başa baş analizindeki davranışı (varsayılan: maliyet ve POS komisyonu değişken, diğerleri sabit)
CREATE TABLE "cost_behavior" (
  "tenantId" UUID NOT NULL,
  "category" TEXT NOT NULL,
  "behavior" TEXT NOT NULL,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cost_behavior_pkey" PRIMARY KEY ("tenantId", "category"),
  CONSTRAINT cost_behavior_kind CHECK ("behavior" IN ('FIXED','VARIABLE'))
);

-- Senaryo simülasyonu: yalnız varsayımlar saklanır; sonuç her açılışta hesap motorundan yeniden hesaplanır
CREATE TABLE "plan_scenario" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "businessId" UUID,
  "params" JSONB NOT NULL DEFAULT '{}',
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "plan_scenario_pkey" PRIMARY KEY ("id"),
  CONSTRAINT plan_scenario_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id"),
  CONSTRAINT plan_scenario_name CHECK (length(btrim("name")) BETWEEN 2 AND 80)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['partner','cost_behavior','plan_scenario','budget_branch_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO finans_app', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN EXECUTE format('GRANT SELECT ON %I TO finans_backup', t); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT DELETE ON "budget_branch_line" TO finans_app; END IF;
END $$;
