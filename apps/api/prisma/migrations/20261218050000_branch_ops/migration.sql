-- Paket 04: şube paneli, vardiya ve kasa devri, şube masrafı ve merkez onayı, personel masraf iadesi, şube belgeleri.
-- Elle yazıldı. Tüm tablolar müşteri kimliğiyle bileşik yabancı anahtar ve RLS kullanır.

-- Şube ayarları: varsayılan kasa, onay limitleri, QR zorunluluğu
CREATE TABLE "branch_setting" (
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "cashAccountId" UUID,
  "autoApproveLimit" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "dailyAutoLimit" DECIMAL(18,2),
  "documentRequiredAbove" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "requireQr" BOOLEAN NOT NULL DEFAULT false,
  "updatedById" UUID,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "branch_setting_pkey" PRIMARY KEY ("tenantId", "branchId")
);
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_account_fk FOREIGN KEY ("tenantId", "cashAccountId") REFERENCES "money_account"("tenantId", "id");
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_limits CHECK ("autoApproveLimit" >= 0 AND ("dailyAutoLimit" IS NULL OR "dailyAutoLimit" >= 0) AND "documentRequiredAbove" >= 0);

-- Şube çalışma saatleri (ISO gün 1=Pazartesi … 7=Pazar). Kapanış açılıştan küçükse gece yarısını geçer.
CREATE TABLE "branch_hours" (
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "weekday" SMALLINT NOT NULL,
  "closed" BOOLEAN NOT NULL DEFAULT false,
  "opensAt" TIME,
  "closesAt" TIME,
  CONSTRAINT "branch_hours_pkey" PRIMARY KEY ("tenantId", "branchId", "weekday")
);
ALTER TABLE "branch_hours" ADD CONSTRAINT bh_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "branch_hours" ADD CONSTRAINT bh_day CHECK ("weekday" BETWEEN 1 AND 7);
ALTER TABLE "branch_hours" ADD CONSTRAINT bh_times CHECK ("closed" OR ("opensAt" IS NOT NULL AND "closesAt" IS NOT NULL AND "opensAt" <> "closesAt"));

-- Şubeye özel QR giriş bağlantısı. Belirteç yalnız özet (sha256) olarak saklanır; giriş yine kişisel hesapla yapılır.
CREATE TABLE "branch_access_link" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  "lastUsedAt" TIMESTAMP(3),
  "useCount" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "branch_access_link_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX bal_tenant_id_uq ON "branch_access_link" ("tenantId", "id");
CREATE UNIQUE INDEX bal_token_uq ON "branch_access_link" ("tokenHash");
ALTER TABLE "branch_access_link" ADD CONSTRAINT bal_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "branch_access_link" ADD CONSTRAINT bal_hash CHECK ("tokenHash" ~ '^[0-9a-f]{64}$' AND char_length("label") BETWEEN 2 AND 60);

-- Vardiya: kasa açılış sayımı, kapanış sayımı. Bir kasada aynı anda tek açık vardiya.
CREATE TABLE "shift" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "moneyAccountId" UUID NOT NULL,
  "businessDate" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "openedById" UUID NOT NULL,
  "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "openingCount" DECIMAL(18,2) NOT NULL,
  "openingExpected" DECIMAL(18,2),
  "lateOpen" BOOLEAN NOT NULL DEFAULT false,
  "fromHandoverId" UUID,
  "closedById" UUID,
  "closedAt" TIMESTAMP(3),
  "closingCount" DECIMAL(18,2),
  "closingExpected" DECIMAL(18,2),
  "closingKind" TEXT,
  "lateClose" BOOLEAN NOT NULL DEFAULT false,
  "zReportTotal" DECIMAL(18,2),
  "cardTotal" DECIMAL(18,2),
  "cashCountId" UUID,
  "note" TEXT,
  CONSTRAINT "shift_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX shift_tenant_id_uq ON "shift" ("tenantId", "id");
CREATE UNIQUE INDEX shift_one_open_uq ON "shift" ("tenantId", "moneyAccountId") WHERE "status" = 'OPEN';
CREATE INDEX shift_branch_date_idx ON "shift" ("tenantId", "branchId", "businessDate");
ALTER TABLE "shift" ADD CONSTRAINT shift_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "shift" ADD CONSTRAINT shift_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "shift" ADD CONSTRAINT shift_account_fk FOREIGN KEY ("tenantId", "moneyAccountId") REFERENCES "money_account"("tenantId", "id");
ALTER TABLE "shift" ADD CONSTRAINT shift_opened_by_fk FOREIGN KEY ("tenantId", "openedById") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "shift" ADD CONSTRAINT shift_status CHECK ("status" IN ('OPEN', 'CLOSED'));
ALTER TABLE "shift" ADD CONSTRAINT shift_closed CHECK (("status" = 'OPEN') = ("closedAt" IS NULL) AND ("status" = 'OPEN' OR ("closingCount" IS NOT NULL AND "closingKind" IN ('HANDOVER', 'DAY_END'))));
ALTER TABLE "shift" ADD CONSTRAINT shift_amounts CHECK ("openingCount" >= 0 AND ("closingCount" IS NULL OR "closingCount" >= 0) AND ("zReportTotal" IS NULL OR "zReportTotal" >= 0) AND ("cardTotal" IS NULL OR "cardTotal" >= 0));
ALTER TABLE "shift" ADD CONSTRAINT shift_note_len CHECK ("note" IS NULL OR char_length("note") <= 500);

