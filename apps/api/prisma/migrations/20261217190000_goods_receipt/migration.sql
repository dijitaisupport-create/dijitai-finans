-- Paket 03/9: mal kabulü (irsaliye), iade, irsaliye ↔ fatura eşleştirmesi ve temel stok. Mevcut veri değişmez.
CREATE TABLE "goods_receipt" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID,
  "warehouseId" UUID,
  "counterpartyId" UUID NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'RECEIPT',
  "returnOfId" UUID,
  "waybillNo" TEXT NOT NULL,
  "waybillDate" DATE NOT NULL,
  "receivedDate" DATE NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'MANUAL',
  "externalRef" TEXT,
  "note" TEXT,
  "cancelledAt" TIMESTAMP(3),
  "cancelReason" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "goods_receipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT gr_kind CHECK ("kind" IN ('RECEIPT','RETURN')),
  CONSTRAINT gr_return_ref CHECK (("kind" = 'RETURN') = ("returnOfId" IS NOT NULL)),
  CONSTRAINT gr_source CHECK ("source" IN ('MANUAL','DEPO_OPERASYON')),
  CONSTRAINT gr_waybill CHECK (length(btrim("waybillNo")) >= 1),
  CONSTRAINT gr_cancel CHECK (("cancelledAt" IS NULL) = ("cancelReason" IS NULL))
);
CREATE UNIQUE INDEX gr_tenant_id_uq ON "goods_receipt" ("tenantId", "id");
-- Aynı tedarikçinin aynı irsaliyesi aynı işletmede iki kez kabul edilmez (iptal edilen hariç)
CREATE UNIQUE INDEX gr_waybill_uq ON "goods_receipt" ("tenantId", "businessId", "counterpartyId", "kind", upper(btrim("waybillNo"))) WHERE "cancelledAt" IS NULL;
-- Dış sistemden (Depo Operasyon) gelen kayıt kaynak referansıyla tekildir: tekrar gönderim yeni kayıt üretmez
CREATE UNIQUE INDEX gr_external_uq ON "goods_receipt" ("tenantId", "source", "externalRef") WHERE "externalRef" IS NOT NULL;
CREATE INDEX gr_cp_idx ON "goods_receipt" ("tenantId", "counterpartyId", "receivedDate");
ALTER TABLE "goods_receipt" ADD CONSTRAINT gr_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "goods_receipt" ADD CONSTRAINT gr_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "goods_receipt" ADD CONSTRAINT gr_wh_fk FOREIGN KEY ("tenantId", "warehouseId") REFERENCES "warehouse"("tenantId", "id");
ALTER TABLE "goods_receipt" ADD CONSTRAINT gr_cp_fk FOREIGN KEY ("tenantId", "counterpartyId") REFERENCES "counterparty"("tenantId", "id");
ALTER TABLE "goods_receipt" ADD CONSTRAINT gr_return_fk FOREIGN KEY ("tenantId", "returnOfId") REFERENCES "goods_receipt"("tenantId", "id");

CREATE TABLE "goods_receipt_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "receiptId" UUID NOT NULL,
  "lineNo" INTEGER NOT NULL,
  "itemId" UUID,
  "name" TEXT NOT NULL,
  "unit" TEXT,
  "quantity" DECIMAL(18,3) NOT NULL,
  "unitPrice" DECIMAL(18,4),
  -- İade satırının düştüğü kabul satırı
  "returnOfLineId" UUID,
  CONSTRAINT "goods_receipt_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT grl_qty CHECK ("quantity" > 0),
  CONSTRAINT grl_price CHECK ("unitPrice" IS NULL OR "unitPrice" >= 0),
  CONSTRAINT grl_name CHECK (length(btrim("name")) >= 1)
);
CREATE UNIQUE INDEX grl_tenant_id_uq ON "goods_receipt_line" ("tenantId", "id");
CREATE INDEX grl_receipt_idx ON "goods_receipt_line" ("tenantId", "receiptId");
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT grl_receipt_fk FOREIGN KEY ("tenantId", "receiptId") REFERENCES "goods_receipt"("tenantId", "id");
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT grl_item_fk FOREIGN KEY ("tenantId", "itemId") REFERENCES "stock_item"("tenantId", "id");
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT grl_return_fk FOREIGN KEY ("tenantId", "returnOfLineId") REFERENCES "goods_receipt_line"("tenantId", "id");

-- Fatura ↔ irsaliye satırı dağıtımı: bir fatura birden çok irsaliyeyi, bir irsaliye birden çok faturayı (kısmi) kapatabilir
CREATE TABLE "goods_receipt_invoice" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "eInvoiceId" UUID NOT NULL,
  "receiptId" UUID NOT NULL,
  "lineId" UUID NOT NULL,
  "quantity" DECIMAL(18,3) NOT NULL,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "goods_receipt_invoice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT gri_qty CHECK ("quantity" > 0)
);
CREATE UNIQUE INDEX gri_inv_line_uq ON "goods_receipt_invoice" ("tenantId", "eInvoiceId", "lineId");
CREATE INDEX gri_line_idx ON "goods_receipt_invoice" ("tenantId", "lineId");
ALTER TABLE "goods_receipt_invoice" ADD CONSTRAINT gri_inv_fk FOREIGN KEY ("tenantId", "eInvoiceId") REFERENCES "e_invoice"("tenantId", "id");
ALTER TABLE "goods_receipt_invoice" ADD CONSTRAINT gri_receipt_fk FOREIGN KEY ("tenantId", "receiptId") REFERENCES "goods_receipt"("tenantId", "id");
ALTER TABLE "goods_receipt_invoice" ADD CONSTRAINT gri_line_fk FOREIGN KEY ("tenantId", "lineId") REFERENCES "goods_receipt_line"("tenantId", "id");

-- Stok hareketi kaynağı (mal kabulü / iade / iptal); boş olabilir (eski depolar arası taşıma)
ALTER TABLE "stock_movement" ADD COLUMN "receiptId" UUID;
ALTER TABLE "stock_movement" ADD CONSTRAINT sm_receipt_fk FOREIGN KEY ("tenantId", "receiptId") REFERENCES "goods_receipt"("tenantId", "id");
ALTER TABLE "warehouse" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "stock_item" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "goods_receipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "goods_receipt_line" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "goods_receipt_invoice" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "goods_receipt" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "goods_receipt_line" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "goods_receipt_invoice" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    -- Kabul ve satırları silinmez: iptal gerekçeyle işaretlenir. Fatura bağlantısı kaldırılabilir (yalnız eşleştirme).
    GRANT SELECT, INSERT, UPDATE ON "goods_receipt" TO finans_app;
    GRANT SELECT, INSERT ON "goods_receipt_line" TO finans_app;
    GRANT SELECT, INSERT, DELETE ON "goods_receipt_invoice" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "goods_receipt", "goods_receipt_line", "goods_receipt_invoice" TO finans_backup;
  END IF;
END $$;
