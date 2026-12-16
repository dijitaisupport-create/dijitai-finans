-- Müşteri bazında kontrol ayarları: fatura fiyat analizi eşikleri ve bildirim zamanlaması. Yönetici değiştirir; değişiklik denetim kaydına yazılır. Elle yazıldı.
CREATE TABLE "control_setting" (
  "tenantId" UUID NOT NULL,
  "unitPricePct" DECIMAL(6,2) NOT NULL DEFAULT 15,
  "totalPct" DECIMAL(6,2) NOT NULL DEFAULT 30,
  "estimatePct" DECIMAL(6,2) NOT NULL DEFAULT 20,
  "minEffect" DECIMAL(18,2) NOT NULL DEFAULT 100,
  "digestHour" INTEGER NOT NULL DEFAULT 9,
  "reminderDays" TEXT NOT NULL DEFAULT '7,3,1,0',
  "escalateDays" INTEGER NOT NULL DEFAULT 3,
  "emailEnabled" BOOLEAN NOT NULL DEFAULT false,
  "pushEnabled" BOOLEAN NOT NULL DEFAULT false,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "control_setting_pkey" PRIMARY KEY ("tenantId")
);
ALTER TABLE "control_setting" ADD CONSTRAINT cs_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");
ALTER TABLE "control_setting" ADD CONSTRAINT cs_pct CHECK ("unitPricePct" BETWEEN 1 AND 500 AND "totalPct" BETWEEN 1 AND 500 AND "estimatePct" BETWEEN 1 AND 500 AND "minEffect" >= 0);
ALTER TABLE "control_setting" ADD CONSTRAINT cs_hour CHECK ("digestHour" BETWEEN 0 AND 23 AND "escalateDays" BETWEEN 1 AND 30);
ALTER TABLE "control_setting" ADD CONSTRAINT cs_days CHECK ("reminderDays" ~ '^\d{1,2}(,\d{1,2}){0,5}$');

ALTER TABLE "control_setting" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "control_setting" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "control_setting" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "control_setting" TO finans_backup;
  END IF;
END $$;
