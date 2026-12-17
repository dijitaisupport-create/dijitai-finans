-- Paket 09.5: Belge Okuma ve OCR Test Merkezi karşılaştırma sonuçları. Belge, görüntü, okunan metin veya alan DEĞERLERİ
-- saklanmaz; yalnız belge türü, yöntem, süre, bellek ve alan bazında doğru/yanlış/okunamadı bilgisi. Ekleyici.
CREATE TABLE "ocr_test_run" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "docKind" TEXT NOT NULL,
  "sourceKind" TEXT NOT NULL,
  "method" TEXT,
  "durationMs" INTEGER,
  "peakRssMb" INTEGER,
  "fieldsChecked" INTEGER NOT NULL,
  "fieldsCorrect" INTEGER NOT NULL,
  "fields" JSONB NOT NULL DEFAULT '{}',
  CONSTRAINT "ocr_test_run_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ocr_test_run_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT ocr_test_run_counts CHECK ("fieldsChecked" >= 0 AND "fieldsCorrect" >= 0 AND "fieldsCorrect" <= "fieldsChecked"),
  CONSTRAINT ocr_test_run_kind CHECK ("docKind" IN ('FIS','FATURA','IRSALIYE','Z_RAPORU','POS_SLIP','DEKONT','DIGER') AND "sourceKind" IN ('image','heic','pdf'))
);
CREATE INDEX ocr_test_run_tenant_idx ON "ocr_test_run"("tenantId", "createdAt");
ALTER TABLE "ocr_test_run" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ocr_test_run" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT SELECT, INSERT, DELETE ON "ocr_test_run" TO finans_app; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN GRANT SELECT ON "ocr_test_run" TO finans_backup; END IF;
END $$;
