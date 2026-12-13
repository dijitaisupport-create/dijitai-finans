-- Banka/kasa aktarımında satır bazında tür: tahsilat, satış, borç ödemesi, gider (+ kalem) veya aktarma (SKIP:
-- ödeme başka ekrandan girildi, iki kez düşmesin). Elle yazıldı.
-- postSource: SUGGESTED (açıklamaya göre öneri) veya USER (kullanıcı seçti). Boşsa aktarımın genel ayarı kullanılır.
ALTER TABLE "import_row" ADD COLUMN "postAs" TEXT, ADD COLUMN "postCategory" TEXT, ADD COLUMN "postReason" TEXT, ADD COLUMN "postSource" TEXT;
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_as CHECK ("postAs" IS NULL OR "postAs" IN ('COLLECTION', 'SALE', 'PAYABLE_PAYMENT', 'EXPENSE', 'SKIP'));
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_source CHECK ("postSource" IS NULL OR "postSource" IN ('SUGGESTED', 'USER'));
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_category CHECK (("postAs" = 'EXPENSE') = ("postCategory" IS NOT NULL) OR "postAs" IS NULL);

-- Banka masrafı ve komisyonlar için standart kalem (mevcut müşterilere de eklenir)
INSERT INTO "expense_category" ("id", "tenantId", "name", "kind")
SELECT gen_random_uuid(), t.id, 'Banka masrafı ve komisyon', 'OPEX'::"ExpenseKind" FROM "tenant" t
ON CONFLICT DO NOTHING;
