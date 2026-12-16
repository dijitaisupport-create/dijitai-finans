-- Bildirim merkezi: uygulama içi bildirimler, kanal teslim kayıtları (e-posta, telefon), telefon aboneliği ve
-- günlük çalışma kaydı. Mükerrer bildirim (müşteri, kullanıcı, tekil anahtar) ile engellenir. Elle yazıldı.
CREATE TABLE "notification" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "dedupKey" TEXT NOT NULL,
  "refKey" TEXT,
  "severity" TEXT NOT NULL DEFAULT 'info',
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "href" TEXT,
  "businessId" UUID,
  "amount" DECIMAL(18,2),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "notification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT notification_kind CHECK ("kind" IN ('DUE_REMINDER','OVERDUE','ESCALATION','EXPECTED_INVOICE','DIGEST','TEST')),
  CONSTRAINT notification_sev CHECK ("severity" IN ('info','warning','critical'))
);
CREATE UNIQUE INDEX notification_tenant_id_uq ON "notification" ("tenantId", "id");
CREATE UNIQUE INDEX notification_dedup_uq ON "notification" ("tenantId", "userId", "dedupKey");
CREATE INDEX notification_user_idx ON "notification" ("tenantId", "userId", "createdAt" DESC);
CREATE INDEX notification_ref_idx ON "notification" ("tenantId", "refKey") WHERE "resolvedAt" IS NULL;
ALTER TABLE "notification" ADD CONSTRAINT notification_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "notification" ADD CONSTRAINT notification_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");

CREATE TABLE "notification_delivery" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "notificationId" UUID NOT NULL,
  "channel" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_delivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT nd_channel CHECK ("channel" IN ('IN_APP','EMAIL','PUSH')),
  CONSTRAINT nd_status CHECK ("status" IN ('PENDING','SENT','FAILED','SKIPPED')),
  CONSTRAINT nd_attempts CHECK ("attempts" BETWEEN 0 AND 20)
);
CREATE UNIQUE INDEX nd_once_uq ON "notification_delivery" ("notificationId", "channel");
CREATE INDEX nd_pending_idx ON "notification_delivery" ("status", "nextAttemptAt") WHERE "status" = 'PENDING';
ALTER TABLE "notification_delivery" ADD CONSTRAINT nd_notification_fk FOREIGN KEY ("tenantId", "notificationId") REFERENCES "notification"("tenantId", "id");

CREATE TABLE "push_subscription" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "endpoint" TEXT NOT NULL,
  "p256dh" TEXT NOT NULL,
  "auth" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "push_subscription_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ps_https CHECK ("endpoint" LIKE 'https://%')
);
CREATE UNIQUE INDEX ps_endpoint_uq ON "push_subscription" ("tenantId", "endpoint");
ALTER TABLE "push_subscription" ADD CONSTRAINT ps_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");

-- Günlük kontrol ve yönetici özeti için çalışma kaydı: aynı gün aynı iş iki kez çalışmaz
CREATE TABLE "notification_run" (
  "tenantId" UUID NOT NULL,
  "job" TEXT NOT NULL,
  "runDate" DATE NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "created" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  CONSTRAINT "notification_run_pkey" PRIMARY KEY ("tenantId", "job", "runDate"),
  CONSTRAINT nr_job CHECK ("job" IN ('DAILY','DIGEST'))
);
ALTER TABLE "notification_run" ADD CONSTRAINT nr_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");

ALTER TABLE "notification" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_delivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "push_subscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_run" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "notification" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "notification_delivery" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "push_subscription" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "notification_run" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

-- Zamanlayıcı müşteri bağlamı olmadan yalnız müşteri kimliklerini görebilir; her müşteri kendi bağlamında işlenir.
CREATE OR REPLACE FUNCTION notify_tenant_ids()
RETURNS TABLE (id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id FROM "tenant" t ORDER BY t."createdAt"
$$;
REVOKE ALL ON FUNCTION notify_tenant_ids() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "notification", "notification_delivery", "notification_run" TO finans_app;
    GRANT SELECT, INSERT, DELETE ON "push_subscription" TO finans_app;
    GRANT EXECUTE ON FUNCTION notify_tenant_ids() TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "notification", "notification_delivery", "push_subscription", "notification_run" TO finans_backup;
  END IF;
END $$;
