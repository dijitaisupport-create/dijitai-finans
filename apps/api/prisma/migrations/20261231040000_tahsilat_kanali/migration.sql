-- F3 (sistem zinciri) — yemek kartı ve online platform tahsilatı. Ekleyici; mevcut veri değişmez.
-- Bekleyen POS hesabı bir "tahsilat kanalı" olur: CARD (kart POS, mevcut hesapların hepsi), MEAL_CARD (yemek kartı şirketi),
-- ONLINE (online sipariş platformu). Satış günü kanal hesabına alacak olarak yazılır, banka girişiyle kapanır, komisyon
-- bir kez gider olur. settlementDays: sözleşmedeki ödeme süresi (gün; boş = bilinmiyor, uydurulmaz).
ALTER TABLE "money_account"
  ADD COLUMN "collectionChannel" TEXT NOT NULL DEFAULT 'CARD',
  ADD COLUMN "settlementDays" INTEGER,
  ADD CONSTRAINT money_account_channel_chk CHECK ("collectionChannel" IN ('CARD', 'MEAL_CARD', 'ONLINE')),
  ADD CONSTRAINT money_account_channel_kind_chk CHECK ("collectionChannel" = 'CARD' OR kind = 'POS_PENDING'),
  ADD CONSTRAINT money_account_settlement_days_chk CHECK ("settlementDays" IS NULL OR ("settlementDays" BETWEEN 0 AND 120 AND kind = 'POS_PENDING'));
