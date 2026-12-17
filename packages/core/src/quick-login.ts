/**
 * Paket 09.23: kişisel QR kart ve hızlı giriş için saf kurallar (PIN, kilit, kart numarası, vardiya penceresi,
 * giriş istatistikleri). Hiçbir fonksiyon gizli değer saklamaz veya günlüğe yazmaz.
 */

export const PIN_MIN = 4;
export const PIN_MAX = 6;

/** Kolay tahmin edilen PIN'ler: aynı rakam, ardışık artan/azalan, iki rakamın tekrarı ve yaygın yıl kalıpları */
export function pinProblem(pin: string): string | null {
  if (!/^\d+$/.test(pin)) return 'PIN yalnız rakamlardan oluşur';
  if (pin.length < PIN_MIN || pin.length > PIN_MAX) return `PIN ${PIN_MIN}–${PIN_MAX} haneli olmalı`;
  if (/^(\d)\1+$/.test(pin)) return 'Aynı rakamın tekrarı PIN olamaz (ör. 1111)';
  const d = [...pin].map(Number);
  const step = d[1] - d[0];
  if (Math.abs(step) === 1 && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return 'Ardışık rakamlar PIN olamaz (ör. 1234, 4321)';
  if (pin.length % 2 === 0 && pin.length >= 4 && pin === pin.slice(0, 2).repeat(pin.length / 2)) return 'Tekrarlanan iki rakam PIN olamaz (ör. 1212)';
  if (pin.length === 4 && /^(19|20)\d\d$/.test(pin)) return 'Yıl biçimindeki PIN kolay tahmin edilir (ör. 1990)';
  return null;
}

/** Başarısız deneme sayısına göre kilit süresi (dakika). 5. hatada 15 dk, 10. ve sonrası her 5 hatada 60 dk. */
export function cardLockMinutes(failedCount: number): number {
  if (failedCount < 5) return 0;
  if (failedCount < 10) return failedCount === 5 ? 15 : 0;
  return failedCount % 5 === 0 ? 60 : 0;
}

/** Kalan deneme hakkı (bir sonraki kilide kadar) */
export function attemptsLeft(failedCount: number): number {
  if (failedCount < 5) return 5 - failedCount;
  return 5 - (failedCount % 5);
}

const CARD_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Okunur kart numarası (gizli değil, destek için): DK-XXXX-XX. Karışan karakterler (0/O, 1/I) yok. */
export function cardNoFrom(bytes: Uint8Array): string {
  if (bytes.length < 6) throw new Error('Kart numarası için en az 6 bayt gerekir');
  const c = [...bytes.slice(0, 6)].map((b) => CARD_ALPHABET[b % CARD_ALPHABET.length]).join('');
  return `DK-${c.slice(0, 4)}-${c.slice(4, 6)}`;
}

/** 6 haneli etkinleştirme kodu (tek kullanımlık; ayrı kâğıtta verilir) */
export function activationCodeFrom(bytes: Uint8Array): string {
  if (bytes.length < 4) throw new Error('En az 4 bayt gerekir');
  const n = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return String(n % 1_000_000).padStart(6, '0');
}

/** Saat dilimindeki yerel an: 'YYYY-MM-DDTHH:MM' (vardiya saatleriyle aynı biçim) */
export function localNowIso(tz: string, now: Date = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function addMinutesIso(iso: string, minutes: number): string {
  const d = new Date(`${iso}:00Z`);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}

export interface ShiftWindowRow {
  startsAt: string; // 'YYYY-MM-DDTHH:MM' yerel
  endsAt: string;
}

/**
 * Kartla giriş vardiya penceresi: yayımlanmış bir çalışma vardiyasının başlangıcından `before` dk önce ile bitişinden
 * `after` dk sonrası arasında mı? Gece yarısını geçen vardiya bitiş anıyla doğru karşılaştırılır.
 */
export function withinShiftWindow(rows: ShiftWindowRow[], nowLocal: string, before = 60, after = 60): ShiftWindowRow | null {
  return rows.find((r) => addMinutesIso(r.startsAt, -before) <= nowLocal && nowLocal <= addMinutesIso(r.endsAt, after)) ?? null;
}

export type LoginMethod = 'PASSWORD' | 'CARD' | 'PASSKEY';

export interface LoginEventRow {
  method: LoginMethod;
  result: 'OK' | 'FAIL';
  reason: string | null;
  branchId: string | null;
  withinShift: boolean | null;
  durationMs: number | null;
  day: string; // 'YYYY-MM-DD' yerel
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * Giriş istatistikleri. Oranlar yalnız ölçülebilir payda varsa verilir (payda 0 ise null). Süre, istemcinin ölçtüğü
 * "kart okutma/sayfa açılışından girişe" süresidir; ölçülmeyen girişler süre ortancasına katılmaz.
 */
export function loginStats(events: LoginEventRow[]) {
  const methods: LoginMethod[] = ['CARD', 'PASSKEY', 'PASSWORD'];
  const ok = events.filter((e) => e.result === 'OK');
  const byMethod = methods.map((m) => {
    const all = events.filter((e) => e.method === m);
    const good = all.filter((e) => e.result === 'OK');
    const timed = good.map((e) => e.durationMs).filter((x): x is number => x != null);
    return { method: m, ok: good.length, fail: all.length - good.length, failRate: all.length ? (all.length - good.length) / all.length : null, medianMs: median(timed), timed: timed.length };
  });
  const reasons = new Map<string, number>();
  for (const e of events) if (e.result === 'FAIL') reasons.set(e.reason ?? 'UNKNOWN', (reasons.get(e.reason ?? 'UNKNOWN') ?? 0) + 1);
  const branches = new Map<string, { ok: number; fail: number; card: number; passkey: number; password: number; outsideShift: number }>();
  for (const e of events) {
    if (!e.branchId) continue;
    const b = branches.get(e.branchId) ?? { ok: 0, fail: 0, card: 0, passkey: 0, password: 0, outsideShift: 0 };
    if (e.result === 'OK') {
      b.ok++;
      if (e.method === 'CARD') b.card++;
      else if (e.method === 'PASSKEY') b.passkey++;
      else b.password++;
      if (e.withinShift === false) b.outsideShift++;
    } else b.fail++;
    branches.set(e.branchId, b);
  }
  const days = new Map<string, Record<LoginMethod, number>>();
  for (const e of ok) {
    const d = days.get(e.day) ?? { CARD: 0, PASSKEY: 0, PASSWORD: 0 };
    d[e.method]++;
    days.set(e.day, d);
  }
  const quick = ok.filter((e) => e.method !== 'PASSWORD').length;
  return {
    total: { ok: ok.length, fail: events.length - ok.length },
    /** Başarılı girişlerde kart + geçiş anahtarı payı (parolasız giriş oranı) */
    quickShare: ok.length ? quick / ok.length : null,
    byMethod,
    failReasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    byBranch: [...branches.entries()].map(([branchId, v]) => ({ branchId, ...v })),
    byDay: [...days.entries()].map(([day, v]) => ({ day, ...v })).sort((a, b) => a.day.localeCompare(b.day)),
    lockouts: events.filter((e) => e.reason === 'CARD_LOCKED_NOW').length,
  };
}
