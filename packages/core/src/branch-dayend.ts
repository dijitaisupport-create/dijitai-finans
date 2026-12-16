/**
 * Paket 08 — şube gün sonu bildirimi için saf kurallar: satış toplamı (nakit + cihaz bazında POS + diğer kanallar),
 * cihaz satırı doğrulaması, sayım anında beklenen kasa ve kaynak karşılaştırması. Veritabanı ve ağ erişimi yoktur.
 *
 * İlkeler:
 * - Boş (girilmedi) ile sıfır farklıdır. Her aktif cihaz için tutar ya da "bugün işlem yok" seçilmelidir.
 * - Cihaz tutarları cihaz raporundaki net tahsilattır; iade, ikram ve indirim yalnız izlenir, ikinci kez düşülmez.
 * - Online kanal POS toplamına dahilse ikinci kez eklenmez.
 * - POS tutarı fiziksel kasayı değiştirmez; beklenen kasa yalnız nakit hareketleriyle hesaplanır.
 */
import Decimal from 'decimal.js';
import { money } from './money';

export type OtherChannel = 'MEAL_CARD' | 'TRANSFER' | 'CREDIT' | 'ONLINE';
export const OTHER_CHANNEL_LABEL: Record<OtherChannel, string> = { MEAL_CARD: 'Yemek kartı', TRANSFER: 'Havale / EFT', CREDIT: 'Veresiye (açık hesap)', ONLINE: 'Online satış' };

export interface DayEndPosInput {
  terminalId: string;
  closeRef?: string | null;
  /** Girilmediyse null; "bugün işlem yok" seçildiyse noActivity */
  amount: string | null;
  noActivity?: boolean;
}
export interface DayEndOtherInput {
  channel: OtherChannel;
  amount: string;
  /** Yalnız ONLINE: tutar zaten bir POS cihazının toplamında mı (ör. sanal POS) */
  includedInPos?: boolean;
}
export interface DayEndInput {
  cashSales: string | null;
  pos: DayEndPosInput[];
  other: DayEndOtherInput[];
}
export interface DayEndTotals {
  cash: string;
  pos: string;
  /** Satışa eklenen diğer kanallar (POS'a dahil online hariç) */
  other: string;
  total: string;
  /** Yalnız bilgi: POS toplamında zaten bulunan online tutar */
  onlineInPos: string;
  byTerminal: { terminalId: string; amount: string; closes: number; noActivity: boolean }[];
}

export interface DayEndProblem {
  field: string;
  message: string;
}

/** Bildirimi doğrular: eksik cihaz, hem tutar hem "işlem yok", yinelenen kapanış referansı, boş nakit satış */
export function validateDayEnd(input: DayEndInput, activeTerminalIds: string[]): DayEndProblem[] {
  const out: DayEndProblem[] = [];
  if (input.cashSales === null || input.cashSales === undefined || String(input.cashSales).trim() === '') out.push({ field: 'cashSales', message: 'Nakit satış tutarını girin. Nakit satış yoksa 0 yazın.' });
  else if (money(input.cashSales).isNegative()) out.push({ field: 'cashSales', message: 'Nakit satış eksi olamaz' });
  const active = new Set(activeTerminalIds);
  const seen = new Map<string, Set<string>>();
  for (const [i, l] of input.pos.entries()) {
    if (!active.has(l.terminalId)) {
      out.push({ field: `pos.${i}`, message: 'Bu cihaz bu iş günü için şubede tanımlı değil' });
      continue;
    }
    const ref = (l.closeRef ?? '').trim();
    const refs = seen.get(l.terminalId) ?? new Set<string>();
    if (refs.has(ref)) out.push({ field: `pos.${i}`, message: ref ? `Aynı cihazda ${ref} kapanışı iki kez girildi` : 'Aynı cihazın birden fazla kapanışı için her birine ayrı rapor/batch numarası yazın' });
    refs.add(ref);
    seen.set(l.terminalId, refs);
    if (l.noActivity && l.amount !== null && l.amount !== undefined && String(l.amount).trim() !== '') out.push({ field: `pos.${i}`, message: '"Bugün işlem yok" seçilen cihaza tutar yazılmaz' });
    if (!l.noActivity && (l.amount === null || l.amount === undefined || String(l.amount).trim() === '')) out.push({ field: `pos.${i}`, message: 'Cihaz tutarını girin veya "Bugün işlem yok" seçin' });
    if (!l.noActivity && l.amount && money(l.amount).isNegative()) out.push({ field: `pos.${i}`, message: 'Cihaz tutarı eksi olamaz' });
  }
  for (const id of activeTerminalIds) if (!seen.has(id)) out.push({ field: `terminal.${id}`, message: 'Her cihaz için tutar girin veya "Bugün işlem yok" seçin' });
  for (const id of activeTerminalIds) {
    const lines = input.pos.filter((l) => l.terminalId === id);
    if (lines.length > 1 && lines.some((l) => l.noActivity)) out.push({ field: `terminal.${id}`, message: '"Bugün işlem yok" seçilen cihaza ayrıca kapanış girilmez' });
  }
  for (const [i, o] of input.other.entries()) {
    if (!money(o.amount).gt(0)) out.push({ field: `other.${i}`, message: 'Tutar sıfırdan büyük olmalı' });
    if (o.includedInPos && o.channel !== 'ONLINE') out.push({ field: `other.${i}`, message: 'Yalnız online satış POS toplamına dahil olarak işaretlenebilir' });
  }
  const ch = input.other.map((o) => o.channel);
  if (new Set(ch).size !== ch.length) out.push({ field: 'other', message: 'Her kanal bir kez girilir' });
  return out;
}

