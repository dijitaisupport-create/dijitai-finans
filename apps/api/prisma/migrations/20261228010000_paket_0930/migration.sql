-- Paket 09.30: ara paket revizyonu ve Dijitai Pass (ekleyici; mevcut veri korunur)

-- 1) Kasa yetkisi: kasa vardiyası, gün sonu, kasa devri, nakit teslimi ve kasadan masraf yalnız "branch_cash" izinli
-- şube personelinde. Mevcut davranışı korumak için bugünkü tüm şube personeli hesaplarına verilir; merkez sonradan kaldırabilir.
UPDATE "app_user" SET "permissions" = array_append("permissions", 'branch_cash')
WHERE "role" = 'BRANCH_STAFF' AND NOT ('branch_cash' = ANY("permissions"));

-- 2) Çift mesai koruması: açık (bitişi girilmemiş) kayıt, en uzun mesai süresi (20 saat) boyunca dolu sayılır. Kaynak
-- (yönetici, telefon, düzeltme) ve şube fark etmez. Yalnız eklenen/değişen satır denetlenir (eski veri doğrulanmaz).
CREATE OR REPLACE FUNCTION work_record_open_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."actualStart" IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wr:' || NEW."employeeId"::text));
  IF EXISTS (
    SELECT 1 FROM "work_record" o
    WHERE o."tenantId" = NEW."tenantId" AND o."employeeId" = NEW."employeeId" AND o."id" <> NEW."id"
      AND o."actualStart" IS NOT NULL
      AND tsrange(o."actualStart", COALESCE(o."actualEnd", o."actualStart" + interval '20 hours'))
          && tsrange(NEW."actualStart", COALESCE(NEW."actualEnd", NEW."actualStart" + interval '20 hours'))
  ) THEN
    RAISE EXCEPTION 'wr_open_overlap: çalışma kaydı başka bir kayıtla çakışıyor' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wr_open_guard BEFORE INSERT OR UPDATE OF "actualStart", "actualEnd", "employeeId" ON "work_record"
  FOR EACH ROW EXECUTE FUNCTION work_record_open_guard();

-- 3) Dijitai Pass kart türleri: QR (09.23/09.26 basılı kart) ve NFC. Envanter numarası sistemde kalır; NFC kartın
-- üzerine seri numarası, QR, ad, görev, şube veya fotoğraf basılmaz. Çip UID yalnız özet olarak, arama ipucu içindir
-- (tek başına kimlik kanıtı DEĞİL); doğrulama çipin her okumada ürettiği kriptografik kanıt ve sayaçla yapılır.
ALTER TABLE "pass_card" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'QR';
ALTER TABLE "pass_card" ADD COLUMN "chipUidHash" TEXT;
ALTER TABLE "pass_card" ADD COLUMN "chipAuth" TEXT;
ALTER TABLE "pass_card" ADD COLUMN "chipKeyVersion" INTEGER;
ALTER TABLE "pass_card" ADD COLUMN "chipCounter" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "pass_card" ADD COLUMN "chipEnrolledAt" TIMESTAMP(3);
ALTER TABLE "pass_card" ADD CONSTRAINT pc_kind CHECK ("kind" IN ('QR', 'NFC'));
ALTER TABLE "pass_card" DROP CONSTRAINT pc_serial_fmt;
ALTER TABLE "pass_card" ADD CONSTRAINT pc_serial_fmt CHECK (("kind" = 'QR' AND "serialNo" ~ '^DP-[0-9]{6}$') OR ("kind" = 'NFC' AND "serialNo" ~ '^DN-[0-9]{6}$'));
ALTER TABLE "pass_card" ADD CONSTRAINT pc_chip CHECK (("kind" = 'NFC') OR ("chipUidHash" IS NULL AND "chipAuth" IS NULL AND "chipEnrolledAt" IS NULL));
ALTER TABLE "pass_card" ADD CONSTRAINT pc_chip_auth CHECK ("chipAuth" IS NULL OR "chipAuth" IN ('SIMULATED', 'NTAG424_SUN'));
ALTER TABLE "pass_card" ADD CONSTRAINT pc_chip_ready CHECK (("chipEnrolledAt" IS NULL) = ("chipUidHash" IS NULL) AND ("chipUidHash" IS NULL) = ("chipAuth" IS NULL));
CREATE UNIQUE INDEX pc_chip_uid ON "pass_card"("tenantId", "chipUidHash") WHERE "chipUidHash" IS NOT NULL;

-- İşletme kart görünümü: logo (PNG/JPEG/WebP, en çok 256 KB; SVG kabul edilmez) ve yazı rengi
ALTER TABLE "business" ADD COLUMN "passLogo" BYTEA;
ALTER TABLE "business" ADD COLUMN "passLogoType" TEXT;
ALTER TABLE "business" ADD COLUMN "passLogoAt" TIMESTAMP(3);
ALTER TABLE "business" ADD COLUMN "passTextColor" TEXT;
ALTER TABLE "business" ADD CONSTRAINT business_pass_logo CHECK (("passLogo" IS NULL) = ("passLogoType" IS NULL) AND ("passLogoType" IS NULL OR "passLogoType" IN ('image/png', 'image/jpeg', 'image/webp')) AND ("passLogo" IS NULL OR octet_length("passLogo") <= 262144));
ALTER TABLE "business" ADD CONSTRAINT business_pass_text CHECK ("passTextColor" IS NULL OR "passTextColor" ~ '^#[0-9A-Fa-f]{6}$');

