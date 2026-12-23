-- Sistem zinciri F10 — tutar bazlı onay limiti. Ekleyici; mevcut veri değişmez.
-- NULL = sınırsız (bugünkü davranış). Değer verilirse kullanıcı yalnız bu tutara kadar olan işlemleri onaylar ve
-- doğrudan gider/ödeme kaydı girer; üstü daha yüksek limitli bir onaylayıcıya kalır (kayıt bekler, kesinleşmez).
ALTER TABLE "app_user"
  ADD COLUMN "approvalLimit" NUMERIC(18, 2),
  ADD CONSTRAINT app_user_approval_limit_chk CHECK ("approvalLimit" IS NULL OR "approvalLimit" >= 0);
