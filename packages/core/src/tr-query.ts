/**
 * Türkçe soru çözümleme yardımcıları (kurala dayalı, yapay zekâ gerektirmez). Soru metni sorguya dönüşmez; yalnız
 * sabit tarih aralığı ve listeden seçilen ad eşleşmesi üretir.
 */
import { addDays } from './forecast';

/** Büyük/küçük harf ve Türkçe karakter farkını kaldırır */
export function trNorm(s: string): string {
  return s.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c').replace(/[âà]/g, 'a').replace(/[îì]/g, 'i').replace(/[ûù]/g, 'u').replace(/[^a-z0-9% ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface TrRange { from: string; to: string; label: string; kind: 'day' | 'week' | 'month' | 'year' | 'range'; future: boolean }

const MONTHS = ['ocak', 'subat', 'mart', 'nisan', 'mayis', 'haziran', 'temmuz', 'agustos', 'eylul', 'ekim', 'kasim', 'aralik'];
const MONTH_LABEL = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const NUM: Record<string, number> = { bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9, on: 10, onbir: 11, oniki: 12, yirmi: 20, otuz: 30, doksan: 90 };
const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthRangeOf = (y: number, m: number) => ({ from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` });
const dow = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;
const num = (w: string) => (/^\d+$/.test(w) ? Number(w) : NUM[w] ?? null);
// "ayin" (ayın) gibi ek almış kelimeler: "aralik ayi", "kasimda", "ekimde"
const monthIdx = (w: string) => MONTHS.findIndex((m) => w === m || (w.startsWith(m) && w.length - m.length <= 3));

/**
 * Tarih ifadesi → aralık. Desteklenen: bugün, dün, yarın, bu/geçen/önümüzdeki hafta, bu/geçen/gelecek ay, bu/geçen yıl,
 * son N gün/hafta/ay, önümüzdeki N gün, ay adı (+yıl), "15 kasım", "1-15 kasım", "geçen yılın aynı ayı".
 * Gelecek ifadeler future=true döner (gerçekleşen değil beklenen sorulur). Bulunamazsa null.
 */
export function parseTrRange(question: string, today: string): TrRange | null {
  const s = trNorm(question);
  const w = s.split(' ');
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const r = (from: string, to: string, label: string, kind: TrRange['kind'], future = false): TrRange => ({ from, to, label, kind, future });

  // Sayılı "son/önümüzdeki N gün/hafta/ay"
  for (let i = 0; i < w.length - 2; i++) {
    const n = num(w[i + 1]);
    const unit = w[i + 2];
    if (!n || n > 366) continue;
    if (w[i] === 'son' || w[i] === 'gecen') {
      if (/^gun/.test(unit)) return r(addDays(today, -(n - 1)), today, `Son ${n} gün`, 'range');
      if (/^hafta/.test(unit)) return r(addDays(today, -(7 * n - 1)), today, `Son ${n} hafta`, 'range');
      if (/^ay/.test(unit) && n <= 36) {
        const fy = new Date(Date.UTC(y, m - 1 - n, 1));
        const ty = new Date(Date.UTC(y, m - 1, 0));
        return r(fy.toISOString().slice(0, 10), ty.toISOString().slice(0, 10), `Son ${n} tamamlanmış ay`, 'range');
      }
    }
    if (w[i] === 'onumuzdeki' || w[i] === 'gelecek' || w[i] === 'sonraki') {
      if (/^gun/.test(unit)) return r(addDays(today, 1), addDays(today, n), `Önümüzdeki ${n} gün`, 'range', true);
      if (/^hafta/.test(unit)) return r(addDays(today, 1), addDays(today, 7 * n), `Önümüzdeki ${n} hafta`, 'range', true);
    }
  }

  // Gün aralığı ve tek gün: "1-15 kasım", "1 ile 15 kasım arası", "15 kasım"
  for (let i = 0; i < w.length; i++) {
    const mi = monthIdx(w[i]);
    if (mi < 0) continue;
    const yr = w[i + 1] && /^20\d\d$/.test(w[i + 1]) ? Number(w[i + 1]) : w[i - 1] && /^20\d\d$/.test(w[i - 1]) ? Number(w[i - 1]) : mi + 1 > m ? y - 1 : y;
    const d2 = w[i - 1] && /^\d{1,2}$/.test(w[i - 1]) ? Number(w[i - 1]) : null;
    const d1 = d2 !== null && w[i - 2] && /^\d{1,2}$/.test(w[i - 2]) ? Number(w[i - 2]) : d2 !== null && w[i - 2] === 'ile' && /^\d{1,2}$/.test(w[i - 3] ?? '') ? Number(w[i - 3]) : null;
    const ld = lastDay(yr, mi + 1);
    if (d1 !== null && d2 !== null && d1 >= 1 && d2 <= ld && d1 <= d2) {
      return r(`${yr}-${pad(mi + 1)}-${pad(d1)}`, `${yr}-${pad(mi + 1)}-${pad(d2)}`, `${d1}–${d2} ${MONTH_LABEL[mi]} ${yr}`, 'range');
    }
    if (d2 !== null && d2 >= 1 && d2 <= ld) {
      const d = `${yr}-${pad(mi + 1)}-${pad(d2)}`;
      return r(d, d, `${d2} ${MONTH_LABEL[mi]} ${yr}`, 'day', d > today);
    }
    const mr = monthRangeOf(yr, mi + 1);
    return r(mr.from, mr.to, `${MONTH_LABEL[mi]} ${yr}`, 'month', mr.from > today);
  }

  if (/\bbugun\b/.test(s)) return r(today, today, 'Bugün', 'day');
  if (/\bdun\b/.test(s)) return r(addDays(today, -1), addDays(today, -1), 'Dün', 'day');
  if (/\byarin\b/.test(s)) return r(addDays(today, 1), addDays(today, 1), 'Yarın', 'day', true);
  if (/(gecen|onceki) hafta/.test(s)) { const st = addDays(today, -dow(today) - 7); return r(st, addDays(st, 6), 'Geçen hafta', 'week'); }
  if (/(onumuzdeki|gelecek|sonraki) hafta/.test(s)) { const st = addDays(today, 7 - dow(today)); return r(st, addDays(st, 6), 'Önümüzdeki hafta', 'week', true); }
  if (/bu hafta|hafta ici|haftalik/.test(s)) { const st = addDays(today, -dow(today)); return r(st, addDays(st, 6), 'Bu hafta', 'week'); }
  if (/gecen yil(in)? ayni (ay|donem)/.test(s)) { const mr = monthRangeOf(y - 1, m); return r(mr.from, mr.to, `${MONTH_LABEL[m - 1]} ${y - 1}`, 'month'); }
  if (/(gecen|onceki) ay/.test(s)) { const pm = m === 1 ? 12 : m - 1; const py = m === 1 ? y - 1 : y; const mr = monthRangeOf(py, pm); return r(mr.from, mr.to, `${MONTH_LABEL[pm - 1]} ${py}`, 'month'); }
  if (/(onumuzdeki|gelecek|sonraki) ay/.test(s)) { const nm = m === 12 ? 1 : m + 1; const ny = m === 12 ? y + 1 : y; const mr = monthRangeOf(ny, nm); return r(mr.from, mr.to, `${MONTH_LABEL[nm - 1]} ${ny}`, 'month', true); }
  if (/(gecen|onceki) yil|gecen sene/.test(s)) return r(`${y - 1}-01-01`, `${y - 1}-12-31`, `${y - 1}`, 'year');
  if (/bu yil|bu sene|yil basindan/.test(s)) return r(`${y}-01-01`, today, `${y} (yıl başından bugüne)`, 'year');
  if (/bu ay|ay basindan|aylik/.test(s)) { const mr = monthRangeOf(y, m); return r(mr.from, today, `${MONTH_LABEL[m - 1]} ${y} (ay başından bugüne)`, 'month'); }
  return null;
}

/**
 * Listeden ad eşleştirme: sorudaki kelimeler aday adın anlamlı kelimeleriyle karşılaştırılır. En uzun eşleşen ad
 * seçilir; iki ad aynı güçte eşleşirse belirsiz sayılır (tahmin yapılmaz).
 */
export function matchName<T extends { id: string; names: string[] }>(question: string, candidates: T[]): { match: T | null; ambiguous: T[] } {
  const s = ` ${trNorm(question)} `;
  const scored: { c: T; score: number }[] = [];
  for (const c of candidates) {
    let best = 0;
    for (const n of c.names) {
      const k = trNorm(n);
      if (k.length < 3) continue;
      if (s.includes(` ${k} `) || s.includes(` ${k}`)) best = Math.max(best, k.length + 100);
      else {
        // Ekli kullanım: "kafede", "otoparkın" → kökün başı eşleşirse
        const words = k.split(' ').filter((x) => x.length >= 4);
        const hit = words.filter((x) => s.includes(` ${x}`)).length;
        if (words.length && hit === words.length) best = Math.max(best, words.join('').length);
      }
    }
    if (best) scored.push({ c, score: best });
  }
  if (!scored.length) return { match: null, ambiguous: [] };
  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((x) => x.score === scored[0].score);
  if (top.length > 1) return { match: null, ambiguous: top.map((x) => x.c) };
  return { match: top[0].c, ambiguous: [] };
}
