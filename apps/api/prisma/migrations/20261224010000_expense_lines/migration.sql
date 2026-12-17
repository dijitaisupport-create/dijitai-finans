-- Paket 09.7: şube masrafının ürün satırları (kalıcı), çok kategorili dağılım ve masraf kartı bağlantısı. Ekleyici:
-- mevcut masraflar satırsız kalır (tek başlık, eski davranış). Kasa/ödeme tek defter satırıdır; satırlar yalnız gider
-- dağılımını ve ürün bilgisini taşır.
CREATE TABLE "branch_expense_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "expenseId" UUID NOT NULL,
  "sortOrder" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "quantity" DECIMAL(18,3),
  "unit" TEXT,
  "unitPrice" DECIMAL(18,2),
  "discount" DECIMAL(18,2),
  "vatRate" INTEGER,
  "total" DECIMAL(18,2) NOT NULL,
  "categoryId" UUID NOT NULL,
  "stockItemId" UUID,
  CONSTRAINT "branch_expense_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT bel_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT bel_order UNIQUE ("tenantId", "expenseId", "sortOrder"),
  CONSTRAINT bel_amounts CHECK ("total" > 0 AND ("discount" IS NULL OR ("discount" >= 0 AND "discount" < "total")) AND ("quantity" IS NULL OR "quantity" > 0) AND ("unitPrice" IS NULL OR "unitPrice" >= 0) AND ("vatRate" IS NULL OR "vatRate" BETWEEN 0 AND 30)),
  CONSTRAINT bel_name CHECK (length(btrim("name")) BETWEEN 1 AND 120)
);
ALTER TABLE "branch_expense_line" ADD CONSTRAINT bel_expense_fk FOREIGN KEY ("tenantId", "expenseId") REFERENCES "branch_expense"("tenantId", "id") ON DELETE CASCADE;
ALTER TABLE "branch_expense_line" ADD CONSTRAINT bel_category_fk FOREIGN KEY ("tenantId", "categoryId") REFERENCES "expense_category"("tenantId", "id");
ALTER TABLE "branch_expense_line" ADD CONSTRAINT bel_stock_fk FOREIGN KEY ("tenantId", "stockItemId") REFERENCES "stock_item"("tenantId", "id");
CREATE INDEX bel_expense_idx ON "branch_expense_line"("tenantId", "expenseId");
ALTER TABLE "branch_expense_line" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "branch_expense_line" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

-- Masraf kartı (düzenli gider) eşleşmesi: onayda deftere kartın dönemi olarak yazılır (kart + dönem için tek kayıt kuralı geçerli)
ALTER TABLE "branch_expense" ADD COLUMN "recurringExpenseId" UUID;
ALTER TABLE "branch_expense" ADD COLUMN "recurringPeriod" TEXT;
ALTER TABLE "branch_expense" ADD CONSTRAINT be_recurring_fk FOREIGN KEY ("tenantId", "recurringExpenseId") REFERENCES "recurring_expense"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_recurring_period CHECK (("recurringExpenseId" IS NULL) = ("recurringPeriod" IS NULL) AND ("recurringPeriod" IS NULL OR "recurringPeriod" ~ '^\d{4}-(0[1-9]|1[0-2])$'));
-- Aynı kart + dönem için bekleyen/onaylı ikinci şube masrafı açılamaz (mükerrer masraf kartı kaydı engeli)
CREATE UNIQUE INDEX be_recurring_once ON "branch_expense"("tenantId", "recurringExpenseId", "recurringPeriod") WHERE "recurringExpenseId" IS NOT NULL AND status IN ('PENDING', 'APPROVED');

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT SELECT, INSERT, DELETE ON "branch_expense_line" TO finans_app; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN GRANT SELECT ON "branch_expense_line" TO finans_backup; END IF;
END $$;