export function dayEndTotals(input: DayEndInput): DayEndTotals {
  const cash = money(input.cashSales ?? '0');
  const byT = new Map<string, { amount: Decimal; closes: number; noActivity: boolean }>();
  for (const l of input.pos) {
    const cur = byT.get(l.terminalId) ?? { amount: new Decimal(0), closes: 0, noActivity: false };
    if (l.noActivity) cur.noActivity = true;
    else {
      cur.amount = cur.amount.plus(money(l.amount ?? '0'));
      cur.closes++;
    }
    byT.set(l.terminalId, cur);
  }
  const pos = [...byT.values()].reduce((s, v) => s.plus(v.amount), new Decimal(0));
  let other = new Decimal(0);
  let onlineInPos = new Decimal(0);
  for (const o of input.other) {
    if (o.channel === 'ONLINE' && o.includedInPos) onlineInPos = onlineInPos.plus(money(o.amount));
    else other = other.plus(money(o.amount));
  }
  return {
    cash: cash.toFixed(2),
    pos: pos.toFixed(2),
    other: other.toFixed(2),
    total: cash.plus(pos).plus(other).toFixed(2),
    onlineInPos: onlineInPos.toFixed(2),
    byTerminal: [...byT.entries()].map(([terminalId, v]) => ({ terminalId, amount: v.amount.toFixed(2), closes: v.closes, noActivity: v.noActivity })),
  };
}

export interface CashMoveAfterCount {
  /** Kasadan çıkış (teslim, masraf) için OUT, giriş için IN */
  direction: 'IN' | 'OUT';
  amount: string;
}

/**
 * Sayım anında beklenen kasa: iş günü sonu defter bakiyesinden, sayımdan SONRA olmuş nakit hareketleri geri alınır.
 * Örnek: gün sonu bakiyesi 7.500, sayımdan sonra merkeze 20.000 teslim → sayım anında beklenen 27.500.
 * Sonradan gelen teslim kaydı geçmiş sayımda sahte fark oluşturmaz.
 */
export function expectedAtCount(endOfDayExpected: string, afterCount: CashMoveAfterCount[]): string {
  let v = money(endOfDayExpected);
  for (const m of afterCount) v = m.direction === 'OUT' ? v.plus(money(m.amount)) : v.minus(money(m.amount));
  return v.toFixed(2);
}

export type SourceCompareStatus = 'MATCH' | 'DIFFERENT' | 'NO_SOURCE';
/** Bildirilen satış ile başka kaynaktan (Genresman, merkez girişi) defterde olan satışın karşılaştırması */
export function compareSales(reported: string, recorded: string | null, tolerance = '0'): { status: SourceCompareStatus; difference: string | null } {
  if (recorded === null) return { status: 'NO_SOURCE', difference: null };
  const d = money(recorded).minus(money(reported));
  return { status: d.abs().lte(money(tolerance)) ? 'MATCH' : 'DIFFERENT', difference: d.toFixed(2) };
}
