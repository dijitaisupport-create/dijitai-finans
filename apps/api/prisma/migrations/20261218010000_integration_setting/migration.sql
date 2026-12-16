-- Paket 04: e-posta (SMTP), telefon bildirimi (VAPID) ve belge okuma (OCR) bağlantı ayarları.
-- Gizli değerler (SMTP parolası, VAPID özel anahtarı) uygulamada AES-256-GCM ile şifrelenerek saklanır; düz metin tutulmaz.
CREATE TABLE "integration_setting" (
  "tenantId" UUID NOT NULL,
  "smtpHost" TEXT,
  "smtpPort" INTEGER,
  "smtpSecure" BOOLEAN NOT NULL DEFAULT true,
  "smtpUser" TEXT,
  "smtpPasswordEnc" TEXT,
  "mailFrom" TEXT,
  "vapidPublicKey" TEXT,
  "vapidPrivateKeyEnc" TEXT,
  "vapidSubject" TEXT,
  "deliveryEnabled" BOOLEAN NOT NULL DEFAULT false,
  "ocrProvider" TEXT NOT NULL DEFAULT 'none',
  "ocrUnitCost" DECIMAL(12,4) NOT NULL DEFAULT 0,
  "ocrMonthlyLimit" INTEGER,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "integration_setting_pkey" PRIMARY KEY ("tenantId")
);
ALTER TABLE "integration_setting" ADD CONSTRAINT is_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");
ALTER TABLE "integration_setting" ADD CONSTRAINT is_port CHECK ("smtpPort" IS NULL OR "smtpPort" BETWEEN 1 AND 65535);
ALTER TABLE "integration_setting" ADD CONSTRAINT is_enc CHECK (("smtpPasswordEnc" IS NULL OR "smtpPasswordEnc" LIKE 'v1:%') AND ("vapidPrivateKeyEnc" IS NULL OR "vapidPrivateKeyEnc" LIKE 'v1:%'));
ALTER TABLE "integration_setting" ADD CONSTRAINT is_ocr CHECK ("ocrProvider" IN ('none', 'local') AND "ocrUnitCost" >= 0 AND ("ocrMonthlyLimit" IS NULL OR "ocrMonthlyLimit" >= 0));

ALTER TABLE "integration_setting" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "integration_setting" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "integration_setting" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "integration_setting" TO finans_backup;
  END IF;
END $$;

-- Belge okuma (OCR) işleri: kuyruk, deneme sayısı, süre, sayfa ve maliyet kaydı (kullanım takibi)
CREATE TABLE "ocr_job" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "provider" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "pages" INTEGER NOT NULL DEFAULT 0,
  "durationMs" INTEGER,
  "cost" DECIMAL(12,4) NOT NULL DEFAULT 0,
  "text" TEXT,
  "error" TEXT,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "ocr_job_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX ocr_job_tenant_id_uq ON "ocr_job" ("tenantId", "id");
CREATE UNIQUE INDEX ocr_job_document_uq ON "ocr_job" ("tenantId", "documentId");
CREATE INDEX ocr_job_queue_idx ON "ocr_job" ("status", "nextAttemptAt");
CREATE INDEX ocr_job_month_idx ON "ocr_job" ("tenantId", "createdAt");
ALTER TABLE "ocr_job" ADD CONSTRAINT ocr_job_document_fk FOREIGN KEY ("tenantId", "documentId") REFERENCES "document"("tenantId", "id");
ALTER TABLE "ocr_job" ADD CONSTRAINT ocr_job_status CHECK ("status" IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'SKIPPED') AND "attempts" >= 0 AND "pages" >= 0 AND "cost" >= 0);
ALTER TABLE "ocr_job" ADD CONSTRAINT ocr_job_text_len CHECK ("text" IS NULL OR char_length("text") <= 20000);
ALTER TABLE "ocr_job" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ocr_job" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "ocr_job" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "ocr_job" TO finans_backup;
  END IF;
END $$;
