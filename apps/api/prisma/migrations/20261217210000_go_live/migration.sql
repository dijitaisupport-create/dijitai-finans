-- Paket 03/11: sisteme başlangıç tarihi (ör. 2027-01-01). Açılış bakiyeleri ve açık borç/alacaklar bu tarihte girilir.
ALTER TABLE "control_setting" ADD COLUMN "startDate" DATE;
