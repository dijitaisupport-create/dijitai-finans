-- Paket 09.2/09.3: okuma kaydına ön işleme yöntemi ve tepe bellek (ekleyici; eski kod bu sütunları yok sayar).
ALTER TABLE "ocr_job" ADD COLUMN "peakRssMb" INTEGER, ADD COLUMN "prepMethod" TEXT;