-- NFC okuyucu: yetkili şube cihazına (09.23 eşleştirilmiş ortak cihaz) bağlı yetki
ALTER TABLE "branch_device" ADD COLUMN "nfcReader" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "branch_device" ADD COLUMN "nfcReaderLabel" TEXT;
ALTER TABLE "branch_device" ADD CONSTRAINT bd_nfc_label CHECK ("nfcReaderLabel" IS NULL OR length("nfcReaderLabel") BETWEEN 2 AND 60);

-- NFC okuma hareketleri (kullanım geçmişi). UID, ham okuma veya PIN saklanmaz.
CREATE TABLE "nfc_read" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "passCardId" UUID,
  "loginCardId" UUID,
  "userId" UUID,
  "deviceId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "purpose" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "nfc_read_pkey" PRIMARY KEY ("id"),
  CONSTRAINT nr_purpose CHECK ("purpose" IN ('ENROLL', 'IDENTIFY', 'DELIVERY')),
  CONSTRAINT nr_result CHECK ("result" ~ '^[A-Z_]{2,30}$')
);
ALTER TABLE "nfc_read" ADD CONSTRAINT nr_pass_fk FOREIGN KEY ("tenantId", "passCardId") REFERENCES "pass_card"("tenantId", "id");
ALTER TABLE "nfc_read" ADD CONSTRAINT nr_device_fk FOREIGN KEY ("tenantId", "deviceId") REFERENCES "branch_device"("tenantId", "id");
CREATE INDEX nr_pass_idx ON "nfc_read"("tenantId", "passCardId", "at");
CREATE INDEX nr_at_idx ON "nfc_read"("tenantId", "at");

-- 4) Sevkiyat: beklenen teslimat genişler. Gönderen tedarikçi (cari) veya depo (iç sevkiyat / Holy Cup Master) olabilir.
-- Stok sahibi: FINANS ise kabul mevcut mal kabulüyle bir kez stoğa girer; EXTERNAL ise stok hareketi kaynak sistemde
-- (Holy Cup Master) olur, burada yalnız teslim doğrulaması ve fark kaydı tutulur (çift stok/finans hareketi yok).
ALTER TABLE "expected_delivery" ALTER COLUMN "counterpartyId" DROP NOT NULL;
ALTER TABLE "expected_delivery" ADD COLUMN "shipmentNo" TEXT;
ALTER TABLE "expected_delivery" ADD COLUMN "senderName" TEXT;
ALTER TABLE "expected_delivery" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'FINANS';
ALTER TABLE "expected_delivery" ADD COLUMN "externalRef" TEXT;
ALTER TABLE "expected_delivery" ADD COLUMN "stockOwner" TEXT NOT NULL DEFAULT 'FINANS';
ALTER TABLE "expected_delivery" ADD COLUMN "rejectedAt" TIMESTAMP(3);
UPDATE "expected_delivery" d SET "shipmentNo" = 'SV-' || lpad(x.n::text, 6, '0')
  FROM (SELECT "id", row_number() OVER (PARTITION BY "tenantId" ORDER BY "createdAt", "id") AS n FROM "expected_delivery") x WHERE x."id" = d."id";
ALTER TABLE "expected_delivery" ALTER COLUMN "shipmentNo" SET NOT NULL;
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_shipment_no UNIQUE ("tenantId", "shipmentNo");
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_shipment_fmt CHECK ("shipmentNo" ~ '^SV-[0-9]{6}$');
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_source CHECK ("source" IN ('FINANS', 'HOLY_CUP_MASTER') AND ("source" = 'FINANS') = ("externalRef" IS NULL));
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_stock_owner CHECK ("stockOwner" IN ('FINANS', 'EXTERNAL') AND ("stockOwner" = 'EXTERNAL' OR "counterpartyId" IS NOT NULL) AND ("source" = 'FINANS' OR "stockOwner" = 'EXTERNAL'));
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_sender CHECK ("counterpartyId" IS NOT NULL OR "warehouseId" IS NOT NULL OR "senderName" IS NOT NULL);
CREATE UNIQUE INDEX ed_external_once ON "expected_delivery"("tenantId", "source", "externalRef") WHERE "externalRef" IS NOT NULL;
ALTER TABLE "expected_delivery" DROP CONSTRAINT ed_status;
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_status CHECK ("status" IN ('EXPECTED', 'PARTIAL', 'RECEIVED', 'REJECTED', 'CANCELLED'));
ALTER TABLE "expected_delivery" DROP CONSTRAINT ed_received;
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_received CHECK (("status" = 'RECEIVED') = ("receivedAt" IS NOT NULL) AND ("receiptId" IS NULL OR "stockOwner" = 'FINANS'));
ALTER TABLE "expected_delivery_line" ADD COLUMN "damagedQty" DECIMAL(18,3) NOT NULL DEFAULT 0;
ALTER TABLE "expected_delivery_line" ADD COLUMN "excessQty" DECIMAL(18,3) NOT NULL DEFAULT 0;
ALTER TABLE "expected_delivery_line" ADD CONSTRAINT edl_extra CHECK ("damagedQty" >= 0 AND "excessQty" >= 0);

