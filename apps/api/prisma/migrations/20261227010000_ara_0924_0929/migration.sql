-- Ara paket 09.24–09.29: mobil personel paneli, kayıtlı kişisel telefon, konum kontrollü mesai, düzeltme talepleri,
-- Dijitai Pass kart envanteri ve devri, sorumluluk şablonları, zimmet isim listesi, günlük görevler ve beklenen
-- teslimat (mal kabulü görev bağlantısı). EKLEYİCİ: mevcut tablolara yalnız varsayılanlı sütun/dizin eklenir, mevcut
-- kayıt değişmez. Yeni şube özellikleri varsayılan KAPALI. Ham personel konumu hiçbir tabloda tutulmaz.

-- Şube ayarları: özellik anahtarları ve konum kontrolü (şube koordinatı merkez tarafından girilir)
ALTER TABLE "branch_setting" ADD COLUMN "staffMobileEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "branch_setting" ADD COLUMN "geoClockEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "branch_setting" ADD COLUMN "geoLat" DECIMAL(9,6);
ALTER TABLE "branch_setting" ADD COLUMN "geoLng" DECIMAL(9,6);
ALTER TABLE "branch_setting" ADD COLUMN "geoRadiusM" INTEGER NOT NULL DEFAULT 75;
ALTER TABLE "branch_setting" ADD COLUMN "geoMaxAccuracyM" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "branch_setting" ADD COLUMN "geoMaxAgeSec" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "branch_setting" ADD COLUMN "geoCheckOnEnd" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "branch_setting" ADD COLUMN "tasksEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_geo_limits CHECK ("geoRadiusM" BETWEEN 20 AND 1000 AND "geoMaxAccuracyM" BETWEEN 5 AND 200 AND "geoMaxAgeSec" BETWEEN 10 AND 300);
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_geo_coord CHECK (("geoLat" IS NULL) = ("geoLng" IS NULL) AND ("geoLat" IS NULL OR ("geoLat" BETWEEN -90 AND 90 AND "geoLng" BETWEEN -180 AND 180 AND NOT ("geoLat" = 0 AND "geoLng" = 0))));
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_geo_ready CHECK (NOT "geoClockEnabled" OR ("geoLat" IS NOT NULL AND "staffMobileEnabled"));

