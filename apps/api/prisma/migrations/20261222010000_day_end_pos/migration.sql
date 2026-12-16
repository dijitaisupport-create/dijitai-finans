-- Paket 08: şube gün sonu bildirimi (nakit satış + cihaz bazında POS), POS cihaz tanımları, düzeltme geçmişi.
-- Yalnız ekleyicidir: mevcut tablolar ve veriler değişmez; eski sürüm kodu bu şemada çalışmaya devam eder.

-- POS cihazı: şube bazında banka, cihaz adı, terminal, kart satışlarının biriktiği bekleyen POS hesabı, hedef banka
-- hesabı, komisyon ve vade. Aktiflik dönemi geçmiş günlerin hangi cihazlarla bildirildiğini korur.
CREATE TABLE "pos_terminal" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "bankName" TEXT,
  "terminalNo" TEXT,
  "posAccountId" UUID NOT NULL,
  "settlementAccountId" UUID,
  "commissionRate" DECIMAL(6,3),
  "settlementDays" INTEGER,
  "activeFrom" DATE NOT NULL,
  "activeTo" DATE,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pos_terminal_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pos_terminal_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT pos_terminal_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id"),
  CONSTRAINT pos_terminal_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id"),
  CONSTRAINT pos_terminal_pos_account_fk FOREIGN KEY ("tenantId","posAccountId") REFERENCES "money_account"("tenantId","id"),
  CONSTRAINT pos_terminal_settlement_fk FOREIGN KEY ("tenantId","settlementAccountId") REFERENCES "money_account"("tenantId","id"),
  CONSTRAINT pos_terminal_name CHECK (length(btrim("name")) BETWEEN 2 AND 60),
  CONSTRAINT pos_terminal_no CHECK ("terminalNo" IS NULL OR "terminalNo" ~ '^[A-Za-z0-9-]{4,20}$'),
  CONSTRAINT pos_terminal_rate CHECK ("commissionRate" IS NULL OR ("commissionRate" >= 0 AND "commissionRate" <= 20)),
  CONSTRAINT pos_terminal_days CHECK ("settlementDays" IS NULL OR ("settlementDays" >= 0 AND "settlementDays" <= 60)),
  CONSTRAINT pos_terminal_period CHECK ("activeTo" IS NULL OR "activeTo" >= "activeFrom")
);
CREATE INDEX pos_terminal_branch_idx ON "pos_terminal"("tenantId", "branchId");

-- Gün sonu bildirimi: bir şubenin bir iş günü için tek satış bildirimi (vardiyalar ayrı ayrı toplam girmez).
-- Boş (NULL) ile sıfır ayrıdır. Fiziksel kasa sayımı ayrı tabloda (physical_count) değiştirilemez olarak durur.
CREATE TABLE "day_end_report" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "shiftId" UUID NOT NULL,
  "moneyAccountId" UUID NOT NULL,
  "businessDate" DATE NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
  "version" INTEGER NOT NULL DEFAULT 1,
  "cashSales" DECIMAL(18,2),
  "otherLines" JSONB NOT NULL DEFAULT '[]',
  "returnsTotal" DECIMAL(18,2),
  "compsTotal" DECIMAL(18,2),
  "discountsTotal" DECIMAL(18,2),
  "missingDocs" JSONB NOT NULL DEFAULT '[]',
  "note" TEXT,
  "submittedById" UUID NOT NULL,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "correctionReason" TEXT,
  "correctionById" UUID,
  "correctionAt" TIMESTAMP(3),
  "verifyResult" JSONB,
  CONSTRAINT "day_end_report_pkey" PRIMARY KEY ("id"),
  CONSTRAINT day_end_report_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT day_end_report_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id"),
  CONSTRAINT day_end_report_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id"),
  CONSTRAINT day_end_report_account_fk FOREIGN KEY ("tenantId","moneyAccountId") REFERENCES "money_account"("tenantId","id"),
  CONSTRAINT day_end_report_shift_fk FOREIGN KEY ("tenantId","shiftId") REFERENCES "shift"("tenantId","id"),
  CONSTRAINT day_end_report_status CHECK ("status" IN ('SUBMITTED','CORRECTION','DONE')),
  CONSTRAINT day_end_report_amounts CHECK (("cashSales" IS NULL OR "cashSales" >= 0) AND ("returnsTotal" IS NULL OR "returnsTotal" >= 0) AND ("compsTotal" IS NULL OR "compsTotal" >= 0) AND ("discountsTotal" IS NULL OR "discountsTotal" >= 0))
);
CREATE UNIQUE INDEX day_end_report_key ON "day_end_report"("tenantId", "idempotencyKey");
CREATE UNIQUE INDEX day_end_report_shift_key ON "day_end_report"("tenantId", "shiftId");
-- Aynı şube ve iş günü için tek bildirim: ikinci vardiya günü yeniden toplamaz
CREATE UNIQUE INDEX day_end_report_day_key ON "day_end_report"("tenantId", "branchId", "businessDate");

-- Cihaz satırı: tutar veya "bugün işlem yok". Aynı cihazın birden fazla kapanışı ayrı referansla (batch/rapor no).
CREATE TABLE "day_end_pos_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "reportId" UUID NOT NULL,
  "terminalId" UUID NOT NULL,
  "closeRef" TEXT NOT NULL DEFAULT '',
  "amount" DECIMAL(18,2),
  "noActivity" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "day_end_pos_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT day_end_pos_line_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT day_end_pos_line_report_fk FOREIGN KEY ("tenantId","reportId") REFERENCES "day_end_report"("tenantId","id"),
  CONSTRAINT day_end_pos_line_terminal_fk FOREIGN KEY ("tenantId","terminalId") REFERENCES "pos_terminal"("tenantId","id"),
  CONSTRAINT day_end_pos_line_value CHECK (("noActivity" AND "amount" IS NULL) OR (NOT "noActivity" AND "amount" IS NOT NULL AND "amount" >= 0)),
  CONSTRAINT day_end_pos_line_ref CHECK (length("closeRef") <= 40)
);
CREATE UNIQUE INDEX day_end_pos_line_key ON "day_end_pos_line"("tenantId", "reportId", "terminalId", "closeRef");

-- Düzeltme geçmişi: yeniden gönderimde önceki sürümün tamamı ve gerekçe saklanır
CREATE TABLE "day_end_revision" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "reportId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "snapshot" JSONB NOT NULL,
  "reason" TEXT,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "day_end_revision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT day_end_revision_report_fk FOREIGN KEY ("tenantId","reportId") REFERENCES "day_end_report"("tenantId","id")
);
CREATE UNIQUE INDEX day_end_revision_key ON "day_end_revision"("tenantId", "reportId", "version");

-- Belge, hangi POS cihazının kapanış raporu olduğunu taşıyabilir (yalnız şube vardiya belgeleri)
ALTER TABLE "document" ADD COLUMN "posTerminalId" UUID;
ALTER TABLE "document" ADD CONSTRAINT document_pos_terminal_fk FOREIGN KEY ("tenantId","posTerminalId") REFERENCES "pos_terminal"("tenantId","id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_terminal','day_end_report','day_end_pos_line','day_end_revision'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO finans_app', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN EXECUTE format('GRANT SELECT ON %I TO finans_backup', t); END IF;
  END LOOP;
  -- Düzeltmede cihaz satırları yeniden yazılır (önceki hali day_end_revision'da)
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT DELETE ON "day_end_pos_line" TO finans_app; END IF;
END $$;
