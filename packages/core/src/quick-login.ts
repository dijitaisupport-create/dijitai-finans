/**
 * Paket 09.23: kişisel QR kartla hızlı şube girişi için saf kurallar (kart biçimi, PIN, deneme sınırı, vardiya penceresi,
 * giriş hareketi sayaçları). Hiçbir fonksiyon gizli değer saklamaz veya günlüğe yazmaz.
 */

/** PIN tam 6 hane */
export const PIN_LENGTH = 6;

/** Kolay tahmin edilen PIN'ler: aynı rakam, ardışık artan/azalan, kısa kalıp tekrarı, yıl ve tarih biçimleri */
export function pinProblem(pin: string): string | null {
  if (!/^\d+$/.test(pin)) return 'PIN yalnız rakamlardan oluşur';
  if (pin.length !== PIN_LENGTH) return `PIN ${PIN_LENGTH} haneli olmalı`;
  if (/^(\d)\1+$/.test(pin)) return 'Aynı rakamın tekrarı PIN olamaz (ör. 111111)';
  const d = [...pin].map(Number);
  const step = d[1] - d[0];
  if (Math.abs(step) === 1 && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return 'Ardışık rakamlar PIN olamaz (ör. 123456, 654321)';
  if (pin === pin.slice(0, 2).repeat(3) || pin === pin.slice(0, 3).repeat(2)) return 'Tekrarlanan kalıp PIN olamaz (ör. 121212, 123123)';
  if (/^(\d)\1(\d)\2(\d)\3$/.test(pin)) return 'Çift rakam tekrarı PIN olamaz (ör. 112233)';
  if (/^(19|20)\d\d/.test(pin) || /(19|20)\d\d$/.test(pin)) return 'Yıl içeren PIN kolay tahmin edilir (ör. 199001, 012024)';
  const dd = Number(pin.slice(0, 2));
  const mm = Number(pin.slice(2, 4));
  if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) return 'Tarih biçimindeki PIN (GGAAYY) kolay tahmin edilir';
  return null;
}

/** Deneme sınırı: 10 dakika içinde 5 hatalı doğrulamada 15 dakika bekleme (kart, hesap ve cihaz bazında sunucuda) */
export const FAIL_WINDOW_MIN = 10;
export const FAIL_LIMIT = 5;
export const LOCK_MIN = 15;
/** Ortak cihaz için (farklı kişilerin toplam hatası): 10 dk'da 15 hata */
export const DEVICE_FAIL_LIMIT = 15;

/** Pencere içindeki hata sayısına göre kalan hak; 0 ise kilitlenir */
export function attemptsLeft(failsInWindow: number, limit = FAIL_LIMIT): number {
  return Math.max(0, limit - failsInWindow);
}

/** Uyarı: aynı kart veya cihaz 24 saatte ikinci kez kilitlenirse merkeze tek uyarı (aynı gün tekrar üretilmez) */
export function shouldAlert(locksIn24h: number): boolean {
  return locksIn24h >= 2;
}

/** Kart içeriği: sürümlü, opak, 256 bit rastgele kimlik. Ad, şube, PIN, bağlantı veya oturum bilgisi içermez. */
export const CARD_FORMAT = 'DJF1';
const CARD_RE = /^DJF1\.([A-Za-z0-9_-]{43})$/;

export function cardPayload(secretB64url: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secretB64url)) throw new Error('Kart kimliği 32 bayt base64url olmalı');
  return `${CARD_FORMAT}.${secretB64url}`;
}

/** Okutulan metin geçerli kart biçiminde mi? (boşluk ve satır sonu temizlenir; başka biçim reddedilir) */
export function parseCardPayload(text: string): string | null {
  const m = CARD_RE.exec((text ?? '').trim());
  return m ? m[0] : null;
}

const CARD_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Okunur kart numarası (gizli değil, destek için): DK-XXXX-XXXX. Karışan karakterler (0/O, 1/I) yok. */
export function cardNoFrom(bytes: Uint8Array): string {
  if (bytes.length < 8) throw new Error('Kart numarası için en az 8 bayt gerekir');
  const c = [...bytes.slice(0, 8)].map((b) => CARD_ALPHABET[b % CARD_ALPHABET.length]).join('');
  return `DK-${c.slice(0, 4)}-${c.slice(4, 8)}`;
}

/** Maskeli kart numarası: yalnız son dört hane görünür (ör. "•••• 7KQ2") */
export function maskCardNo(cardNo: string): string {
  const tail = cardNo.replace(/[^0-9A-Z]/g, '').slice(-4);
  return `•••• ${tail}`;
}

/** 6 haneli etkinleştirme kodu (tek kullanımlık, süreli; ayrı kâğıtta verilir) */
export function activationCodeFrom(bytes: Uint8Array): string {
  if (bytes.length < 4) throw new Error('En az 4 bayt gerekir');
  const n = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return String(n % 1_000_000).padStart(6, '0');
}

