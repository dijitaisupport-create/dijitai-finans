-- Paket 09.23: kişisel QR kartla hızlı şube girişi, yetkili şube cihazı, geçiş anahtarı (WebAuthn), oturum kaydı ve
-- giriş hareketleri. Ekleyici; mevcut tablolar ve kayıtlar değişmez (branch_setting'e varsayılanı kapalı sütunlar eklenir).
-- Gizli değerlerin hiçbiri açık tutulmaz: kart kimliği, cihaz çerezi ve eşleştirme belirtecinin yalnız sha256 özeti,
-- PIN ve etkinleştirme kodunun yalnız scrypt özeti, cihazın yalnız açık anahtarı saklanır. Ham QR, PIN, parola,
-- oturum belirteci, görüntü, IP veya biyometrik veri yazılmaz.

-- Yetkili şube cihazı: merkez yöneticisi kısa ömürlü tek kullanımlık eşleştirme bağlantısı üretir; cihaz tarayıcıda
-- dışa aktarılamayan bir ECDSA P-256 anahtarı üretir ve açık anahtarını gönderir. Her kart okutmada sunucunun tek
-- kullanımlık sınamasını bu anahtarla imzalar. Cihaz çerezi (özeti secretHash) yalnız cihazı bulmaya yarar.
CREATE TABLE "branch_device" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "secretHash" TEXT,
  "publicKey" TEXT,
  "pairHash" TEXT,
  "pairExpiresAt" TIMESTAMP(3),
  "pairedAt" TIMESTAMP(3),
  "lastSeenAt" TIMESTAMP(3),
  "platform" TEXT,
  "lockedUntil" TIMESTAMP(3),
  "failResetAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "branch_device_pkey" PRIMARY KEY ("id"),
  CONSTRAINT bd_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT bd_secret UNIQUE ("secretHash"),
  CONSTRAINT bd_pair UNIQUE ("pairHash"),
  CONSTRAINT bd_label CHECK (length(btrim("label")) BETWEEN 2 AND 60),
  CONSTRAINT bd_platform CHECK ("platform" IS NULL OR length("platform") <= 40),
  CONSTRAINT bd_key CHECK ("publicKey" IS NULL OR length("publicKey") BETWEEN 80 AND 400),
  CONSTRAINT bd_paired CHECK (("secretHash" IS NULL) = ("publicKey" IS NULL))
);
ALTER TABLE "branch_device" ADD CONSTRAINT bd_branch_fk FOREIGN KEY ("tenantId", "branchId") REFERENCES "branch"("tenantId", "id");
CREATE INDEX bd_branch_idx ON "branch_device"("tenantId", "branchId");

-- Kişisel giriş kartı. Etkin bir giriş hesabına bağlı personel için üretilir; hesap veya izin açmaz.
-- status: ACTIVE etkin (PIN yoksa "etkinleştirme bekliyor", etkinleştirme süresi geçtiyse "süresi doldu"),
--         SUSPENDED askıda (geri alınabilir), REVOKED iptal (kalıcı; revokeReason LOST, REPLACED, LEFT, MANUAL)
CREATE TABLE "staff_login_card" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "cardNo" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "format" TEXT NOT NULL DEFAULT 'DJF1',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "pinHash" TEXT,
  "pinSetAt" TIMESTAMP(3),
  "activationHash" TEXT,
  "activationExpiresAt" TIMESTAMP(3),
  "lockedUntil" TIMESTAMP(3),
  "lockCount" INTEGER NOT NULL DEFAULT 0,
  "failResetAt" TIMESTAMP(3),
  "lastUsedAt" TIMESTAMP(3),
  "useCount" INTEGER NOT NULL DEFAULT 0,
  "issuedById" UUID,
  "suspendedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "revokedById" UUID,
  "revokeReason" TEXT,
  "revokeNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_login_card_pkey" PRIMARY KEY ("id"),
  CONSTRAINT slc_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT slc_token UNIQUE ("tokenHash"),
  CONSTRAINT slc_card_no UNIQUE ("tenantId", "cardNo"),
  CONSTRAINT slc_format CHECK ("format" IN ('DJF1')),
  CONSTRAINT slc_status CHECK ("status" IN ('ACTIVE','SUSPENDED','REVOKED')),
  CONSTRAINT slc_secret CHECK ("pinHash" IS NOT NULL OR "activationHash" IS NOT NULL OR "status" = 'REVOKED'),
  CONSTRAINT slc_revoked CHECK (("status" = 'REVOKED') = ("revokedAt" IS NOT NULL)),
  CONSTRAINT slc_suspended CHECK (("status" = 'SUSPENDED') = ("suspendedAt" IS NOT NULL)),
  CONSTRAINT slc_reason CHECK (("status" = 'REVOKED') = ("revokeReason" IS NOT NULL) AND ("revokeReason" IS NULL OR "revokeReason" IN ('LOST','REPLACED','LEFT','MANUAL'))),
  CONSTRAINT slc_counts CHECK ("lockCount" >= 0 AND "useCount" >= 0),
  CONSTRAINT slc_note CHECK ("revokeNote" IS NULL OR length("revokeNote") <= 300)
);
ALTER TABLE "staff_login_card" ADD CONSTRAINT slc_employee_fk FOREIGN KEY ("tenantId", "employeeId") REFERENCES "employee"("tenantId", "id");
ALTER TABLE "staff_login_card" ADD CONSTRAINT slc_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
-- Personel başına tek geçerli (etkin veya askıda) kart
CREATE UNIQUE INDEX slc_one_live ON "staff_login_card"("tenantId", "employeeId") WHERE "status" <> 'REVOKED';
CREATE INDEX slc_user_idx ON "staff_login_card"("tenantId", "userId");

