-- Gider başlıkları (SGK, vergi, tadilat/temizlik, komisyon), maaşın resmi/elden kısmı ve SGK maliyeti, e-Fatura irsaliyesi. Elle yazıldı.

-- 1) Gider kaleminin başlığı: yeni başlıklar
ALTER TABLE "expense_category" DROP CONSTRAINT IF EXISTS ec_cash_group;
ALTER TABLE "expense_category" ADD CONSTRAINT ec_cash_group CHECK ("cashGroup" IN ('BILL', 'RENT', 'PAYROLL', 'SGK', 'TAX', 'MAINT', 'FEES', 'SUPPLY', 'OTHER'));
-- Yalnız otomatik atanmış (OTHER/PAYROLL) kalemler ada göre yeni başlığa taşınır; kullanıcının seçtiği başka başlıklar korunur
UPDATE "expense_category" SET "cashGroup" = CASE
  WHEN lower("name") ~ '(sgk|sigorta primi|prim borcu)' THEN 'SGK'
  WHEN lower("name") ~ '(maaş|bordro|ücret)' THEN 'PAYROLL'
  WHEN lower("name") ~ '(komisyon|banka masraf)' THEN 'FEES'
  WHEN lower("name") ~ '(vergi|harç|harc|aidat|stopaj|damga)' THEN 'TAX'
  WHEN lower("name") ~ '(tadilat|bakım|bakim|onarım|onarim|temizlik|tamir)' THEN 'MAINT'
  ELSE "cashGroup" END
WHERE "kind" = 'OPEX' AND "cashGroup" IN ('OTHER', 'PAYROLL');

INSERT INTO "expense_category" ("id", "tenantId", "name", "kind", "cashGroup")
SELECT gen_random_uuid(), t.id, v.name, 'OPEX', v.grp
FROM "tenant" t CROSS JOIN (VALUES ('SGK işveren primi', 'SGK'), ('Tadilat', 'MAINT')) AS v(name, grp)
ON CONFLICT DO NOTHING;

-- 2) Personel: maaşın resmi (bordrolu, genelde bankadan) kısmı ve aylık SGK işveren maliyeti (bordrodan elle girilir; mevzuat hesabı yapılmaz)
ALTER TABLE "employee" ADD COLUMN "officialSalary" DECIMAL(18,2);
ALTER TABLE "employee" ADD COLUMN "sgkMonthly" DECIMAL(18,2);
ALTER TABLE "employee" ADD CONSTRAINT emp_official_le_salary CHECK ("officialSalary" IS NULL OR ("officialSalary" >= 0 AND "officialSalary" <= "monthlySalary"));
ALTER TABLE "employee" ADD CONSTRAINT emp_sgk_nonneg CHECK ("sgkMonthly" IS NULL OR "sgkMonthly" >= 0);

-- 3) e-Fatura: irsaliye numarası ve tarihi (UBL'den okunur veya onayda girilir)
ALTER TABLE "e_invoice" ADD COLUMN "waybillNo" TEXT;
ALTER TABLE "e_invoice" ADD COLUMN "waybillDate" DATE;
ALTER TABLE "e_invoice" ADD CONSTRAINT ei_waybill_len CHECK ("waybillNo" IS NULL OR length(btrim("waybillNo")) BETWEEN 1 AND 60);
