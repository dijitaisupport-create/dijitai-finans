-- Grup içi eşleştirme: kullanıcının "eşleşme değil" dediği aday çiftler tekrar önerilmez. Defter kaydı üretmez. Elle yazıldı.
CREATE TABLE "interco_dismissal" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "outJournalId" UUID NOT NULL,
  "inJournalId" UUID NOT NULL,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "interco_dismissal_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "interco_dismissal_key" ON "interco_dismissal"("tenantId", "outJournalId", "inJournalId");
ALTER TABLE "interco_dismissal" ADD CONSTRAINT interco_dismissal_out_fk FOREIGN KEY ("tenantId","outJournalId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "interco_dismissal" ADD CONSTRAINT interco_dismissal_in_fk FOREIGN KEY ("tenantId","inJournalId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "interco_dismissal" ADD CONSTRAINT interco_dismissal_distinct CHECK ("outJournalId" <> "inJournalId");

ALTER TABLE "interco_dismissal" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "interco_dismissal" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT ON "interco_dismissal" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "interco_dismissal" TO finans_backup;
  END IF;
END $$;
