-- Paket 05/8: kullanıcı bildirim tercihleri (ekleyici). Uygulama içi bildirim her zaman açıktır; tercih yalnız
-- e-posta ve telefon kanallarını ve dışarı gönderilecek türleri sınırlar.
CREATE TABLE "notification_preference" (
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "email" BOOLEAN NOT NULL DEFAULT true,
  "push" BOOLEAN NOT NULL DEFAULT true,
  "mutedKinds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_preference_pkey" PRIMARY KEY ("tenantId", "userId")
);
ALTER TABLE "notification_preference" ADD CONSTRAINT np_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "notification_preference" ADD CONSTRAINT np_kinds CHECK ("mutedKinds" <@ ARRAY['DUE_REMINDER', 'OVERDUE', 'ESCALATION', 'EXPECTED_INVOICE', 'DIGEST']::TEXT[]);

DO $$
BEGIN
  ALTER TABLE "notification_preference" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON "notification_preference" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "notification_preference" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "notification_preference" TO finans_backup;
  END IF;
END $$;
