-- Personel maaşının elden ödenen kısmı ve aylık işveren SGK maliyeti (elle girilir; oran hesaplanmaz)
ALTER TABLE "employee" ADD COLUMN "cashSalary" DECIMAL(18,2) NOT NULL DEFAULT 0;
ALTER TABLE "employee" ADD COLUMN "sgkMonthly" DECIMAL(18,2);
ALTER TABLE "employee" ADD CONSTRAINT employee_cash_salary_chk CHECK ("cashSalary" >= 0 AND "cashSalary" <= "monthlySalary");
ALTER TABLE "employee" ADD CONSTRAINT employee_sgk_chk CHECK ("sgkMonthly" IS NULL OR "sgkMonthly" >= 0);