-- Teslim alma işlemi (bir teslimatta kısmi teslimle birden çok olabilir). Doğrulama yöntemi ve teslim alan kişi saklanır.
CREATE TABLE "delivery_receipt" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "deliveryId" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "outcome" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "receivedByUserId" UUID NOT NULL,
  "receivedByEmployeeId" UUID,
  "operatorUserId" UUID NOT NULL,
  "deviceId" UUID,
  "goodsReceiptId" UUID,
  "reviewItemId" UUID,
  "documentId" UUID,
  "note" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "delivery_receipt_pkey" PRIMARY KEY ("id"),
  CONSTRAINT dr_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT dr_seq UNIQUE ("tenantId", "deliveryId", "seq"),
  CONSTRAINT dr_key UNIQUE ("tenantId", "idempotencyKey"),
  CONSTRAINT dr_outcome CHECK ("outcome" IN ('FULL', 'WITH_DIFF', 'PARTIAL', 'REJECTED')),
  CONSTRAINT dr_method CHECK ("method" IN ('NFC_PIN', 'QR_PIN', 'PERSONAL_DEVICE', 'CENTER')),
  CONSTRAINT dr_note CHECK ("note" IS NULL OR length("note") <= 500)
);
ALTER TABLE "delivery_receipt" ADD CONSTRAINT dr_delivery_fk FOREIGN KEY ("tenantId", "deliveryId") REFERENCES "expected_delivery"("tenantId", "id");
ALTER TABLE "delivery_receipt" ADD CONSTRAINT dr_receipt_fk FOREIGN KEY ("tenantId", "goodsReceiptId") REFERENCES "goods_receipt"("tenantId", "id");
CREATE UNIQUE INDEX dr_goods_once ON "delivery_receipt"("tenantId", "goodsReceiptId") WHERE "goodsReceiptId" IS NOT NULL;
CREATE TABLE "delivery_receipt_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "receiptId" UUID NOT NULL,
  "lineId" UUID NOT NULL,
  "acceptedQty" DECIMAL(18,3) NOT NULL,
  "damagedQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
  "excessQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
  "missingQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
  CONSTRAINT "delivery_receipt_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT drl_qty CHECK ("acceptedQty" >= 0 AND "damagedQty" >= 0 AND "excessQty" >= 0 AND "missingQty" >= 0)
);
ALTER TABLE "delivery_receipt_line" ADD CONSTRAINT drl_receipt_fk FOREIGN KEY ("tenantId", "receiptId") REFERENCES "delivery_receipt"("tenantId", "id");
CREATE INDEX drl_receipt_idx ON "delivery_receipt_line"("tenantId", "receiptId");

-- Teslimat aşamaları (hazırlayan, depodan çıkaran, taşıyan, teslim alan, inceleme). Aşamalar isteğe bağlıdır.
CREATE TABLE "delivery_event" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "deliveryId" UUID NOT NULL,
  "stage" TEXT NOT NULL,
  "actorName" TEXT,
  "actorUserId" UUID,
  "note" TEXT,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdById" UUID,
  CONSTRAINT "delivery_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT de_stage CHECK ("stage" IN ('CREATED', 'PREPARED', 'DISPATCHED', 'CARRIED', 'RECEIVED', 'PARTIAL', 'REJECTED', 'REVIEWED', 'CANCELLED', 'REOPENED')),
  CONSTRAINT de_actor CHECK ("actorName" IS NULL OR length("actorName") BETWEEN 2 AND 80),
  CONSTRAINT de_note CHECK ("note" IS NULL OR length("note") <= 300)
);
ALTER TABLE "delivery_event" ADD CONSTRAINT de_delivery_fk FOREIGN KEY ("tenantId", "deliveryId") REFERENCES "expected_delivery"("tenantId", "id");
CREATE INDEX de_delivery_idx ON "delivery_event"("tenantId", "deliveryId", "at");

ALTER TABLE "nfc_read" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_receipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_receipt_line" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_event" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "nfc_read" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "delivery_receipt" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "delivery_receipt_line" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "delivery_event" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT ON "nfc_read", "delivery_receipt", "delivery_receipt_line", "delivery_event" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "nfc_read", "delivery_receipt", "delivery_receipt_line", "delivery_event" TO finans_backup;
  END IF;
END $$;