-- Geçiş anahtarı (WebAuthn / passkey). Yalnız açık anahtar ve sayaç saklanır; biyometrik veri uygulamaya gelmez.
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

-- Oturum kaydı: her başarılı giriş tek satırdır (bir oturum iki yönteme yazılmaz). Oturum belirteci yalnız bu satırın
-- kimliğini taşır; çıkış, kilit, hareketsizlik, kart/cihaz iptali satırı kapatır ve belirteç geçersizleşir.
CREATE TABLE "login_session" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "method" TEXT NOT NULL,
  "branchId" UUID,
  "deviceId" UUID,
  "cardId" UUID,
  "requestId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "elevatedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "endReason" TEXT,
  CONSTRAINT "login_session_pkey" PRIMARY KEY ("id"),
  CONSTRAINT ls_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT ls_method CHECK ("method" IN ('PASSWORD','CARD','PASSKEY')),
  CONSTRAINT ls_end CHECK (("endedAt" IS NULL) = ("endReason" IS NULL)),
  CONSTRAINT ls_reason CHECK ("endReason" IS NULL OR "endReason" ~ '^[A-Z_]{2,40}$')
);
ALTER TABLE "login_session" ADD CONSTRAINT ls_user_fk FOREIGN KEY ("tenantId", "userId") REFERENCES "app_user"("tenantId", "id");
CREATE INDEX ls_user_idx ON "login_session"("tenantId", "userId") WHERE "endedAt" IS NULL;
CREATE INDEX ls_card_idx ON "login_session"("tenantId", "cardId") WHERE "endedAt" IS NULL;
CREATE INDEX ls_device_idx ON "login_session"("tenantId", "deviceId") WHERE "endedAt" IS NULL;
CREATE INDEX ls_created_idx ON "login_session"("tenantId", "createdAt");

-- Kart okutma isteği: uygulamada tek tarama = tek satır (istemcinin tarama anahtarı tekildir; kameranın art arda
-- kareleri ve ağ yeniden denemeleri aynı satırı döndürür). Kısa ömürlü, tek kullanımlık; cihaz, şube, müşteri ve
-- kartla bağlıdır. status: PENDING bekliyor, DONE oturum açıldı, ABANDONED vazgeçildi, EXPIRED süresi doldu,
-- SUPERSEDED aynı cihazda aynı kart yeniden okutuldu (yarım kalan sayılır).
CREATE TABLE "quick_login_request" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "cardId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "branchId" UUID,
  "deviceId" UUID,
  "scanKey" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "fails" INTEGER NOT NULL DEFAULT 0,
  "lastAttemptKey" TEXT,
  "lastAttemptOk" BOOLEAN,
  "sessionId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "quick_login_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT qlr_tenant_id UNIQUE ("tenantId", "id"),
  CONSTRAINT qlr_scan UNIQUE ("tenantId", "scanKey"),
  CONSTRAINT qlr_scan_key CHECK ("scanKey" ~ '^[A-Za-z0-9_-]{16,64}$'),
  CONSTRAINT qlr_attempt_key CHECK ("lastAttemptKey" IS NULL OR "lastAttemptKey" ~ '^[A-Za-z0-9_-]{16,64}$'),
  CONSTRAINT qlr_mode CHECK ("mode" IN ('PIN','ACTIVATE','PASSKEY')),
  CONSTRAINT qlr_status CHECK ("status" IN ('PENDING','DONE','ABANDONED','EXPIRED','SUPERSEDED')),
  CONSTRAINT qlr_done CHECK (("status" = 'DONE') = ("sessionId" IS NOT NULL)),
  CONSTRAINT qlr_fails CHECK ("fails" >= 0)
);
ALTER TABLE "quick_login_request" ADD CONSTRAINT qlr_card_fk FOREIGN KEY ("tenantId", "cardId") REFERENCES "staff_login_card"("tenantId", "id");
CREATE INDEX qlr_created_idx ON "quick_login_request"("tenantId", "createdAt");
CREATE UNIQUE INDEX qlr_one_pending ON "quick_login_request"("tenantId", "cardId", "deviceId") WHERE "status" = 'PENDING';

