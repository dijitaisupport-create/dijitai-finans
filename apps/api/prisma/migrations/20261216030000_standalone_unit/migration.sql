-- Firmasız nakit birimi: bir firmaya/şirkete bağlı olmayan, yalnız nakit giriş-çıkışı izlenen yer (ör. lunapark).
-- Yönetim birimi olarak tutulur; hukuki kişi eşlemesi beklenmez, resmî çıktı üretilmez.
ALTER TABLE "business" ADD COLUMN "standalone" BOOLEAN NOT NULL DEFAULT false;