/** Kart durumu (ekranda): etkinleştirme bekliyor, aktif, askıda, süresi doldu, iptal */
export type CardState = 'AWAITING_ACTIVATION' | 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';
export function cardState(c: { status: string; pinHash?: string | null; hasPin?: boolean; activationExpiresAt: Date | string | null }, now: Date = new Date()): CardState {
  if (c.status === 'REVOKED') return 'REVOKED';
  if (c.status === 'SUSPENDED') return 'SUSPENDED';
  const hasPin = c.hasPin ?? !!c.pinHash;
  if (hasPin) return 'ACTIVE';
  const exp = c.activationExpiresAt ? new Date(c.activationExpiresAt) : null;
  return exp && exp > now ? 'AWAITING_ACTIVATION' : 'EXPIRED';
}
export const CARD_STATE_LABEL: Record<CardState, string> = { AWAITING_ACTIVATION: 'Etkinleştirme bekliyor', ACTIVE: 'Aktif', SUSPENDED: 'Askıda', EXPIRED: 'Süresi doldu', REVOKED: 'İptal' };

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

export interface MovementRequest {
  userId: string;
  status: 'PENDING' | 'DONE' | 'ABANDONED' | 'EXPIRED' | 'SUPERSEDED';
  expiresAt: Date | string;
}
export interface MovementEvent {
  kind: string;
  method: LoginMethod | null;
  reason: string | null;
  userId: string | null;
  durationMs: number | null;
  at: Date | string;
}
export interface MovementSession {
  userId: string;
  method: LoginMethod;
  /** Kart okutmasından sonra açılan oturum (PIN veya geçiş anahtarıyla doğrulanmış) */
  fromCard: boolean;
  createdAt: Date | string;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Yarım kalan: vazgeçilen, süresi dolan, aynı kartla yeniden okutulan ya da süresi geçmiş bekleyen tarama */
export function isAbandoned(r: MovementRequest, now: Date = new Date()): boolean {
  return r.status === 'ABANDONED' || r.status === 'EXPIRED' || r.status === 'SUPERSEDED' || (r.status === 'PENDING' && new Date(r.expiresAt) <= now);
}

/**
 * Giriş hareketi sayaçları (09.23 §3). Hepsi sunucudaki kayıtlardan hesaplanır:
 * - Kart okutma: kabul edilen tekil tarama (kart okutma isteği satırı; kareler ve yeniden denemeler tek satırdır)
 * - Başarılı kart girişi: kart sonrası doğrulamayla açılan yeni oturum (kilit açma ve yenileme hariç)
 * - Başarısız doğrulama: her hatalı PIN/etkinleştirme/geçiş anahtarı denemesi (VERIFY_FAIL)
 * - Yarım kalan, reddedilen kart (SCAN_REJECTED), tüm başarılı girişler (her oturum bir kez, tek yönteme)
 * Oranlar yalnız payda varsa verilir.
 */
export function loginMovements(input: { requests: MovementRequest[]; events: MovementEvent[]; sessions: MovementSession[]; now?: Date }) {
  const now = input.now ?? new Date();
  const { requests, events, sessions } = input;
  const cardOk = sessions.filter((s) => s.fromCard);
  const timed = events.filter((e) => e.kind === 'LOGIN_OK' && e.method === 'CARD' && e.durationMs != null).map((e) => e.durationMs!);
  const byMethod = (['CARD', 'PASSKEY', 'PASSWORD'] as LoginMethod[]).map((m) => ({ method: m, count: sessions.filter((s) => s.method === m).length }));
  const counters = {
    scans: requests.length,
    cardLogins: cardOk.length,
    failedVerifications: events.filter((e) => e.kind === 'VERIFY_FAIL').length,
    abandoned: requests.filter((r) => isAbandoned(r, now)).length,
    rejectedCards: events.filter((e) => e.kind === 'SCAN_REJECTED').length,
    allLogins: sessions.length,
  };
  const people = new Map<string, { userId: string; scans: number; cardLogins: number; failed: number; abandoned: number; otherLogins: number; lockouts: number; lastLoginAt: string | null }>();
  const person = (id: string) => {
    let p = people.get(id);
    if (!p) people.set(id, (p = { userId: id, scans: 0, cardLogins: 0, failed: 0, abandoned: 0, otherLogins: 0, lockouts: 0, lastLoginAt: null }));
    return p;
  };
  for (const r of requests) {
    const p = person(r.userId);
    p.scans++;
    if (isAbandoned(r, now)) p.abandoned++;
  }
  for (const s of sessions) {
    const p = person(s.userId);
    if (s.fromCard) p.cardLogins++;
    else p.otherLogins++;
    const at = new Date(s.createdAt).toISOString();
    if (!p.lastLoginAt || at > p.lastLoginAt) p.lastLoginAt = at;
  }
  for (const e of events) {
    if (!e.userId) continue;
    if (e.kind === 'VERIFY_FAIL') person(e.userId).failed++;
    if (e.kind === 'LOCKED') person(e.userId).lockouts++;
  }
  const reasons = new Map<string, number>();
  for (const e of events) if (e.kind === 'VERIFY_FAIL' || e.kind === 'SCAN_REJECTED' || e.kind === 'LOGIN_FAIL') reasons.set(e.reason ?? 'UNKNOWN', (reasons.get(e.reason ?? 'UNKNOWN') ?? 0) + 1);
  return {
    counters,
    byMethod,
    /** Başarılı girişlerde parolasız (kart + geçiş anahtarı) payı */
    passwordlessShare: sessions.length ? sessions.filter((s) => s.method !== 'PASSWORD').length / sessions.length : null,
    cardMedianMs: median(timed),
    cardTimed: timed.length,
    lockouts: events.filter((e) => e.kind === 'LOCKED').length,
    failReasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    people: [...people.values()],
  };
}
