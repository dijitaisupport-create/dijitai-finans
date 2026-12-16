-- Paket 05 yayın öncesi finansal kontroller (ekleyici).
-- 1) Fiziksel sayım kaydı: kasa sayıldığı anda değiştirilemez bir satır olarak saklanır (UPDATE/DELETE tetikleyiciyle engellenir).
-- 2) Kasa sayım farkı yetkili onayına kadar deftere yazılmaz (cash_count.diffStatus).
-- 3) Şube masraflarında kendiliğinden onay müşteri genelinde kapatılabilir; varsayılan kapalı.
CREATE TABLE "physical_count" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "moneyAccountId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID,
  "shiftId" UUID,
  "handoverId" UUID,
  "businessDate" DATE NOT NULL,
  "kind" TEXT NOT NULL,
  "counted" DECIMAL(18,2) NOT NULL,
  "countedById" UUID NOT NULL,
  "countedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "physical_count_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pc_kind CHECK ("kind" IN ('OPEN', 'CLOSE', 'HANDOVER', 'RECEIVE', 'CENTER')),
  CONSTRAINT pc_counted CHECK ("counted" >= 0)
);
CREATE UNIQUE INDEX "physical_count_tenantId_id_key" ON "physical_count"("tenantId", "id");
CREATE INDEX "physical_count_shift_idx" ON "physical_count"("tenantId", "shiftId");
CREATE INDEX "physical_count_account_date_idx" ON "physical_count"("tenantId", "moneyAccountId", "businessDate");
ALTER TABLE "physical_count" ADD CONSTRAINT pc_account_fk FOREIGN KEY ("tenantId", "moneyAccountId") REFERENCES "money_account"("tenantId", "id");
ALTER TABLE "physical_count" ADD CONSTRAINT pc_shift_fk FOREIGN KEY ("tenantId", "shiftId") REFERENCES "shift"("tenantId", "id");
ALTER TABLE "physical_count" ADD CONSTRAINT pc_user_fk FOREIGN KEY ("tenantId", "countedById") REFERENCES "app_user"("tenantId", "id");

CREATE OR REPLACE FUNCTION finans_physical_count_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Fiziksel sayım kaydı değiştirilemez veya silinemez' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER physical_count_immutable BEFORE UPDATE OR DELETE ON "physical_count" FOR EACH ROW EXECUTE FUNCTION finans_physical_count_immutable();

-- Kasa sayımı: fark durumu. LEGACY = eski sürümün anında deftere yazdığı fark (eski kod bu sütunu bilmez; varsayılan onu korur).
ALTER TABLE "cash_count" ADD COLUMN "diffStatus" TEXT NOT NULL DEFAULT 'LEGACY';
ALTER TABLE "cash_count" ADD COLUMN "physicalCountId" UUID;
ALTER TABLE "cash_count" ADD COLUMN "decidedById" UUID;
ALTER TABLE "cash_count" ADD COLUMN "decidedAt" TIMESTAMP(3);
ALTER TABLE "cash_count" ADD COLUMN "decisionNote" TEXT;
UPDATE "cash_count" SET "diffStatus" = 'NONE' WHERE "difference" = 0 AND "journalId" IS NULL;
ALTER TABLE "cash_count" ADD CONSTRAINT cc_diff_status CHECK ("diffStatus" IN ('NONE', 'PENDING', 'APPROVED', 'DISMISSED', 'LEGACY'));
ALTER TABLE "cash_count" ADD CONSTRAINT cc_pending_no_journal CHECK ("diffStatus" NOT IN ('PENDING', 'DISMISSED', 'NONE') OR "journalId" IS NULL);

-- Sayılan, beklenen, fark, kasa ve tarih kayıttan sonra değiştirilemez; sayım satırı silinemez
CREATE OR REPLACE FUNCTION finans_cash_count_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kasa sayımı silinemez' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."counted" <> OLD."counted" OR NEW."expected" <> OLD."expected" OR NEW."difference" <> OLD."difference"
     OR NEW."date" <> OLD."date" OR NEW."moneyAccountId" <> OLD."moneyAccountId"
     OR NEW."physicalCountId" IS DISTINCT FROM OLD."physicalCountId" AND OLD."physicalCountId" IS NOT NULL THEN
    RAISE EXCEPTION 'Kasa sayımı kaydedildikten sonra değiştirilemez' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_count_immutable BEFORE UPDATE OR DELETE ON "cash_count" FOR EACH ROW EXECUTE FUNCTION finans_cash_count_immutable();

ALTER TABLE "control_setting" ADD COLUMN "branchAutoApprove" BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  ALTER TABLE "physical_count" ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON "physical_count" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT ON "physical_count" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "physical_count" TO finans_backup;
  END IF;
END $$;