-- Giriş hareketi (sayaçların kaynağı ve güvenlik izi). kind:
--   SCAN_ACCEPTED kart okutma kabul, SCAN_REJECTED reddedilen kart, VERIFY_FAIL hatalı doğrulama,
--   LOGIN_OK yeni oturum, LOGIN_FAIL parola/geçiş anahtarı hatası, ABANDONED yarım kalan, LOCKED deneme sınırı,
--   SCREEN_LOCK ekran kilidi, RESUME kilit açma (yeni oturum değildir), STEP_UP yönetici doğrulaması, LOGOUT çıkış,
--   SESSION_END hareketsizlik/iptal ile kapanış, ADMIN yetkili işlemi (reason: CARD_ISSUE, CARD_SUSPEND, ...), ALERT uyarı
CREATE TABLE "login_event" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "method" TEXT,
  "reason" TEXT,
  "userId" UUID,
  "employeeId" UUID,
  "branchId" UUID,
  "deviceId" UUID,
  "cardId" UUID,
  "requestId" UUID,
  "sessionId" UUID,
  "actorId" UUID,
  "withinShift" BOOLEAN,
  "durationMs" INTEGER,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "login_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT le_kind CHECK ("kind" IN ('SCAN_ACCEPTED','SCAN_REJECTED','VERIFY_FAIL','LOGIN_OK','LOGIN_FAIL','ABANDONED','LOCKED','SCREEN_LOCK','RESUME','STEP_UP','LOGOUT','SESSION_END','ADMIN','ALERT')),
  CONSTRAINT le_method CHECK ("method" IS NULL OR "method" IN ('PASSWORD','CARD','PASSKEY')),
  CONSTRAINT le_reason CHECK ("reason" IS NULL OR "reason" ~ '^[A-Z_]{2,40}$'),
  CONSTRAINT le_duration CHECK ("durationMs" IS NULL OR "durationMs" BETWEEN 0 AND 600000)
);
CREATE INDEX le_at_idx ON "login_event"("tenantId", "at");
CREATE INDEX le_card_idx ON "login_event"("tenantId", "cardId", "at") WHERE "cardId" IS NOT NULL;
CREATE INDEX le_device_idx ON "login_event"("tenantId", "deviceId", "at") WHERE "deviceId" IS NOT NULL;
CREATE INDEX le_user_idx ON "login_event"("tenantId", "userId", "at") WHERE "userId" IS NOT NULL;

-- Şube bazlı özellik anahtarı (VARSAYILAN KAPALI) ve ortak cihaz süreleri
ALTER TABLE "branch_setting" ADD COLUMN "quickLoginEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "branch_setting" ADD COLUMN "cardShiftOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "branch_setting" ADD COLUMN "terminalLockMinutes" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "branch_setting" ADD COLUMN "terminalCloseMinutes" INTEGER NOT NULL DEFAULT 15;
ALTER TABLE "branch_setting" ADD CONSTRAINT bs_terminal_times CHECK ("terminalLockMinutes" BETWEEN 1 AND 30 AND "terminalCloseMinutes" BETWEEN 5 AND 240 AND "terminalCloseMinutes" > "terminalLockMinutes");

-- Giriş öncesi (müşteri bağlamı yokken) yalnız özet eşleşmesi; ayrıntı dönmez
CREATE OR REPLACE FUNCTION branch_device_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, "branchId" uuid, "branchName" text, label text, "publicKey" text, valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d."tenantId", d."branchId", b.name, d.label, d."publicKey", (d."revokedAt" IS NULL AND b.active)
  FROM "branch_device" d JOIN "branch" b ON b.id = d."branchId" AND b."tenantId" = d."tenantId"
  WHERE d."secretHash" = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION branch_device_lookup(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION branch_device_pair_lookup(p_hash text)
RETURNS TABLE (id uuid, "tenantId" uuid, "branchId" uuid, "branchName" text, label text, "publicKey" text, valid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d."tenantId", d."branchId", b.name, d.label, NULL::text,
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
ALTER TABLE "login_session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "quick_login_request" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "login_event" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "branch_device" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "staff_login_card" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "passkey_credential" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "login_session" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "quick_login_request" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
CREATE POLICY tenant_isolation ON "login_event" USING ("tenantId" = finans_current_tenant()) WITH CHECK ("tenantId" = finans_current_tenant());
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "branch_device", "staff_login_card", "passkey_credential", "login_session", "quick_login_request" TO finans_app;
    GRANT SELECT, INSERT ON "login_event" TO finans_app;
    GRANT EXECUTE ON FUNCTION branch_device_lookup(text), branch_device_pair_lookup(text), staff_card_lookup(text), passkey_lookup(text) TO finans_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_backup') THEN
    GRANT SELECT ON "branch_device", "staff_login_card", "passkey_credential", "login_session", "quick_login_request", "login_event" TO finans_backup;
  END IF;
END $$;
