-- Yönetilen gider kalemleri ve masraf kartları (düzenli giderler). Elle yazıldı.

CREATE TYPE "ExpenseKind" AS ENUM ('OPEX', 'COGS');
CREATE TYPE "AmountMode" AS ENUM ('FIXED', 'ESTIMATED');

CREATE TABLE "expense_category" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "kind" "ExpenseKind" NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expense_category_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "expense_category_tenantId_id_key" ON "expense_category"("tenantId", "id");
CREATE UNIQUE INDEX "expense_category_tenant_name_uq" ON "expense_category"("tenantId", lower(btrim("name")));
ALTER TABLE "expense_category" ADD CONSTRAINT ec_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");
ALTER TABLE "expense_category" ADD CONSTRAINT ec_name_len CHECK (length(btrim("name")) BETWEEN 2 AND 60);

CREATE TABLE "recurring_expense" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID,
  "allocation" TEXT,
  "activityId" UUID,
  "categoryId" UUID NOT NULL,
  "counterpartyId" UUID,
  "name" TEXT NOT NULL,
  "intervalMonths" INTEGER NOT NULL DEFAULT 1,
  "dueDay" INTEGER NOT NULL,
  "amountMode" "AmountMode" NOT NULL,
  "amount" DECIMAL(18,2),
  "startMonth" TEXT NOT NULL,
  "endMonth" TEXT,
  "note" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recurring_expense_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "recurring_expense_tenantId_id_key" ON "recurring_expense"("tenantId", "id");
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id");
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_activity_fk FOREIGN KEY ("tenantId","activityId") REFERENCES "activity"("tenantId","id");
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_category_fk FOREIGN KEY ("tenantId","categoryId") REFERENCES "expense_category"("tenantId","id");
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_counterparty_fk FOREIGN KEY ("tenantId","counterpartyId") REFERENCES "counterparty"("tenantId","id");
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_interval CHECK ("intervalMonths" IN (1, 2, 3, 6, 12));
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_due_day CHECK ("dueDay" BETWEEN 1 AND 28);
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_months CHECK ("startMonth" ~ '^\d{4}-(0[1-9]|1[0-2])$' AND ("endMonth" IS NULL OR ("endMonth" ~ '^\d{4}-(0[1-9]|1[0-2])$' AND "endMonth" >= "startMonth")));
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_amount CHECK (("amountMode" = 'FIXED' AND "amount" > 0) OR ("amountMode" = 'ESTIMATED' AND ("amount" IS NULL OR "amount" > 0)));
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_allocation CHECK (("branchId" IS NOT NULL AND "allocation" IS NULL) OR ("branchId" IS NULL AND "allocation" IN ('CENTER','UNALLOCATED')));

ALTER TABLE "journal" ADD COLUMN "recurringExpenseId" UUID;
ALTER TABLE "journal" ADD COLUMN "recurringPeriod" TEXT;
ALTER TABLE "journal" ADD CONSTRAINT j_recurring_fk FOREIGN KEY ("tenantId","recurringExpenseId") REFERENCES "recurring_expense"("tenantId","id");
ALTER TABLE "journal" ADD CONSTRAINT j_recurring_period CHECK (("recurringExpenseId" IS NULL) = ("recurringPeriod" IS NULL));
-- Bir kartın bir dönemi için yalnız bir geçerli (ters çevrilmemiş) kayıt
CREATE UNIQUE INDEX "journal_recurring_period_uq" ON "journal"("tenantId", "recurringExpenseId", "recurringPeriod")
  WHERE "recurringExpenseId" IS NOT NULL AND "reversedById" IS NULL AND "reversalOfId" IS NULL;

ALTER TABLE "expense_category" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "expense_category" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
ALTER TABLE "recurring_expense" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "recurring_expense" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "expense_category", "recurring_expense" TO finans_app;
    REVOKE DELETE ON "expense_category", "recurring_expense" FROM finans_app; -- silinmez, pasife alınır
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "expense_category", "recurring_expense" TO finans_backup;
  END IF;
END $$;

-- Mevcut müşterilere standart kalem listesi + defterde kullanılmış kalemler (geçmiş korunur)
INSERT INTO "expense_category" ("id", "tenantId", "name", "kind")
SELECT gen_random_uuid(), t.id, v.name, v.kind::"ExpenseKind"
FROM "tenant" t CROSS JOIN (VALUES
  ('Elektrik','OPEX'),('Su','OPEX'),('Doğalgaz','OPEX'),('İşyeri kirası (ödenen)','OPEX'),('İnternet ve telefon','OPEX'),
  ('Temizlik','OPEX'),('Bakım ve onarım','OPEX'),('Muhasebe ve danışmanlık','OPEX'),('Kırtasiye','OPEX'),('Pazarlama','OPEX'),
  ('Sigorta','OPEX'),('Vergi, harç ve aidat','OPEX'),('POS komisyonu','OPEX'),('Personel maaşı','OPEX'),('Diğer gider','OPEX'),
  ('Kafe malzeme maliyeti','COGS'),('Satılan ürün maliyeti','COGS')
) AS v(name, kind)
ON CONFLICT DO NOTHING;
INSERT INTO "expense_category" ("id", "tenantId", "name", "kind")
SELECT gen_random_uuid(), x."tenantId", x.category, x.kind::text::"ExpenseKind"
FROM (SELECT DISTINCT ON ("tenantId", lower(btrim(category))) "tenantId", category, kind
      FROM "journal_line" WHERE kind IN ('OPEX','COGS') AND category IS NOT NULL AND length(btrim(category)) BETWEEN 2 AND 60) x
ON CONFLICT DO NOTHING;
