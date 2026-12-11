-- Şubesiz satırların merkez/dağıtılmamış ayrımı.
-- NOT: Bileşik yabancı anahtarlar ve RLS SQL ile yönetilir; `prisma migrate dev`
-- otomatik farkı bunları silmeye çalışır. Yeni migration'ları elle yazın (bkz. README).
ALTER TABLE "journal_line" ADD COLUMN "allocation" TEXT;

ALTER TABLE "journal_line" ADD CONSTRAINT jl_allocation CHECK (
  ("branchId" IS NOT NULL AND "allocation" IS NULL) OR
  ("branchId" IS NULL AND "allocation" IN ('CENTER','UNALLOCATED'))
);