-- Kişisel telefon kaydı (09.24). Kişi başına tek ETKİN kayıt; ortak şube cihazından (branch_device) ayrı.
-- Merkez onayı veya merkezin çıkardığı süreli tek kullanımlık kayıt koduyla etkinleşir. Yalnız açık anahtar saklanır.
CREATE TABLE "personal_device" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "publicKey" TEXT,
  "codeHash" TEXT,
  "codeExpiresAt" TIMESTAMP(3),
  "requestedAt" TIMESTAMP(3),
  "decidedAt" TIMESTAMP(3),
  "decidedById" UUID,
  "lastUsedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "endedById" UUID,
  "endReason" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "personal_device_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pd_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT pd_status CHECK ("status" IN ('CODE_ISSUED', 'PENDING', 'ACTIVE', 'REJECTED', 'REVOKED', 'REPLACED', 'EXPIRED')),
  CONSTRAINT pd_label CHECK (length(btrim("label")) BETWEEN 2 AND 60),
  CONSTRAINT pd_key CHECK ("publicKey" IS NULL OR length("publicKey") BETWEEN 80 AND 400),
  CONSTRAINT pd_active_key CHECK ("status" NOT IN ('PENDING', 'ACTIVE') OR "publicKey" IS NOT NULL),
  CONSTRAINT pd_reason CHECK ("endReason" IS NULL OR "endReason" IN ('LOST', 'REPLACED', 'LEFT', 'MANUAL', 'REJECTED', 'BROWSER_RESET'))
);
ALTER TABLE "personal_device" ADD CONSTRAINT pd_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
ALTER TABLE "personal_device" ADD CONSTRAINT pd_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
CREATE UNIQUE INDEX pd_one_active ON "personal_device"("tenantId", "userId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX pd_one_pending ON "personal_device"("tenantId", "userId") WHERE "status" IN ('PENDING', 'CODE_ISSUED');
CREATE UNIQUE INDEX pd_code ON "personal_device"("codeHash") WHERE "codeHash" IS NOT NULL;
CREATE INDEX pd_user_idx ON "personal_device"("tenantId", "userId");

-- Gerçekleşen çalışma (work_record) kaynağı: yönetici girişi, telefonla mesai veya onaylı düzeltme. Aynı kişide
-- bitmemiş tek mesai; telefon girişinde istemci anahtarıyla tekrar gönderim tek kayıt bırakır.
ALTER TABLE "work_record" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'MANAGER';
ALTER TABLE "work_record" ADD COLUMN "startKey" TEXT;
ALTER TABLE "work_record" ADD COLUMN "endKey" TEXT;
ALTER TABLE "work_record" ADD COLUMN "reviewFlag" TEXT;
ALTER TABLE "work_record" ADD CONSTRAINT wr_source CHECK ("source" IN ('MANAGER', 'MOBILE', 'CORRECTION'));
ALTER TABLE "work_record" ADD CONSTRAINT wr_review_flag CHECK ("reviewFlag" IS NULL OR "reviewFlag" IN ('UNPLANNED', 'OTHER_BRANCH', 'ON_LEAVE', 'OFF_SCHEDULE'));
-- Telefonla açılan mesaide kişi başına tek açık kayıt. Yönetici girişli eski açık kayıtlar (geçmişte kapanmamış olabilir)
-- dizine dahil edilmez: canlı veride önceden var olan çift açık kayıt bu migration'ı bozmasın. Uygulama ayrıca danışma
-- kilidiyle kaynağı ne olursa olsun açık kayıt varken yeni telefon mesaisi açmaz.
CREATE UNIQUE INDEX wr_one_open ON "work_record"("tenantId", "employeeId") WHERE "status" = 'STARTED' AND "actualEnd" IS NULL AND "source" = 'MOBILE';
CREATE UNIQUE INDEX wr_start_key ON "work_record"("tenantId", "startKey") WHERE "startKey" IS NOT NULL;

-- Mesai olayı: telefonla başlatma/bitirme denemesi ve sonucu. Koordinat, mesafe, IP veya cihaz bilgisi YOK.
CREATE TABLE "clock_event" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "branchId" UUID,
  "action" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "workRecordId" UUID,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clock_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ce_action CHECK ("action" IN ('START', 'END')),
  CONSTRAINT ce_result CHECK ("result" IN ('OK', 'OUTSIDE', 'LOW_ACCURACY', 'STALE', 'INVALID', 'NO_DEVICE', 'DEVICE_PROOF', 'OFF', 'NO_BRANCH', 'ALREADY_OPEN', 'NOT_OPEN', 'REPEAT'))
);
ALTER TABLE "clock_event" ADD CONSTRAINT ce_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
CREATE INDEX ce_at_idx ON "clock_event"("tenantId", "at");

-- Mesai düzeltme talebi (09.25): doğrudan mesai açmaz/kapatmaz; başka bir yetkili karar verir.
CREATE TABLE "work_correction" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "workRecordId" UUID,
  "kind" TEXT NOT NULL,
  "claimedStart" TIMESTAMP(0),
  "claimedEnd" TIMESTAMP(0),
  "prevStart" TIMESTAMP(0),
  "prevEnd" TIMESTAMP(0),
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "requestedById" UUID NOT NULL,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedById" UUID,
  "decidedAt" TIMESTAMP(3),
  "decisionNote" TEXT,
  "resultRecordId" UUID,
  CONSTRAINT "work_correction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT wc_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT wc_kind CHECK ("kind" IN ('START', 'END', 'BOTH')),
  CONSTRAINT wc_status CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT wc_reason CHECK (length(btrim("reason")) BETWEEN 3 AND 300),
  CONSTRAINT wc_times CHECK (("kind" <> 'START' OR "claimedStart" IS NOT NULL) AND ("kind" <> 'END' OR "claimedEnd" IS NOT NULL) AND ("kind" <> 'BOTH' OR ("claimedStart" IS NOT NULL AND "claimedEnd" IS NOT NULL))),
  CONSTRAINT wc_not_self CHECK ("decidedById" IS NULL OR "decidedById" <> "requestedById")
);
ALTER TABLE "work_correction" ADD CONSTRAINT wc_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "work_correction" ADD CONSTRAINT wc_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE INDEX wc_branch_idx ON "work_correction"("tenantId", "branchId", "status");

