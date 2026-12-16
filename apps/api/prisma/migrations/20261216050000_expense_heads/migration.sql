-- Masraf başlıkları: SGK ve vergi, POS ve banka komisyonu, tadilat-bakım-temizlik ayrı başlık olur.
ALTER TABLE "expense_category" DROP CONSTRAINT ec_cash_group;
ALTER TABLE "expense_category" ADD CONSTRAINT ec_cash_group CHECK ("cashGroup" IN ('BILL', 'RENT', 'PAYROLL', 'SGK_TAX', 'POS_FEE', 'REPAIR', 'SUPPLY', 'OTHER'));

-- Mevcut kalemler ada göre yeni başlıklara taşınır (yalnız giderler; kullanıcı sonradan değiştirebilir)
UPDATE "expense_category" SET "cashGroup" = 'SGK_TAX'
  WHERE "kind" = 'OPEX' AND "cashGroup" IN ('OTHER', 'PAYROLL') AND lower("name") ~ '(sgk|sigorta primi|vergi|stopaj|muhtasar|kdv|harç|damga)';
UPDATE "expense_category" SET "cashGroup" = 'POS_FEE'
  WHERE "kind" = 'OPEX' AND "cashGroup" = 'OTHER' AND lower("name") ~ '(\mpos\M|komisyon|banka masraf)';
UPDATE "expense_category" SET "cashGroup" = 'REPAIR'
  WHERE "kind" = 'OPEX' AND "cashGroup" = 'OTHER' AND lower("name") ~ '(tadilat|bakım|onarım|tamir|temizlik)';

-- Her müşteride SGK ve tadilat kalemleri hazır gelir (aynı adda kalem varsa eklenmez)
INSERT INTO "expense_category" ("id", "tenantId", "name", "kind", "cashGroup")
SELECT gen_random_uuid(), t.id, v.name, 'OPEX'::"ExpenseKind", v.grp
FROM "tenant" t CROSS JOIN (VALUES ('SGK primi (işveren)', 'SGK_TAX'), ('Tadilat', 'REPAIR')) AS v(name, grp)
WHERE NOT EXISTS (SELECT 1 FROM "expense_category" c WHERE c."tenantId" = t.id AND lower(btrim(c."name")) = lower(v.name));
