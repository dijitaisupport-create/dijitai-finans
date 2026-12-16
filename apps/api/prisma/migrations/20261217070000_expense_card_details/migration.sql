-- Gider kaleminde alt kalem (tek seviye): alt kalem başlığını üst kalemden alır
ALTER TABLE "expense_category" ADD COLUMN "parentId" UUID;
ALTER TABLE "expense_category" ADD CONSTRAINT ec_parent_fk FOREIGN KEY ("tenantId","parentId") REFERENCES "expense_category"("tenantId","id");
ALTER TABLE "expense_category" ADD CONSTRAINT ec_parent_not_self CHECK ("parentId" IS NULL OR "parentId" <> "id");

-- Masraf kartı: tür (genel/abonelik/sözleşme), sözleşme bilgisi, sorumlu, beklenen fatura günü, varsayılan ödeme hesabı
ALTER TABLE "recurring_expense" ADD COLUMN "cardKind" TEXT NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_card_kind CHECK ("cardKind" IN ('GENERAL', 'SUBSCRIPTION', 'CONTRACT'));
ALTER TABLE "recurring_expense" ADD COLUMN "contractNo" TEXT;
ALTER TABLE "recurring_expense" ADD COLUMN "contractEnd" DATE;
ALTER TABLE "recurring_expense" ADD COLUMN "responsible" TEXT;
ALTER TABLE "recurring_expense" ADD COLUMN "invoiceDay" INTEGER;
ALTER TABLE "recurring_expense" ADD COLUMN "defaultAccountId" UUID;
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_invoice_day CHECK ("invoiceDay" IS NULL OR "invoiceDay" BETWEEN 1 AND 28);
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_text_len CHECK (("contractNo" IS NULL OR char_length("contractNo") <= 60) AND ("responsible" IS NULL OR char_length("responsible") <= 80));
ALTER TABLE "recurring_expense" ADD CONSTRAINT re_default_account_fk FOREIGN KEY ("tenantId","defaultAccountId") REFERENCES "money_account"("tenantId","id");