-- Dijitai Pass (09.26): fiziksel kart envanteri. Görünen seri numarası erişim anahtarı DEĞİLDİR; kişi ve yetki
-- staff_login_card üzerindeki güncel atamadan gelir (her atama yeni gizli tanımlayıcı ve bağımsız PIN süreci).
CREATE TABLE "pass_card" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "serialNo" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'IN_STOCK',
  "note" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pass_card_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pc_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT pc_serial UNIQUE ("tenantId", "serialNo"),
  CONSTRAINT pc_serial_fmt CHECK ("serialNo" ~ '^DP-[0-9]{6}$'),
  CONSTRAINT pc_status CHECK ("status" IN ('IN_STOCK', 'ASSIGNED', 'LOST', 'RETIRED'))
);
ALTER TABLE "pass_card" ADD CONSTRAINT pc_business_fk FOREIGN KEY ("tenantId", "businessId") REFERENCES "business"("tenantId", "id");
ALTER TABLE "staff_login_card" ADD COLUMN "passCardId" UUID;
ALTER TABLE "staff_login_card" ADD CONSTRAINT slc_pass_fk FOREIGN KEY ("tenantId", "passCardId") REFERENCES "pass_card"("tenantId", "id");
CREATE UNIQUE INDEX slc_pass_one_live ON "staff_login_card"("tenantId", "passCardId") WHERE "passCardId" IS NOT NULL AND "status" <> 'REVOKED';
ALTER TABLE "staff_login_card" DROP CONSTRAINT slc_reason;
ALTER TABLE "staff_login_card" ADD CONSTRAINT slc_reason CHECK (("status" = 'REVOKED') = ("revokeReason" IS NOT NULL) AND ("revokeReason" IS NULL OR "revokeReason" IN ('LOST','REPLACED','LEFT','MANUAL','RETURNED')));
ALTER TABLE "business" ADD COLUMN "passColor" TEXT;
ALTER TABLE "business" ADD CONSTRAINT business_pass_color CHECK ("passColor" IS NULL OR "passColor" ~ '^#[0-9A-Fa-f]{6}$');

-- Sorumluluk şablonu (09.27): görev tanımına bağlı, şubeye uyarlanabilir (branchId doluysa yalnız o şube)
CREATE TABLE "responsibility_template" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "jobRoleId" UUID,
  "branchId" UUID,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'GENERAL',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "responsibility_template_pkey" PRIMARY KEY ("id"),
  CONSTRAINT rt_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT rt_name CHECK (length(btrim("name")) BETWEEN 2 AND 80),
  CONSTRAINT rt_kind CHECK ("kind" IN ('GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE', 'CASH', 'CLEANING', 'GENERAL'))
);
ALTER TABLE "responsibility_template" ADD CONSTRAINT rt_role_fk FOREIGN KEY ("tenantId", "jobRoleId") REFERENCES "job_role"("tenantId", "id");
ALTER TABLE "responsibility_template" ADD CONSTRAINT rt_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE UNIQUE INDEX rt_unique ON "responsibility_template"("tenantId", COALESCE("jobRoleId", '00000000-0000-0000-0000-000000000000'::uuid), COALESCE("branchId", '00000000-0000-0000-0000-000000000000'::uuid), lower("name"));

