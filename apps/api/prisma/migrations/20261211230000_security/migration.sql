-- Güvenlik ve bütünlük katmanı: bileşik yabancı anahtarlar, çakışma engeli,
-- değişmez defter, dönem kilidi, RLS ve kısıtlı uygulama rolü yetkileri.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------- Bileşik (tenant + id) yabancı anahtarlar ----------
ALTER TABLE "business" ADD CONSTRAINT business_group_fk FOREIGN KEY ("tenantId","groupId") REFERENCES "business_group"("tenantId","id");
ALTER TABLE "user_scope" ADD CONSTRAINT user_scope_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "user_scope" ADD CONSTRAINT user_scope_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id");
ALTER TABLE "legal_entity_mapping" ADD CONSTRAINT lem_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "branch_assignment" ADD CONSTRAINT ba_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id");
ALTER TABLE "branch_assignment" ADD CONSTRAINT ba_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "property" ADD CONSTRAINT property_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_property_fk FOREIGN KEY ("tenantId","propertyId") REFERENCES "property"("tenantId","id");
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_activity_fk FOREIGN KEY ("tenantId","activityId") REFERENCES "activity"("tenantId","id");
ALTER TABLE "money_account" ADD CONSTRAINT ma_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "money_account" ADD CONSTRAINT ma_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id");
ALTER TABLE "employee" ADD CONSTRAINT emp_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "employee" ADD CONSTRAINT emp_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id");
ALTER TABLE "journal" ADD CONSTRAINT j_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "journal" ADD CONSTRAINT j_reversal_fk FOREIGN KEY ("tenantId","reversalOfId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "journal" ADD CONSTRAINT j_transfer_fk FOREIGN KEY ("tenantId","transferId") REFERENCES "transfer"("tenantId","id");
ALTER TABLE "journal" ADD CONSTRAINT j_lease_fk FOREIGN KEY ("tenantId","leaseId") REFERENCES "lease_contract"("tenantId","id");
ALTER TABLE "journal" ADD CONSTRAINT j_employee_fk FOREIGN KEY ("tenantId","employeeId") REFERENCES "employee"("tenantId","id");
ALTER TABLE "journal_line" ADD CONSTRAINT jl_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "journal_line" ADD CONSTRAINT jl_account_fk FOREIGN KEY ("tenantId","moneyAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "journal_line" ADD CONSTRAINT jl_branch_fk FOREIGN KEY ("tenantId","branchId") REFERENCES "branch"("tenantId","id");
ALTER TABLE "journal_line" ADD CONSTRAINT jl_activity_fk FOREIGN KEY ("tenantId","activityId") REFERENCES "activity"("tenantId","id");
ALTER TABLE "journal_line" ADD CONSTRAINT jl_cp_business_fk FOREIGN KEY ("tenantId","counterpartyBusinessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "transfer" ADD CONSTRAINT tr_from_fk FOREIGN KEY ("tenantId","fromAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "transfer" ADD CONSTRAINT tr_to_fk FOREIGN KEY ("tenantId","toAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "cash_count" ADD CONSTRAINT cc_account_fk FOREIGN KEY ("tenantId","moneyAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "period_lock" ADD CONSTRAINT pl_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "data_source" ADD CONSTRAINT ds_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "import_batch" ADD CONSTRAINT ib_account_fk FOREIGN KEY ("tenantId","moneyAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "imported_fingerprint" ADD CONSTRAINT if_account_fk FOREIGN KEY ("tenantId","moneyAccountId") REFERENCES "money_account"("tenantId","id");
ALTER TABLE "imported_fingerprint" ADD CONSTRAINT if_journal_fk FOREIGN KEY ("tenantId","journalId") REFERENCES "journal"("tenantId","id");
ALTER TABLE "warehouse" ADD CONSTRAINT wh_business_fk FOREIGN KEY ("tenantId","businessId") REFERENCES "business"("tenantId","id");
ALTER TABLE "stock_movement" ADD CONSTRAINT sm_item_fk FOREIGN KEY ("tenantId","itemId") REFERENCES "stock_item"("tenantId","id");
ALTER TABLE "stock_movement" ADD CONSTRAINT sm_wh_fk FOREIGN KEY ("tenantId","warehouseId") REFERENCES "warehouse"("tenantId","id");
ALTER TABLE "app_user" ADD CONSTRAINT user_tenant_fk FOREIGN KEY ("tenantId") REFERENCES "tenant"("id");

-- ---------- Şube bağı: bir tarihte yalnız bir işletme ----------
ALTER TABLE "branch_assignment" ADD CONSTRAINT ba_valid_range CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");
ALTER TABLE "branch_assignment" ADD CONSTRAINT ba_no_overlap
  EXCLUDE USING gist ("tenantId" WITH =, "branchId" WITH =, daterange("validFrom", "validTo", '[]') WITH &&);

-- ---------- Diğer kontroller ----------
ALTER TABLE "journal_line" ADD CONSTRAINT jl_nonzero CHECK ("amount" <> 0);
ALTER TABLE "transfer" ADD CONSTRAINT tr_positive CHECK ("amount" > 0);
ALTER TABLE "transfer" ADD CONSTRAINT tr_distinct CHECK ("fromAccountId" <> "toAccountId");
ALTER TABLE "lease_contract" ADD CONSTRAINT lease_positive CHECK ("monthlyRent" > 0 AND "dueDay" BETWEEN 1 AND 28);
ALTER TABLE "period_lock" ADD CONSTRAINT pl_month CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "user_scope" ADD CONSTRAINT us_target CHECK ("businessId" IS NOT NULL OR "branchId" IS NOT NULL);

-- ---------- Defter dengesi (işlem sonunda, işletme bazında) ----------
CREATE OR REPLACE FUNCTION finans_check_journal_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT "businessId", sum("amount") s, count(*) c FROM "journal_line"
           WHERE "tenantId" = NEW."tenantId" AND "journalId" = NEW."journalId" GROUP BY "businessId" LOOP
    IF r.s <> 0 THEN
      RAISE EXCEPTION 'Dengesiz yevmiye kaydı (%): işletme % toplamı %', NEW."journalId", r."businessId", r.s USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER jl_balance AFTER INSERT ON "journal_line"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finans_check_journal_balance();

-- Satır tarihi kayıt tarihine eşit olmalı; dönem kilidi kontrolü
CREATE OR REPLACE FUNCTION finans_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE jdate date;
BEGIN
  SELECT "date" INTO jdate FROM "journal" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."journalId";
  IF jdate IS NULL OR jdate <> NEW."date" THEN
    RAISE EXCEPTION 'Satır tarihi kayıt tarihiyle aynı olmalı' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM "period_lock" WHERE "tenantId" = NEW."tenantId" AND "businessId" = NEW."businessId"
             AND "month" = to_char(NEW."date", 'YYYY-MM')) THEN
    RAISE EXCEPTION 'Dönem kilitli: % (%)', to_char(NEW."date", 'YYYY-MM'), NEW."businessId" USING ERRCODE = 'P0001', HINT = 'PERIOD_LOCKED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jl_guard BEFORE INSERT ON "journal_line" FOR EACH ROW EXECUTE FUNCTION finans_line_guard();

-- Kesinleşmiş kayıt değiştirilemez/silinemez (yalnız ters kayıt bağlantısı yazılabilir)
CREATE OR REPLACE FUNCTION finans_immutable_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Kesinleşmiş defter satırı değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER jl_immutable BEFORE UPDATE OR DELETE ON "journal_line" FOR EACH ROW EXECUTE FUNCTION finans_immutable_line();

CREATE OR REPLACE FUNCTION finans_immutable_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt silinemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  IF (NEW."tenantId", NEW."businessId", NEW."type", NEW."date", NEW."idempotencyKey", NEW."reversalOfId", NEW."transferId", NEW."importRowId", NEW."leaseId", NEW."employeeId")
     IS DISTINCT FROM (OLD."tenantId", OLD."businessId", OLD."type", OLD."date", OLD."idempotencyKey", OLD."reversalOfId", OLD."transferId", OLD."importRowId", OLD."leaseId", OLD."employeeId")
     OR (OLD."reversedById" IS NOT NULL AND NEW."reversedById" IS DISTINCT FROM OLD."reversedById") THEN
    RAISE EXCEPTION 'Kesinleşmiş kayıt değiştirilemez; ters kayıt kullanın' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER j_immutable BEFORE UPDATE OR DELETE ON "journal" FOR EACH ROW EXECUTE FUNCTION finans_immutable_journal();

-- Pilot kuralı: her işletme yalnız kendi çalışanının maaşını öder
CREATE OR REPLACE FUNCTION finans_payroll_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE eb uuid;
BEGIN
  IF NEW."employeeId" IS NOT NULL THEN
    SELECT "businessId" INTO eb FROM "employee" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."employeeId";
    IF eb IS DISTINCT FROM NEW."businessId" THEN
      RAISE EXCEPTION 'Başka işletmenin çalışanına maaş ödenemez' USING ERRCODE = 'P0001', HINT = 'PAYROLL_CROSS_BUSINESS';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER j_payroll_guard BEFORE INSERT ON "journal" FOR EACH ROW EXECUTE FUNCTION finans_payroll_guard();

-- ---------- Satır düzeyi güvenlik (RLS) ----------
-- Müşteri bağlamı her işlemde SET LOCAL ile verilir: set_config('app.tenant_id', ..., true)
CREATE OR REPLACE FUNCTION finans_current_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['app_user','user_scope','business_group','business','legal_entity_mapping','branch','branch_assignment',
    'activity','property','lease_contract','money_account','employee','journal','journal_line','transfer','cash_count','period_lock',
    'data_source','import_batch','import_row','imported_fingerprint','review_item','stock_item','warehouse','stock_movement','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant())', t);
  END LOOP;
END $$;
ALTER TABLE "tenant" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON "tenant" USING ("id" = finans_current_tenant());

-- Giriş: e-posta ile kullanıcı arama müşteri bağlamı bilinmeden yapılır.
-- Yalnız doğrulama için gereken alanları döndüren SECURITY DEFINER fonksiyonu.
CREATE OR REPLACE FUNCTION auth_find_user(p_email text)
RETURNS TABLE (id uuid, "tenantId" uuid, "passwordHash" text, role text, status text, "scopeVersion" int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u."tenantId", u."passwordHash", u.role::text, u.status::text, u."scopeVersion"
  FROM "app_user" u WHERE lower(u.email) = lower(p_email) LIMIT 1
$$;
REVOKE ALL ON FUNCTION auth_find_user(text) FROM PUBLIC;

-- ---------- Kısıtlı uygulama rolü ----------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT USAGE ON SCHEMA public TO finans_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO finans_app;
    IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
      REVOKE ALL ON "_prisma_migrations" FROM finans_app;
    END IF;
    REVOKE UPDATE, DELETE ON "journal_line" FROM finans_app;
    REVOKE DELETE ON "journal", "audit_log", "imported_fingerprint", "tenant" FROM finans_app;
    REVOKE UPDATE ON "audit_log", "tenant" FROM finans_app;
    REVOKE INSERT ON "tenant" FROM finans_app;
    GRANT EXECUTE ON FUNCTION auth_find_user(text) TO finans_app;
  END IF;
END $$;
