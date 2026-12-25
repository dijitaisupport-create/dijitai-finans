-- Firma kartı resmî bilgileri: tam vergi numarası (yalnız tüzel kişi VKN), vergi dairesi, adres ve e-posta.
-- Yalnız ekleyici; sütunlar boş bırakılabilir, mevcut hukuki eşleme kayıtları ve hakları değişmez.
ALTER TABLE "legal_entity_mapping"
  ADD COLUMN "taxId" TEXT,
  ADD COLUMN "taxOffice" TEXT,
  ADD COLUMN "address" TEXT,
  ADD COLUMN "email" TEXT;
ALTER TABLE "legal_entity_mapping" ADD CONSTRAINT lem_tax_id_format CHECK ("taxId" IS NULL OR "taxId" ~ '^[0-9]{10}$');