-- Kişinin sorumluluğu. Yetki VERMEZ (finans, kullanıcı yönetimi, stok yetkisi ayrı).
CREATE TABLE "employee_responsibility" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "templateId" UUID,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'GENERAL',
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMP(3),
  "endedById" UUID,
  CONSTRAINT "employee_responsibility_pkey" PRIMARY KEY ("id"),
  CONSTRAINT er_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT er_name CHECK (length(btrim("name")) BETWEEN 2 AND 80),
  CONSTRAINT er_kind CHECK ("kind" IN ('GOODS_RECEIPT', 'STOCK_COUNT', 'WASTE', 'CASH', 'CLEANING', 'GENERAL'))
);
ALTER TABLE "employee_responsibility" ADD CONSTRAINT er_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "employee_responsibility" ADD CONSTRAINT er_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "employee_responsibility" ADD CONSTRAINT er_template_fk FOREIGN KEY ("tenantId", "templateId") REFERENCES "responsibility_template"("tenantId", "id");
CREATE UNIQUE INDEX er_live_once ON "employee_responsibility"("tenantId", "employeeId", "branchId", lower("name")) WHERE "endedAt" IS NULL;

-- Zimmet: yalnız isim listesi (adet, maliyet, seri no, durum, imza YOK)
CREATE TABLE "custody_item" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "custody_item_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ci_name CHECK (length(btrim("name")) BETWEEN 1 AND 80)
);
ALTER TABLE "custody_item" ADD CONSTRAINT ci_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
CREATE INDEX ci_employee_idx ON "custody_item"("tenantId", "employeeId");

-- Beklenen teslimat (09.29): merkez beklenen irsaliyeyi girer; şubedeki sorumlu kabul edilen miktarı girer, kabul
-- mevcut mal kabulü (goods_receipt) akışıyla bir kez oluşturulur. Fiyat ayrı yetkidir (bu tabloda yok).
CREATE TABLE "expected_delivery" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "businessId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "warehouseId" UUID,
  "counterpartyId" UUID NOT NULL,
  "waybillNo" TEXT NOT NULL,
  "waybillDate" DATE NOT NULL,
  "expectedDate" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'EXPECTED',
  "receiptId" UUID,
  "receivedById" UUID,
  "receivedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "expected_delivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ed_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT ed_status CHECK ("status" IN ('EXPECTED', 'RECEIVED', 'CANCELLED')),
  CONSTRAINT ed_received CHECK (("status" = 'RECEIVED') = ("receiptId" IS NOT NULL))
);
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "expected_delivery" ADD CONSTRAINT ed_receipt_fk FOREIGN KEY ("tenantId", "receiptId") REFERENCES "goods_receipt"("tenantId", "id");
CREATE UNIQUE INDEX ed_receipt_once ON "expected_delivery"("tenantId", "receiptId") WHERE "receiptId" IS NOT NULL;
CREATE INDEX ed_branch_idx ON "expected_delivery"("tenantId", "branchId", "status");
CREATE TABLE "expected_delivery_line" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "deliveryId" UUID NOT NULL,
  "lineNo" INTEGER NOT NULL,
  "itemId" UUID,
  "name" TEXT NOT NULL,
  "unit" TEXT,
  "expectedQty" DECIMAL(18,3) NOT NULL,
  "receivedQty" DECIMAL(18,3),
  CONSTRAINT "expected_delivery_line_pkey" PRIMARY KEY ("id"),
  CONSTRAINT edl_qty CHECK ("expectedQty" > 0 AND ("receivedQty" IS NULL OR "receivedQty" >= 0))
);
ALTER TABLE "expected_delivery_line" ADD CONSTRAINT edl_delivery_fk FOREIGN KEY ("tenantId", "deliveryId") REFERENCES "expected_delivery"("tenantId", "id");
CREATE INDEX edl_delivery_idx ON "expected_delivery_line"("tenantId", "deliveryId");

