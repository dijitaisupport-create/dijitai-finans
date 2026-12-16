-- Paket 07/6: ortaklar ve sermaye için defter türleri (ekleyici). Ayrı migration: yeni enum değeri aynı işlemde kullanılamaz.
-- EQUITY: sermaye ve dağıtılacak kâr (özkaynak); PARTNER: ortak cari hesabı (+ ortaktan alacak, − ortağa borç).
-- İkisi de faaliyet geliri/gideri değildir; yönetimsel sonuç hesabına girmez.
ALTER TYPE "LedgerKind" ADD VALUE IF NOT EXISTS 'EQUITY';
ALTER TYPE "LedgerKind" ADD VALUE IF NOT EXISTS 'PARTNER';
