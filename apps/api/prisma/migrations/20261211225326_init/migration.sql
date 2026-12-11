-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CENTER_ADMIN', 'FINANCE_STAFF', 'OWNER');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('UNVERIFIED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "LedgerKind" AS ENUM ('CASH', 'BANK', 'POS_PENDING', 'BLOCKED', 'RECEIVABLE', 'PAYABLE', 'INTERCO', 'LOAN', 'ADVANCE', 'OPENING_EQUITY', 'REVENUE', 'CONTRA_REVENUE', 'COGS', 'OPEX');

-- CreateEnum
CREATE TYPE "MoneyAccountKind" AS ENUM ('CASH', 'BANK', 'POS_PENDING', 'BLOCKED');

-- CreateEnum
CREATE TYPE "TransferKind" AS ENUM ('INTERNAL', 'INTERCO');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('PREVIEW', 'COMMITTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SourceKind" AS ENUM ('SALES', 'COSTS', 'BANK', 'CASH', 'RENT', 'PAYROLL');

-- CreateTable
CREATE TABLE "tenant" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_user" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scopeVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_scope" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "businessId" UUID,
    "branchId" UUID,

    CONSTRAINT "user_scope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_group" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'TRY',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_entity_mapping" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "legalName" TEXT,
    "taxIdLast4" TEXT,
    "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "note" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_entity_mapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "branch" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "city" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "branch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "branch_assignment" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "branch_assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "property_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lease_contract" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "activityId" UUID NOT NULL,
    "lesseeName" TEXT NOT NULL,
    "monthlyRent" DECIMAL(18,2) NOT NULL,
    "dueDay" INTEGER NOT NULL DEFAULT 5,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "lease_contract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "money_account" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "branchId" UUID,
    "name" TEXT NOT NULL,
    "kind" "MoneyAccountKind" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'TRY',
    "ibanLast4" TEXT,
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "money_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "branchId" UUID,
    "fullName" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "monthlySalary" DECIMAL(18,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "memo" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "reversalOfId" UUID,
    "reversedById" UUID,
    "correctionReason" TEXT,
    "transferId" UUID,
    "importRowId" UUID,
    "leaseId" UUID,
    "employeeId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_line" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "kind" "LedgerKind" NOT NULL,
    "moneyAccountId" UUID,
    "branchId" UUID,
    "activityId" UUID,
    "counterpartyBusinessId" UUID,
    "category" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "journal_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "kind" "TransferKind" NOT NULL,
    "fromAccountId" UUID NOT NULL,
    "toAccountId" UUID NOT NULL,
    "fromBusinessId" UUID NOT NULL,
    "toBusinessId" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "date" DATE NOT NULL,
    "purpose" TEXT,
    "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "verifiedById" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_count" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "moneyAccountId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "expected" DECIMAL(18,2) NOT NULL,
    "counted" DECIMAL(18,2) NOT NULL,
    "difference" DECIMAL(18,2) NOT NULL,
    "journalId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_count_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "period_lock" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "lockedById" UUID,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "period_lock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_source" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "kind" "SourceKind" NOT NULL,
    "name" TEXT NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "coveredFrom" DATE,
    "coveredThrough" DATE,

    CONSTRAINT "data_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batch" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "moneyAccountId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "fileKind" TEXT NOT NULL,
    "sourceLabel" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "headers" JSONB NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'PREVIEW',
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "validCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "postedCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),

    CONSTRAINT "import_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_row" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "raw" JSONB NOT NULL,
    "date" DATE,
    "amount" DECIMAL(18,2),
    "description" TEXT,
    "reference" TEXT,
    "category" TEXT,
    "fingerprint" TEXT NOT NULL,
    "errors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL,
    "journalId" UUID,

    CONSTRAINT "import_row_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imported_fingerprint" (
    "tenantId" UUID NOT NULL,
    "moneyAccountId" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "journalId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imported_fingerprint_pkey" PRIMARY KEY ("tenantId","moneyAccountId","fingerprint")
);

-- CreateTable
CREATE TABLE "review_item" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID,
    "branchId" UUID,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "amount" DECIMAL(18,2),
    "refType" TEXT,
    "refId" UUID,
    "status" "ReviewStatus" NOT NULL DEFAULT 'OPEN',
    "assignedToId" UUID,
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "review_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_item" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,

    CONSTRAINT "stock_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "businessId" UUID NOT NULL,
    "branchId" UUID,
    "name" TEXT NOT NULL,

    CONSTRAINT "warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movement" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "type" TEXT NOT NULL,
    "groupId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_slug_key" ON "tenant"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "app_user_email_key" ON "app_user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "app_user_tenantId_id_key" ON "app_user"("tenantId", "id");

-- CreateIndex
CREATE INDEX "user_scope_tenantId_userId_idx" ON "user_scope"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "business_group_tenantId_id_key" ON "business_group"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "business_tenantId_id_key" ON "business"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "business_tenantId_name_key" ON "business"("tenantId", "name");

-- CreateIndex
CREATE INDEX "legal_entity_mapping_tenantId_businessId_idx" ON "legal_entity_mapping"("tenantId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "branch_tenantId_id_key" ON "branch"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "branch_tenantId_code_key" ON "branch"("tenantId", "code");

-- CreateIndex
CREATE INDEX "branch_assignment_tenantId_branchId_idx" ON "branch_assignment"("tenantId", "branchId");

-- CreateIndex
CREATE UNIQUE INDEX "activity_tenantId_id_key" ON "activity"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "activity_tenantId_code_key" ON "activity"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "property_tenantId_id_key" ON "property"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "lease_contract_tenantId_id_key" ON "lease_contract"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "money_account_tenantId_id_key" ON "money_account"("tenantId", "id");

-- CreateIndex
CREATE INDEX "employee_tenantId_businessId_idx" ON "employee"("tenantId", "businessId");

-- CreateIndex
CREATE UNIQUE INDEX "employee_tenantId_id_key" ON "employee"("tenantId", "id");

-- CreateIndex
CREATE INDEX "journal_tenantId_date_idx" ON "journal"("tenantId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "journal_tenantId_id_key" ON "journal"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_tenantId_idempotencyKey_key" ON "journal"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "journal_line_tenantId_date_kind_idx" ON "journal_line"("tenantId", "date", "kind");

-- CreateIndex
CREATE INDEX "journal_line_tenantId_businessId_date_idx" ON "journal_line"("tenantId", "businessId", "date");

-- CreateIndex
CREATE INDEX "journal_line_tenantId_moneyAccountId_date_idx" ON "journal_line"("tenantId", "moneyAccountId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_tenantId_id_key" ON "transfer"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_count_tenantId_moneyAccountId_date_key" ON "cash_count"("tenantId", "moneyAccountId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "period_lock_tenantId_businessId_month_key" ON "period_lock"("tenantId", "businessId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "data_source_tenantId_businessId_kind_key" ON "data_source"("tenantId", "businessId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "import_batch_tenantId_id_key" ON "import_batch"("tenantId", "id");

-- CreateIndex
CREATE INDEX "import_row_tenantId_batchId_idx" ON "import_row"("tenantId", "batchId");

-- CreateIndex
CREATE INDEX "review_item_tenantId_status_idx" ON "review_item"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_item_tenantId_id_key" ON "stock_item"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_tenantId_id_key" ON "warehouse"("tenantId", "id");

-- CreateIndex
CREATE INDEX "stock_movement_tenantId_itemId_idx" ON "stock_movement"("tenantId", "itemId");

-- CreateIndex
CREATE INDEX "audit_log_tenantId_createdAt_idx" ON "audit_log"("tenantId", "createdAt");

-- AddForeignKey
ALTER TABLE "user_scope" ADD CONSTRAINT "user_scope_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_tenantId_journalId_fkey" FOREIGN KEY ("tenantId", "journalId") REFERENCES "journal"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_row" ADD CONSTRAINT "import_row_tenantId_batchId_fkey" FOREIGN KEY ("tenantId", "batchId") REFERENCES "import_batch"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
