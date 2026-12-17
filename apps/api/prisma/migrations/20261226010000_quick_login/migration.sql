-- Paket 09.23: kişisel QR kart, kısa PIN, yetkili şube cihazı, geçiş anahtarı (WebAuthn) ve giriş istatistikleri.
-- Ekleyici; mevcut tablolar ve kayıtlar değişmez (branch_setting'e varsayılanı kapalı bir sütun eklenir).
-- Gizli değerlerin hiçbiri açık tutulmaz: kart, cihaz ve eşleştirme belirteçlerinin yalnız sha256 özeti, PIN ve
-- etkinleştirme kodunun yalnız scrypt özeti saklanır.

-- Yetkili şube cihazı: merkez yöneticisi 15 dakikalık tek kullanımlık eşleştirme bağlantısı üretir; cihaz bağlantıyı
-- açınca sunucu cihaza uzun ömürlü, httpOnly bir cihaz çerezi verir (özeti secretHash).
CREATE TABLE "branch_device" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "secretHash" TEXT,
  "pairHash" TEXT,
  "pairExpiresAt" TIMESTAMP(3),
  "pairedAt" TIMESTAMP(3),
  "lastSeenAt" TIMESTAMP(3),
  "platform" TEXT,
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "branch_device_pkey" PRIMARY KEY ("id"),
  CONSTRAINT bd_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT bd_secret UNIQUE ("secretHash"),
  CONSTRAINT bd_pair UNIQUE ("pairHash"),
  CONSTRAINT bd_label CHECK (length(btrim("label")) BETWEEN 2 AND 60),
  CONSTRAINT bd_platform CHECK ("platform" IS NULL OR length("platform") <= 40)
);
ALTER TABLE "branch_device" ADD CONSTRAINT bd_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE INDEX bd_branch_idx ON "branch_device"("tenantId", "branchId");

-- Kişisel giriş kartı (QR). Personel kartına ve şube personeli hesabına bağlıdır; personel başına tek etkin kart.
-- status: ACTIVE etkin, REVOKED iptal, LOST kayıp, REPLACED yenisiyle değiştirildi
CREATE TABLE "staff_login_card" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "cardNo" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "pinHash" TEXT,
  "pinSetAt" TIMESTAMP(3),
  "activationHash" TEXT,
  "activationExpiresAt" TIMESTAMP(3),
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "lockedUntil" TIMESTAMP(3),
  "lockCount" INTEGER NOT NULL DEFAULT 0,
  "lastUsedAt" TIMESTAMP(3),
  "useCount" INTEGER NOT NULL DEFAULT 0,
  "issuedById" UUID,
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  "revokeNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_login_card_pkey" PRIMARY KEY ("id"),
  CONSTRAINT slc_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT slc_token UNIQUE ("tokenHash"),
  CONSTRAINT slc_card_no UNIQUE ("tenantId", "cardNo"),
  CONSTRAINT slc_status CHECK ("status" IN ('ACTIVE','REVOKED','LOST','REPLACED')),
  CONSTRAINT slc_secret CHECK ("pinHash" IS NOT NULL OR "activationHash" IS NOT NULL OR "status" <> 'ACTIVE'),
  CONSTRAINT slc_revoked CHECK (("status" = 'ACTIVE') = ("revokedAt" IS NULL)),
  CONSTRAINT slc_failed CHECK ("failedCount" >= 0 AND "lockCount" >= 0 AND "useCount" >= 0),
  CONSTRAINT slc_note CHECK ("revokeNote" IS NULL OR length("revokeNote") <= 300)
);
ALTER TABLE "staff_login_card" ADD CONSTRAINT slc_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "staff_login_card" ADD CONSTRAINT slc_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
CREATE UNIQUE INDEX slc_one_active ON "staff_login_card"("tenantId", "employeeId") WHERE "status" = 'ACTIVE';
CREATE INDEX slc_user_idx ON "staff_login_card"("tenantId", "userId");

