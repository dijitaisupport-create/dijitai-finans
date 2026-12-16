-- Paket 03/7: kayıt satırlarını kayda göre okuma (kasa defteri karşı satırları, ters kayıt, belge eşleştirme).
-- Yalnız dizin; veri değişmez.
CREATE INDEX IF NOT EXISTS "journal_line_tenantId_journalId_idx" ON "journal_line" ("tenantId", "journalId");