-- Kasa devri: teslim eden sayar, teslim alan kendi hesabıyla sayıp onaylar. Fark incelemeye düşer; para hareketi üretmez.
CREATE TABLE "cash_handover" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "moneyAccountId" UUID NOT NULL,
  "fromShiftId" UUID NOT NULL,
  "fromUserId" UUID NOT NULL,
  "toUserId" UUID NOT NULL,
  "declaredAmount" DECIMAL(18,2) NOT NULL,
  "receivedAmount" DECIMAL(18,2),
  "difference" DECIMAL(18,2),
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "toShiftId" UUID,
  "note" TEXT,
  "responseNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondedAt" TIMESTAMP(3),
  CONSTRAINT "cash_handover_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX ch_tenant_id_uq ON "cash_handover" ("tenantId", "id");
CREATE UNIQUE INDEX ch_from_shift_uq ON "cash_handover" ("tenantId", "fromShiftId");
CREATE UNIQUE INDEX ch_one_pending_uq ON "cash_handover" ("tenantId", "moneyAccountId") WHERE "status" = 'PENDING';
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_shift_fk FOREIGN KEY ("tenantId", "fromShiftId") REFERENCES "shift"("tenantId", "id");
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_to_shift_fk FOREIGN KEY ("tenantId", "toShiftId") REFERENCES "shift"("tenantId", "id");
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_from_fk FOREIGN KEY ("tenantId", "fromUserId") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_to_fk FOREIGN KEY ("tenantId", "toUserId") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_status CHECK ("status" IN ('PENDING', 'ACCEPTED', 'DISPUTED', 'CANCELLED') AND "fromUserId" <> "toUserId" AND "declaredAmount" >= 0 AND ("receivedAmount" IS NULL OR "receivedAmount" >= 0));
ALTER TABLE "cash_handover" ADD CONSTRAINT ch_done CHECK (("status" IN ('ACCEPTED', 'DISPUTED')) = ("receivedAmount" IS NOT NULL));
ALTER TABLE "shift" ADD CONSTRAINT shift_handover_fk FOREIGN KEY ("tenantId", "fromHandoverId") REFERENCES "cash_handover"("tenantId", "id");

-- Şube masrafı: şubeden girilir, limit içindeyse kendiliğinden, değilse merkez onayıyla deftere yazılır.
CREATE TABLE "branch_expense" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "shiftId" UUID,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "date" DATE NOT NULL,
  "amount" DECIMAL(18,2) NOT NULL,
  "categoryId" UUID NOT NULL,
  "description" TEXT NOT NULL,
  "paidFrom" TEXT NOT NULL,
  "employeeId" UUID,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "autoApproved" BOOLEAN NOT NULL DEFAULT false,
  "approvalReason" TEXT,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  "decisionNote" TEXT,
  "journalId" UUID,
  "reimbursedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "idempotencyKey" TEXT NOT NULL,
  CONSTRAINT "branch_expense_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX be_tenant_id_uq ON "branch_expense" ("tenantId", "id");
CREATE UNIQUE INDEX be_idem_uq ON "branch_expense" ("tenantId", "idempotencyKey");
CREATE INDEX be_status_idx ON "branch_expense" ("tenantId", "status", "createdAt");
CREATE INDEX be_branch_date_idx ON "branch_expense" ("tenantId", "branchId", "date");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_shift_fk FOREIGN KEY ("tenantId", "shiftId") REFERENCES "shift"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_category_fk FOREIGN KEY ("tenantId", "categoryId") REFERENCES "expense_category"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_journal_fk FOREIGN KEY ("tenantId", "journalId") REFERENCES "journal"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_created_by_fk FOREIGN KEY ("tenantId", "createdById") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "branch_expense" ADD CONSTRAINT be_values CHECK ("amount" > 0 AND "paidFrom" IN ('CASH', 'EMPLOYEE') AND ("paidFrom" = 'CASH' OR "employeeId" IS NOT NULL)
  AND "status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED') AND ("status" = 'APPROVED') = ("journalId" IS NOT NULL)
  AND "reimbursedAmount" >= 0 AND "reimbursedAmount" <= "amount" AND ("paidFrom" = 'EMPLOYEE' OR "reimbursedAmount" = 0)
  AND char_length("description") BETWEEN 2 AND 300 AND ("decisionNote" IS NULL OR char_length("decisionNote") <= 300));

