-- Paket 04: şube personeli rolü (yalnız kendi şubesinin vardiya, kasa devri, masraf ve belge işlemleri)
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'BRANCH_STAFF';
