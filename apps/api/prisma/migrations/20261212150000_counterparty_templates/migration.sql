-- Cari hesaplar, vade, kayıtlı aktarım şablonları.
-- Elle yazıldı (bileşik FK ve RLS'yi korumak için `prisma migrate dev` kullanılmaz).

CREATE TYPE "CounterpartyKind" AS ENUM ('CUSTOMER', 'SUPPLIER', 'BOTH');

CREATE TABLE "counterparty" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "kind" "CounterpartyKind" NOT NULL,
  "taxId" TEXT,
  "note" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "counterparty_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "counterparty_tenantId_id_key" ON "counterparty"("tenantId", "id");
-- Aynı müşteride aynı ad (büyük/küçük harf ve boşluk farkı gözetmeksizin) bir kez
CREATE UNIQUE INDEX "counterparty_tenant_name_uq" ON "counterparty"("tenantId", lower(btrim("name")));
ALTER TABLE "counterparty" ADD CONSTRAINT cp_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");
ALTER TABLE "counterparty" ADD CONSTRAINT cp_name_len CHECK (length(btrim("name")) BETWEEN 2 AND 120);

CREATE TABLE "import_template" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sourceLabel" TEXT NOT NULL,
  "mapping" JSONB NOT NULL,
  "headers" JSONB NOT NULL,
  "headerRow" INTEGER NOT NULL DEFAULT 1,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "import_template_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "import_template_tenantId_id_key" ON "import_template"("tenantId", "id");
CREATE UNIQUE INDEX "import_template_tenantId_name_key" ON "import_template"("tenantId", "name");
ALTER TABLE "import_template" ADD CONSTRAINT it_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");

ALTER TABLE "journal" ADD COLUMN "dueDate" DATE;
ALTER TABLE "journal" ADD CONSTRAINT j_due_after_date CHECK ("dueDate" IS NULL OR "dueDate" >= "date");

ALTER TABLE "journal_line" ADD COLUMN "counterpartyId" UUID;
ALTER TABLE "journal_line" ADD CONSTRAINT jl_counterparty_fk FOREIGN KEY ("tenantId","counterpartyId") REFERENCES "counterparty"("tenantId","id");
ALTER TABLE "journal_line" ADD CONSTRAINT jl_counterparty_kind CHECK ("counterpartyId" IS NULL OR "kind" IN ('RECEIVABLE','PAYABLE'));
CREATE INDEX "journal_line_tenantId_counterpartyId_idx" ON "journal_line"("tenantId", "counterpartyId");

ALTER TABLE "import_batch" ADD COLUMN "sheetName" TEXT;
ALTER TABLE "import_batch" ADD COLUMN "headerRow" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "import_batch" ADD COLUMN "templateId" UUID;
ALTER TABLE "import_batch" ADD CONSTRAINT ib_template_fk FOREIGN KEY ("tenantId","templateId") REFERENCES "import_template"("tenantId","id") ON DELETE SET NULL ("templateId");

ALTER TABLE "import_row" ADD COLUMN "counterpartyName" TEXT;
ALTER TABLE "import_row" ADD COLUMN "counterpartyId" UUID;
ALTER TABLE "import_row" ADD CONSTRAINT ir_counterparty_fk FOREIGN KEY ("tenantId","counterpartyId") REFERENCES "counterparty"("tenantId","id");

-- RLS
ALTER TABLE "counterparty" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "counterparty" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
ALTER TABLE "import_template" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "import_template" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "counterparty" TO finans_app;
    REVOKE DELETE ON "counterparty" FROM finans_app; -- cari silinmez, pasife alınır
    GRANT SELECT, INSERT, UPDATE, DELETE ON "import_template" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "counterparty", "import_template" TO finans_backup;
  END IF;
END $$;
