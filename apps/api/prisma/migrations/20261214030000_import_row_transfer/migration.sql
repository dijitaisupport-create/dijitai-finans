-- Aktarım satırı türüne "kendi hesabına transfer" (TRANSFER) eklenir: karşı hesap postAccountId. Elle yazıldı.
ALTER TABLE "import_row" ADD COLUMN "postAccountId" UUID;
ALTER TABLE "import_row" ADD CONSTRAINT ir_post_account_fk FOREIGN KEY ("tenantId","postAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "import_row" DROP CONSTRAINT import_row_post_as;
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_as CHECK ("postAs" IS NULL OR "postAs" IN ('COLLECTION', 'SALE', 'PAYABLE_PAYMENT', 'EXPENSE', 'TRANSFER', 'SKIP'));
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_account CHECK (("postAs" = 'TRANSFER') = ("postAccountId" IS NOT NULL) OR ("postAs" IS NULL AND "postAccountId" IS NULL));
