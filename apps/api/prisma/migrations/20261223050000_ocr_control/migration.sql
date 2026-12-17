-- Paket 09.14: kurulum geneli belge okuma denetimi (müşteri verisi içermez; tek satır).
--  * Kira (lease): tüm kullanıcılar, API süreçleri ve ayrı okuma servisi genelinde aynı anda en çok BİR okuma.
--    Süreç çökerse kira süresi (leaseUntil) dolunca başkası alır.
--  * Acil durdurma (stopped): yeniden başlatma gerektirmeden tüm okumaları durdurur; kuyruktaki işler beklemede kalır.
-- Ekleyici; eski sürüm bu tabloyu kullanmaz.
CREATE TABLE "ocr_control" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "leaseHolder" TEXT,
  "leaseUntil" TIMESTAMP(3),
  "stopped" BOOLEAN NOT NULL DEFAULT false,
  "stoppedReason" TEXT,
  "stoppedAt" TIMESTAMP(3),
  "stoppedBy" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ocr_control_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ocr_control_single CHECK ("id" = 1),
  CONSTRAINT ocr_control_reason CHECK ("stoppedReason" IS NULL OR char_length("stoppedReason") <= 300)
);
INSERT INTO "ocr_control" ("id") VALUES (1);
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN GRANT SELECT, UPDATE ON "ocr_control" TO finans_app; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN GRANT SELECT ON "ocr_control" TO finans_backup; END IF;
END $$;
