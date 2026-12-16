-- Paket 03/8: POS banka geçişi eşleştirmesi. Mevcut veri değişmez; yalnız boş sütunlar eklenir.
-- Bekleyen POS hesabının sözleşmedeki komisyon oranı (yüzde). Bilinmiyorsa NULL; o zaman fark uyarısı üretilmez.
ALTER TABLE "money_account" ADD COLUMN "posCommissionRate" DECIMAL(6,3);
ALTER TABLE "money_account" ADD CONSTRAINT "money_account_pos_rate_chk" CHECK ("posCommissionRate" IS NULL OR ("kind" = 'POS_PENDING' AND "posCommissionRate" >= 0 AND "posCommissionRate" <= 20));
-- Ekstre satırı POS geçişi olarak aktarılacaksa kapanan brüt tutar
ALTER TABLE "import_row" ADD COLUMN "postGross" DECIMAL(18,2);
-- Komisyon farkı toleransı (TL) ve oran bilinmezken önerilecek en yüksek komisyon (yüzde)
ALTER TABLE "control_setting" ADD COLUMN "posTolerance" DECIMAL(18,2) NOT NULL DEFAULT 1;
ALTER TABLE "control_setting" ADD COLUMN "posUnknownMaxPct" DECIMAL(6,2) NOT NULL DEFAULT 5;
-- Satır türüne POS geçişi eklenir: POS hesabı ve brüt tutar birlikte zorunlu
ALTER TABLE "import_row" DROP CONSTRAINT import_row_post_as;
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_as CHECK ("postAs" IS NULL OR "postAs" IN ('COLLECTION', 'SALE', 'PAYABLE_PAYMENT', 'EXPENSE', 'TRANSFER', 'POS_SETTLEMENT', 'SKIP'));
ALTER TABLE "import_row" DROP CONSTRAINT import_row_post_account;
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_account CHECK (("postAs" IN ('TRANSFER', 'POS_SETTLEMENT')) = ("postAccountId" IS NOT NULL) OR ("postAs" IS NULL AND "postAccountId" IS NULL));
ALTER TABLE "import_row" ADD CONSTRAINT import_row_post_gross CHECK (("postAs" = 'POS_SETTLEMENT') = ("postGross" IS NOT NULL) OR ("postAs" IS NULL AND "postGross" IS NULL));