-- Personel masraf iadesi ödemeleri (kısmi ödeme desteklenir; her ödeme ayrı defter kaydı)
CREATE TABLE "expense_reimbursement" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "branchExpenseId" UUID NOT NULL,
  "journalId" UUID NOT NULL,
  "amount" DECIMAL(18,2) NOT NULL,
  "date" DATE NOT NULL,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expense_reimbursement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX er_tenant_id_uq ON "expense_reimbursement" ("tenantId", "id");
CREATE UNIQUE INDEX er_journal_uq ON "expense_reimbursement" ("tenantId", "journalId");
ALTER TABLE "expense_reimbursement" ADD CONSTRAINT er_expense_fk FOREIGN KEY ("tenantId", "branchExpenseId") REFERENCES "branch_expense"("tenantId", "id");
ALTER TABLE "expense_reimbursement" ADD CONSTRAINT er_journal_fk FOREIGN KEY ("tenantId", "journalId") REFERENCES "journal"("tenantId", "id");
ALTER TABLE "expense_reimbursement" ADD CONSTRAINT er_amount CHECK ("amount" > 0);

-- Belgeler: şubeden yüklenen fiş/fatura/irsaliye/Z raporu/POS slipi/dekont. Belge önce masrafa veya vardiyaya bağlanır,
-- masraf onaylanınca deftere kaydına da bağlanır. Belge türü kullanıcı seçimi veya otomatik sınıflandırma.
ALTER TABLE "document" ADD COLUMN "branchId" UUID;
ALTER TABLE "document" ADD COLUMN "branchExpenseId" UUID;
ALTER TABLE "document" ADD COLUMN "shiftId" UUID;
ALTER TABLE "document" ADD COLUMN "docType" TEXT;
ALTER TABLE "document" ADD COLUMN "docTypeSource" TEXT;
ALTER TABLE "document" ADD COLUMN "docTypeConfidence" INTEGER;
ALTER TABLE "document" ADD COLUMN "extracted" JSONB;
ALTER TABLE "document" ADD COLUMN "duplicateOfId" UUID;
ALTER TABLE "document" DROP CONSTRAINT doc_one_target;
ALTER TABLE "document" ADD CONSTRAINT doc_one_target CHECK (num_nonnulls("journalId", "eInvoiceId", "leaseId") <= 1 AND num_nonnulls("journalId", "eInvoiceId", "leaseId", "branchExpenseId", "shiftId") >= 1);
ALTER TABLE "document" ADD CONSTRAINT doc_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "document" ADD CONSTRAINT doc_branch_expense_fk FOREIGN KEY ("tenantId", "branchExpenseId") REFERENCES "branch_expense"("tenantId", "id");
ALTER TABLE "document" ADD CONSTRAINT doc_shift_fk FOREIGN KEY ("tenantId", "shiftId") REFERENCES "shift"("tenantId", "id");
ALTER TABLE "document" ADD CONSTRAINT doc_duplicate_fk FOREIGN KEY ("tenantId", "duplicateOfId") REFERENCES "document"("tenantId", "id");
ALTER TABLE "document" ADD CONSTRAINT doc_type CHECK (("docType" IS NULL OR "docType" IN ('FIS', 'FATURA', 'IRSALIYE', 'Z_RAPORU', 'POS_SLIP', 'DEKONT', 'DIGER'))
  AND ("docTypeSource" IS NULL OR "docTypeSource" IN ('USER', 'AUTO')) AND ("docTypeConfidence" IS NULL OR "docTypeConfidence" BETWEEN 0 AND 100));
CREATE INDEX document_branch_idx ON "document" ("tenantId", "branchId", "createdAt") WHERE "branchId" IS NOT NULL;
CREATE INDEX document_sha_idx ON "document" ("tenantId", "sha256");
CREATE INDEX document_branch_expense_idx ON "document" ("tenantId", "branchExpenseId") WHERE "branchExpenseId" IS NOT NULL;
CREATE INDEX document_shift_idx ON "document" ("tenantId", "shiftId") WHERE "shiftId" IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['branch_setting', 'branch_hours', 'branch_access_link', 'shift', 'cash_handover', 'branch_expense', 'expense_reimbursement'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO finans_app', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
      EXECUTE format('GRANT SELECT ON %I TO finans_backup', t);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT DELETE ON "branch_hours" TO finans_app;
  END IF;
END $$;

-- QR bağlantısı: giriş öncesi (müşteri bağlamı yokken) yalnız şube adını ve geçerliliği döndürür
CREATE OR REPLACE FUNCTION branch_link_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, "branchId" uuid, "branchName" text, valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT l.id, l."tenantId", l."branchId", b.name,
         (l."revokedAt" IS NULL AND (l."expiresAt" IS NULL OR l."expiresAt" > now()) AND b.active)
  FROM "branch_access_link" l JOIN "branch" b ON b.id = l."branchId" AND b."tenantId" = l."tenantId"
  WHERE l."tokenHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION branch_link_lookup(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT EXECUTE ON FUNCTION branch_link_lookup(text) TO finans_app;
  END IF;
END $$;
