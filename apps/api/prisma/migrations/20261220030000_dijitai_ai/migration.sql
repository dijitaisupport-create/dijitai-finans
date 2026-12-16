-- Paket 06/B–J: Dijitai AI (ekleyici). Kurala dayalı ajanların bulguları, analiz geçmişi, asistan soruları,
-- AI ayarları (harici çağrı varsayılan KAPALI), kullanım/maliyet, hata geçmişi ve önbellek.
-- Finansal kayıt tablolarına dokunmaz; AI hiçbir finansal kayıt oluşturmaz.

CREATE TABLE "ai_setting" (
  "tenantId" UUID NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'NONE',
  "model" TEXT,
  "apiKeySealed" TEXT,
  "apiKeyHint" TEXT,
  "externalEnabled" BOOLEAN NOT NULL DEFAULT false,
  "testMode" BOOLEAN NOT NULL DEFAULT true,
  "killSwitch" BOOLEAN NOT NULL DEFAULT false,
  "killedAt" TIMESTAMP(3),
  "killedById" UUID,
  "inputPricePer1M" DECIMAL(12,4),
  "outputPricePer1M" DECIMAL(12,4),
  "dailyBudget" DECIMAL(12,4),
  "monthlyBudget" DECIMAL(12,4),
  "userDailyLimit" INTEGER,
  "businessMonthlyBudget" JSONB NOT NULL DEFAULT '{}',
  "cacheHours" INTEGER NOT NULL DEFAULT 24,
  "lastTestAt" TIMESTAMP(3),
  "lastTestOk" BOOLEAN,
  "lastTestMessage" TEXT,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_setting_pkey" PRIMARY KEY ("tenantId"),
  CONSTRAINT ai_setting_provider CHECK ("provider" IN ('NONE','TEST','ANTHROPIC','OPENAI','GOOGLE','AZURE_OPENAI')),
  CONSTRAINT ai_setting_nums CHECK (("dailyBudget" IS NULL OR "dailyBudget" >= 0) AND ("monthlyBudget" IS NULL OR "monthlyBudget" >= 0) AND ("userDailyLimit" IS NULL OR "userDailyLimit" >= 0) AND "cacheHours" BETWEEN 0 AND 720)
);

-- Bulgu: (müşteri, parmak izi) tekil; aynı koşul tekrar görülünce yeni bulgu oluşmaz
CREATE TABLE "ai_finding" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "agent" TEXT NOT NULL,
  "rule" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "businessId" UUID,
  "branchId" UUID,
  "periodFrom" DATE,
  "periodTo" DATE,
  "reason" TEXT NOT NULL,
  "impact" DECIMAL(18,2),
  "impactLabel" TEXT,
  "method" TEXT NOT NULL,
  "sources" JSONB NOT NULL DEFAULT '[]',
  "details" JSONB,
  "action" TEXT NOT NULL,
  "audience" TEXT NOT NULL DEFAULT 'ALL',
  "status" TEXT NOT NULL DEFAULT 'NEW',
  "assignedToId" UUID,
  "deferredUntil" DATE,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_finding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ai_finding_severity CHECK ("severity" IN ('critical','warning','info')),
  CONSTRAINT ai_finding_status CHECK ("status" IN ('NEW','REVIEWING','ASSIGNED','DEFERRED','RESOLVED','FALSE_POSITIVE')),
  CONSTRAINT ai_finding_audience CHECK ("audience" IN ('ALL','PAYROLL','NO_PAYROLL')),
  CONSTRAINT ai_finding_agent CHECK ("agent" IN ('DIRECTOR','EXPENSE','PURCHASE','PERSONNEL','CASHFLOW','RECONCILIATION','DOCUMENT','PROFITABILITY'))
);
CREATE UNIQUE INDEX "ai_finding_tenantId_id_key" ON "ai_finding"("tenantId", "id");
CREATE UNIQUE INDEX "ai_finding_fingerprint_key" ON "ai_finding"("tenantId", "fingerprint");
CREATE INDEX "ai_finding_tenant_status_idx" ON "ai_finding"("tenantId", "status", "active");
ALTER TABLE "ai_finding" ADD CONSTRAINT ai_finding_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "ai_finding" ADD CONSTRAINT ai_finding_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "ai_finding" ADD CONSTRAINT ai_finding_assignee_fk FOREIGN KEY ("tenantId", "assignedToId") REFERENCES "app_user"("tenantId", "id");