-- Geçiş anahtarı (WebAuthn / passkey). Yalnız açık anahtar ve sayaç saklanır.
CREATE TABLE "passkey_credential" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "credentialId" TEXT NOT NULL,
  "publicKey" BYTEA NOT NULL,
  "counter" BIGINT NOT NULL DEFAULT 0,
  "transports" TEXT[] NOT NULL DEFAULT '{}',
  "deviceType" TEXT,
  "backedUp" BOOLEAN NOT NULL DEFAULT false,
  "label" TEXT NOT NULL,
  "lastUsedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "passkey_credential_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pk_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT pk_credential UNIQUE ("credentialId"),
  CONSTRAINT pk_label CHECK (length(btrim("label")) BETWEEN 1 AND 60)
);
ALTER TABLE "passkey_credential" ADD CONSTRAINT pk_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
CREATE INDEX pk_user_idx ON "passkey_credential"("tenantId", "userId");

-- Giriş olayı (istatistik ve güvenlik izi). IP, parola, PIN, belirteç veya cihaz çerezi yazılmaz.
CREATE TABLE "login_event" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID,
  "employeeId" UUID,
  "branchId" UUID,
  "deviceId" UUID,
  "cardId" UUID,
  "method" TEXT NOT NULL,
  "result" TEXT NOT NULL,
  "reason" TEXT,
  "withinShift" BOOLEAN,
  "durationMs" INTEGER,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "login_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT le_method CHECK ("method" IN ('PASSWORD','CARD','PASSKEY')),
  CONSTRAINT le_result CHECK ("result" IN ('OK','FAIL')),
  CONSTRAINT le_reason CHECK ("reason" IS NULL OR "reason" ~ '^[A-Z_]{2,40}$'),
  CONSTRAINT le_duration CHECK ("durationMs" IS NULL OR "durationMs" BETWEEN 0 AND 600000)
);
CREATE INDEX le_at_idx ON "login_event"("tenantId", "at");

-- Şube kart politikası: açıksa kartla giriş yalnız yayımlanmış vardiyanın 60 dk öncesinden 60 dk sonrasına kadar
ALTER TABLE "branch_setting" ADD COLUMN "cardShiftOnly" BOOLEAN NOT NULL DEFAULT false;

-- Giriş öncesi (müşteri bağlamı yokken) yalnız özet eşleşmesi; ayrıntı dönmez
CREATE OR REPLACE FUNCTION branch_device_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, "branchId" uuid, "branchName" text, label text, valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d."tenantId", d."branchId", b.name, d.label, (d."revokedAt" IS NULL AND b.active)
  FROM "branch_device" d JOIN "branch" b ON b.id = d."branchId" AND b."tenantId" = d."tenantId"
  WHERE d."secretHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION branch_device_lookup(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION branch_device_pair_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, "branchId" uuid, "branchName" text, label text, valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d."tenantId", d."branchId", b.name, d.label,
         (d."revokedAt" IS NULL AND d."secretHash" IS NULL AND d."pairExpiresAt" > now() AND b.active)
  FROM "branch_device" d JOIN "branch" b ON b.id = d."branchId" AND b."tenantId" = d."tenantId"
  WHERE d."pairHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION branch_device_pair_lookup(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION staff_card_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c."tenantId" FROM "staff_login_card" c WHERE c."tokenHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION staff_card_lookup(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION passkey_lookup(p_credential text)
RETURNS TABLE (id uuid, "tenantId" uuid, "userId" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, p."tenantId", p."userId" FROM "passkey_credential" p WHERE p."credentialId" = p_credential AND p."revokedAt" IS NULL LIMIT 1
$$;
REVOKE ALL ON FUNCTION passkey_lookup(text) FROM PUBLIC;

ALTER TABLE "branch_device" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "staff_login_card" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "passkey_credential" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "login_event" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "branch_device" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "staff_login_card" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "passkey_credential" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "login_event" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "branch_device", "staff_login_card", "passkey_credential" TO finans_app;
    GRANT SELECT, INSERT ON "login_event" TO finans_app;
    GRANT EXECUTE ON FUNCTION branch_device_lookup(text), branch_device_pair_lookup(text), staff_card_lookup(text), passkey_lookup(text) TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "branch_device", "staff_login_card", "passkey_credential", "login_event" TO finans_backup;
  END IF;
END $$;
