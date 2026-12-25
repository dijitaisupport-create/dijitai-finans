-- Dijitai Pass sözleşmesi v2: personelin şube başına Adisyon rolü. Ekleyici; mevcut veri değişmez.
-- "role" NULL = o şubede Adisyon'a giremez. Satır silinmez: rolü kaldırılan kişi listede NULL rolle görünmeye devam eder,
-- böylece Adisyon boş liste ile karıştırmadan erişimi kapatır.
CREATE TABLE "employee_adisyon_role" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "role" TEXT,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_adisyon_role_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ear_employee_branch_key" UNIQUE ("tenantId", "employeeId", "branchId"),
  CONSTRAINT ear_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT ear_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT ear_user_fk FOREIGN KEY ("tenantId", "updatedById") REFERENCES "app_user"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT ear_role CHECK ("role" IS NULL OR "role" IN ('mudur', 'kasiyer', 'garson'))
);
CREATE INDEX "ear_branch_idx" ON "employee_adisyon_role" ("tenantId", "branchId");

ALTER TABLE "employee_adisyon_role" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "employee_adisyon_role" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "employee_adisyon_role" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "employee_adisyon_role" TO finans_backup;
  END IF;
END $$;