-- Çözüm geçmişi: silinmez
CREATE TABLE "ai_finding_event" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "findingId" UUID NOT NULL,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "userId" UUID,
  "action" TEXT NOT NULL,
  "fromStatus" TEXT,
  "toStatus" TEXT,
  "note" TEXT,
  CONSTRAINT "ai_finding_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ai_finding_event_action CHECK ("action" IN ('CREATED','UPDATED','STATUS','ASSIGNED','NOTE','CLEARED','RECURRED','DEFER_ENDED'))
);
CREATE INDEX "ai_finding_event_finding_idx" ON "ai_finding_event"("tenantId", "findingId", "at");
ALTER TABLE "ai_finding_event" ADD CONSTRAINT ai_finding_event_finding_fk FOREIGN KEY ("tenantId", "findingId") REFERENCES "ai_finding"("tenantId", "id");
ALTER TABLE "ai_finding_event" ADD CONSTRAINT ai_finding_event_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");

-- Analiz çalıştırmaları (ajan bazında)
CREATE TABLE "ai_analysis_run" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "agent" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "durationMs" INTEGER,
  "detected" INTEGER NOT NULL DEFAULT 0,
  "created" INTEGER NOT NULL DEFAULT 0,
  "cleared" INTEGER NOT NULL DEFAULT 0,
  "notes" JSONB NOT NULL DEFAULT '[]',
  "error" TEXT,
  "userId" UUID,
  CONSTRAINT "ai_analysis_run_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ai_run_trigger CHECK ("trigger" IN ('MANUAL','SCHEDULE','TEST')),
  CONSTRAINT ai_run_status CHECK ("status" IN ('OK','FAILED'))
);
CREATE INDEX "ai_analysis_run_tenant_idx" ON "ai_analysis_run"("tenantId", "startedAt");
ALTER TABLE "ai_analysis_run" ADD CONSTRAINT ai_run_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");

-- Asistan soruları (yalnız soran kişi ve yönetici görür)
CREATE TABLE "ai_question" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "question" TEXT NOT NULL,
  "intent" TEXT NOT NULL,
  "answered" BOOLEAN NOT NULL,
  "usedExternal" BOOLEAN NOT NULL DEFAULT false,
  "durationMs" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_question_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ai_question_tenant_idx" ON "ai_question"("tenantId", "createdAt");
ALTER TABLE "ai_question" ADD CONSTRAINT ai_question_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");

-- Kullanım ve maliyet: kural tabanlı işlemler de kaydedilir (harici = false, maliyet 0)
CREATE TABLE "ai_usage" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID,
  "businessId" UUID,
  "agent" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT,
  "external" BOOLEAN NOT NULL DEFAULT false,
  "cached" BOOLEAN NOT NULL DEFAULT false,
  "inputTokens" INTEGER NOT NULL DEFAULT 0,
  "outputTokens" INTEGER NOT NULL DEFAULT 0,
  "estimatedCost" DECIMAL(14,6) NOT NULL DEFAULT 0,
  "actualCost" DECIMAL(14,6),
  "savedCost" DECIMAL(14,6) NOT NULL DEFAULT 0,
  "outcome" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ai_usage_outcome CHECK ("outcome" IN ('OK','CACHED','RULE_ONLY','BLOCKED','ERROR'))
);
CREATE INDEX "ai_usage_tenant_idx" ON "ai_usage"("tenantId", "createdAt");

CREATE TABLE "ai_error" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "provider" TEXT NOT NULL,
  "agent" TEXT,
  "code" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "userId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_error_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ai_error_tenant_idx" ON "ai_error"("tenantId", "createdAt");

-- Önbellek: yalnız asgari, kişisel veri içermeyen istek özeti ve yanıt metni
CREATE TABLE "ai_cache" (
  "tenantId" UUID NOT NULL,
  "key" TEXT NOT NULL,
  "response" TEXT NOT NULL,
  "estimatedCost" DECIMAL(14,6) NOT NULL DEFAULT 0,
  "hits" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_cache_pkey" PRIMARY KEY ("tenantId", "key")
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_setting','ai_finding','ai_finding_event','ai_analysis_run','ai_question','ai_usage','ai_error','ai_cache'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO finans_app', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN EXECUTE format('GRANT SELECT ON %I TO finans_backup', t); END IF;
  END LOOP;
  -- Önbellek süresi dolan satırlar silinebilir (finansal kayıt değil)
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT DELETE ON "ai_cache" TO finans_app; END IF;
END $$;

-- Çözüm geçmişi değiştirilemez
CREATE OR REPLACE FUNCTION ai_finding_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ai_finding_event değiştirilemez'; END $$;
CREATE TRIGGER ai_finding_event_no_change BEFORE UPDATE OR DELETE ON "ai_finding_event" FOR EACH ROW EXECUTE FUNCTION ai_finding_event_immutable();
