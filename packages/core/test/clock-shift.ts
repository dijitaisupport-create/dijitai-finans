/**
 * Paket 10.1 — takvim determinizmi denetimi.
 *
 * 1) TEST_NOW ortam değişkeni verildiğinde süreç saatini (Date) verilen ana kaydırır; saat akmaya devam eder (süre
 *    ölçen testler bozulmaz). Örnek:
 *      TEST_NOW=2026-12-20T23:59:30+03:00 pnpm exec vitest run   (pazar, gece yarısına 30 sn)
 * 2) Tek bir test saati kendisi kaydırabilir: `globalThis.__testClock.set('2026-12-21T00:40:00+03:00')`, sonra
 *    `globalThis.__testClock.reset()`. Kaydırma yalnız ilk çağrıda kurulur; çağrılmazsa Date hiç değişmez.
 *
 * Not: PostgreSQL'in now() saati kaydırılmaz; veritabanı saatini kullanan karşılaştırmalar ayrıca değerlendirilir.
 */
const Real = Date;
let offset = 0;
let installed = false;

function install() {
  if (installed) return;
  installed = true;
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

function set(iso: string) {
  const target = new Real(iso).getTime();
  if (Number.isNaN(target)) throw new Error(`Saat geçersiz: ${iso}`);
  install();
  offset = target - Real.now();
}

const base = process.env.TEST_NOW;
if (base) set(base);

(globalThis as unknown as { __testClock: { set: (iso: string) => void; reset: () => void } }).__testClock = {
  set,
  reset: () => (base ? set(base) : (offset = 0)),
};
