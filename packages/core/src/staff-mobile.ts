/**
 * Ara paket 09.24–09.29: mobil personel paneli, konum kontrollü mesai, günlük görevler ve sorumluluklar.
 * Saf işlevler; sunucu kendi kayıtlı şube koordinatıyla karar verir. Ham personel konumu hiçbir yerde saklanmaz.
 */

export interface GeoSetting {
  lat: number;
  lng: number;
  radiusM: number;
  maxAccuracyM: number;
  maxAgeSec: number;
}
export interface GeoSample {
  lat: number;
  lng: number;
  accuracy: number;
  /** Tarayıcının konumu ölçtüğü an (epoch ms) */
  sampledAt: number;
}
export type GeoResult = 'OK' | 'OUTSIDE' | 'LOW_ACCURACY' | 'STALE' | 'INVALID';

export const GEO_DEFAULTS = { radiusM: 75, maxAccuracyM: 30, maxAgeSec: 60 } as const;
export const GEO_LIMITS = { radiusM: [20, 1000], maxAccuracyM: [5, 200], maxAgeSec: [10, 300] } as const;

export function validCoord(lat: unknown, lng: unknown): boolean {
  return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

/** Büyük daire uzaklığı (metre) */
export function distanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Konum uygunluğu. Mesafe yarıçapa eşit veya küçükse uygundur; bildirilen hata payı yarıçapa EKLENMEZ.
 * Hata payı sınırı aşan, eski (ya da gelecekte) ölçüm kabul edilmez. Sahte konumun kesin tespiti iddia edilmez.
 */
export function geoDecision(setting: GeoSetting, sample: GeoSample, nowMs: number): { result: GeoResult; distanceM: number | null } {
  if (!validCoord(setting.lat, setting.lng) || !validCoord(sample.lat, sample.lng) || !(sample.accuracy >= 0) || !Number.isFinite(sample.sampledAt)) return { result: 'INVALID', distanceM: null };
  const age = (nowMs - sample.sampledAt) / 1000;
  if (age > setting.maxAgeSec || age < -5) return { result: 'STALE', distanceM: null };
  if (sample.accuracy > setting.maxAccuracyM) return { result: 'LOW_ACCURACY', distanceM: null };
  const d = distanceMeters(setting.lat, setting.lng, sample.lat, sample.lng);
  return { result: d <= setting.radiusM ? 'OK' : 'OUTSIDE', distanceM: d };
}

export const GEO_MESSAGE: Record<GeoResult | 'NO_DEVICE' | 'DEVICE_PENDING' | 'NOT_LINKED' | 'OFF' | 'NO_BRANCH', string> = {
  OK: 'Şubedesiniz',
  OUTSIDE: 'Şubeye ulaştığınızda mesainizi başlatabilirsiniz',
  LOW_ACCURACY: 'Konum doğrulanamadı',
  STALE: 'Konum doğrulanamadı',
  INVALID: 'Konum doğrulanamadı',
  NO_DEVICE: 'Bu telefon kayıtlı değil',
  DEVICE_PENDING: 'Telefon kaydınız merkez onayı bekliyor',
  NOT_LINKED: 'Hesabınız bir personel kaydına bağlı değil',
  OFF: 'Bu şubede telefonla mesai kapalı',
  NO_BRANCH: 'Bugün için mesai şubeniz belirlenemedi',
};

/** Yeni noktaya konum gönderen istemcinin değerini sunucuda kontrol et (koordinat yalnız bellekte işlenir). */
export function parseSample(x: unknown): GeoSample | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const s = { lat: Number(o.lat), lng: Number(o.lng), accuracy: Number(o.accuracy), sampledAt: Number(o.sampledAt) };
  if (!validCoord(s.lat, s.lng) || !Number.isFinite(s.accuracy) || s.accuracy < 0 || !Number.isFinite(s.sampledAt)) return null;
  return s;
}

// ------------------------------------------------------------------ günlük görevler (09.28)

export interface TaskRule {
  id: string;
  employeeId: string | null;
  title: string;
  /** Tek seferlik tarih veya haftanın günleri (1 = Pazartesi … 7 = Pazar) */
  date: string | null;
  weekdays: number[];
  startsOn: string;
  endsOn: string | null;
  active: boolean;
}