-- Günlük görevler (09.28): kural (tek seferlik/haftalık) ve gün örneği. Aynı kural aynı gün bir kez üretilir;
-- teslimata bağlı görev yalnız teslim kaydedilince tamamlanır.
CREATE TABLE "staff_task_rule" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "employeeId" UUID,
  "responsibilityId" UUID,
  "title" TEXT NOT NULL,
  "date" DATE,
  "weekdays" INTEGER[] NOT NULL DEFAULT '{}',
  "startsOn" DATE NOT NULL,
  "endsOn" DATE,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_task_rule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT str_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT str_title CHECK (length(btrim("title")) BETWEEN 2 AND 120),
  CONSTRAINT str_when CHECK (("date" IS NOT NULL) <> (cardinality("weekdays") > 0)),
  CONSTRAINT str_weekdays CHECK ("weekdays" <@ ARRAY[1,2,3,4,5,6,7])
);
ALTER TABLE "staff_task_rule" ADD CONSTRAINT str_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "staff_task_rule" ADD CONSTRAINT str_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
CREATE TABLE "staff_task" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "employeeId" UUID,
  "ruleId" UUID,
  "responsibilityId" UUID,
  "date" DATE NOT NULL,
  "title" TEXT NOT NULL,
  "linkType" TEXT,
  "linkId" UUID,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "note" TEXT,
  "doneAt" TIMESTAMP(3),
  "doneById" UUID,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_task_pkey" PRIMARY KEY ("id"),
  CONSTRAINT st_status CHECK ("status" IN ('OPEN', 'DONE', 'PROBLEM', 'CANCELLED')),
  CONSTRAINT st_link CHECK (("linkType" IS NULL) = ("linkId" IS NULL) AND ("linkType" IS NULL OR "linkType" IN ('DELIVERY'))),
  CONSTRAINT st_note CHECK ("note" IS NULL OR length("note") <= 300)
);
ALTER TABLE "staff_task" ADD CONSTRAINT st_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
ALTER TABLE "staff_task" ADD CONSTRAINT st_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "staff_task" ADD CONSTRAINT st_rule_fk FOREIGN KEY ("tenantId", "ruleId") REFERENCES "staff_task_rule"("tenantId", "id");
CREATE UNIQUE INDEX st_rule_day ON "staff_task"("tenantId", "ruleId", "date") WHERE "ruleId" IS NOT NULL;
CREATE UNIQUE INDEX st_link_once ON "staff_task"("tenantId", "linkType", "linkId") WHERE "linkId" IS NOT NULL;
CREATE INDEX st_branch_day ON "staff_task"("tenantId", "branchId", "date");

-- Bildirim türü: personel işleri (görev sorunu, cihaz talebi, mesai düzeltmesi, teslimat)
ALTER TABLE "notification" DROP CONSTRAINT notification_kind;
ALTER TABLE "notification" ADD CONSTRAINT notification_kind CHECK ("kind" IN ('DUE_REMINDER','OVERDUE','ESCALATION','EXPECTED_INVOICE','DIGEST','TEST','SYSTEM','SCHEDULE','STAFF'));

ALTER TABLE "personal_device" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clock_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_correction" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pass_card" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "responsibility_template" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "employee_responsibility" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "custody_item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expected_delivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expected_delivery_line" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "staff_task_rule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "staff_task" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "personal_device" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "clock_event" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "work_correction" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "pass_card" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "responsibility_template" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "employee_responsibility" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "custody_item" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "expected_delivery" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "expected_delivery_line" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "staff_task_rule" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "staff_task" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "personal_device", "work_correction", "pass_card", "responsibility_template", "employee_responsibility", "expected_delivery", "expected_delivery_line", "staff_task_rule", "staff_task" TO finans_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "custody_item" TO finans_app;
    GRANT SELECT, INSERT ON "clock_event" TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "personal_device", "clock_event", "work_correction", "pass_card", "responsibility_template", "employee_responsibility", "custody_item", "expected_delivery", "expected_delivery_line", "staff_task_rule", "staff_task" TO finans_backup;
  END IF;
END $$;
