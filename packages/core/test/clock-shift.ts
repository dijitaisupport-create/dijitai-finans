/**
 * Paket 10.1 — takvim determinizmi denetimi. Yalnız TEST_NOW ortam değişkeni verildiğinde etkindir: süreç saatini
 * (Date) verilen ana kaydırır ve saat akmaya devam eder (süre ölçen testler bozulmaz). Örnek:
 *   TEST_NOW=2026-12-20T23:59:30+03:00 pnpm exec vitest run   (pazar, gece yarısına 30 sn)
 * Not: PostgreSQL'in now() saati kaydırılmaz; API testlerinde veritabanı saatini kullanan karşılaştırmalar ayrıca değerlendirilir.
 */
if (process.env.TEST_NOW) {
  const target = new Date(process.env.TEST_NOW).getTime();
  if (Number.isNaN(target)) throw new Error(`TEST_NOW geçersiz: ${process.env.TEST_NOW}`);
  const Real = Date;
  const offset = target - Real.now();
  class ShiftedDate extends Real {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(Real.now() + offset);
      else super(...(args as [string | number | Date]));
    }
    static now() {
      return Real.now() + offset;
    }
  }
  globalThis.Date = ShiftedDate as DateConstructor;
}