export function isoWeekday(date: string): number {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** O gün üretilecek kurallar. Aynı kural aynı gün için bir kez üretilir (veritabanında da benzersiz). */
export function rulesDue(rules: TaskRule[], date: string): TaskRule[] {
  return rules.filter((r) => {
    if (!r.active) return false;
    if (r.date) return r.date === date;
    if (date < r.startsOn || (r.endsOn && date > r.endsOn)) return false;
    return r.weekdays.includes(isoWeekday(date));
  });
}

export type TaskStatus = 'OPEN' | 'DONE' | 'PROBLEM' | 'CANCELLED';
export function taskProgress(tasks: { status: string }[]): { done: number; total: number; problem: number } {
  const live = tasks.filter((t) => t.status !== 'CANCELLED');
  return { done: live.filter((t) => t.status === 'DONE').length, total: live.length, problem: live.filter((t) => t.status === 'PROBLEM').length };
}

// ------------------------------------------------------------------ sorumluluk şablonları (09.27)

export type ResponsibilityKind = 'GOODS_RECEIPT' | 'STOCK_COUNT' | 'WASTE' | 'CASH' | 'CLEANING' | 'GENERAL' | 'OPENING' | 'CLOSING' | 'BAR' | 'STORAGE' | 'FLOOR' | 'SHIFT_LEAD';
export const RESPONSIBILITY_KIND_LABEL: Record<ResponsibilityKind, string> = {
  GOODS_RECEIPT: 'Mal kabulü',
  STOCK_COUNT: 'Sayım',
  WASTE: 'Fire bildirimi',
  CASH: 'Kasa',
  CLEANING: 'Temizlik ve düzen',
  GENERAL: 'Genel',
  OPENING: 'Açılış',
  CLOSING: 'Kapanış',
  BAR: 'Bar',
  STORAGE: 'Depo',
  FLOOR: 'Salon',
  SHIFT_LEAD: 'Vardiya sorumluluğu',
};
/** Sorumluluğun bağlı olduğu iş için gereken mevcut yetki; sorumluluk yetki VERMEZ, eksikse merkeze gösterilir. */
export const RESPONSIBILITY_NEEDS: Partial<Record<ResponsibilityKind, string>> = {
  GOODS_RECEIPT: 'Şube teslimatlarını görmek ve teslim almak için hızlı giriş veya şube hesabı',
  CASH: 'Kasa işlemleri yalnız şube kasası yetkisiyle yapılır; sorumluluk kasa yetkisi vermez',
};

/** Görev tanımı adına göre önerilen sorumluluklar (ayarlanabilir başlangıç; koda sabit kural değil, yalnız öneri) */
export function suggestResponsibilities(jobRoleName: string): { name: string; kind: ResponsibilityKind }[] {
  const n = jobRoleName.toLocaleLowerCase('tr-TR');
  const area = /bar/.test(n) ? 'Bar' : /mutfak|aşçı|asci|şef|sef/.test(n) ? 'Mutfak' : /depo/.test(n) ? 'Depo' : /kasa|kasiyer/.test(n) ? 'Kasa' : null;
  if (!area) return [];
  if (area === 'Kasa') return [{ name: 'Kasa açılış ve kapanışı', kind: 'CASH' }];
  return [
    { name: `${area} mal kabulü`, kind: 'GOODS_RECEIPT' },
    { name: `${area} sayımı`, kind: 'STOCK_COUNT' },
    { name: `${area} fire bildirimi`, kind: 'WASTE' },
  ];
}

export function cleanName(s: unknown, max = 80): string | null {
  if (typeof s !== 'string') return null;
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length >= 1 && t.length <= max ? t : null;
}

// ------------------------------------------------------------------ mesai durumu

export type DayState = 'WORKING' | 'LEAVE' | 'OFF' | 'PLANNED' | 'UNPLANNED';
export const DAY_STATE_LABEL: Record<DayState, string> = { WORKING: 'Çalışıyor', LEAVE: 'İzinli', OFF: 'Hafta tatili', PLANNED: 'Planlandı', UNPLANNED: 'Planlanmadı' };

/** Takvimde bir günün durumu: açık mesai varsa Çalışıyor, izin satırı İzinli, hafta tatili, vardiya varsa Planlandı. */
export function dayState(shifts: { kind: string }[], working: boolean): DayState {
  if (working) return 'WORKING';
  if (shifts.some((s) => s.kind === 'ANNUAL_LEAVE' || s.kind === 'OTHER_LEAVE' || s.kind === 'SICK_LEAVE')) return 'LEAVE';
  if (shifts.some((s) => s.kind === 'WORK')) return 'PLANNED';
  if (shifts.some((s) => s.kind === 'WEEKLY_OFF')) return 'OFF';
  return 'UNPLANNED';
}

/** Kabul edilen teslimat farkı: beklenen − kabul edilen (yalnız eksik/fazla olan satırlar) */
export function deliveryDiff(lines: { name: string; expected: number | null; received: number }[]): { name: string; expected: number; received: number; diff: number }[] {
  return lines.filter((l) => l.expected != null && Math.abs(l.received - l.expected) > 1e-9).map((l) => ({ name: l.name, expected: l.expected!, received: l.received, diff: Math.round((l.received - l.expected!) * 1000) / 1000 }));
}

/** "YYYY-AA-GGTSS:DD[:ss]" yerel duvar saatine dakika ekler (saat dilimi dönüşümü yapmaz) */
export function addMinutesIso(local: string, minutes: number): string {
  const s = local.length === 16 ? `${local}:00` : local.slice(0, 19);
  return new Date(Date.parse(`${s}Z`) + minutes * 60_000).toISOString().slice(0, 19);
}
