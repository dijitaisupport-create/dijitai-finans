import { Decimal, money, MoneyInput, percentChange } from './money';
import { LedgerKind } from './ledger';

/** Dönem içindeki satır toplamları (borç +, alacak −) */
export type KindTotals = Partial<Record<LedgerKind, MoneyInput>>;

export type MetricStatus = 'final' | 'provisional' | 'missing';

export interface Metric {
  value: string | null;
  status: MetricStatus;
  /** dönem toplamı mı, anlık bakiye mi */
  measure: 'period_total' | 'point_balance';
  note?: string;
}

export interface CoverageInput {
  /** Kapsamdaki gelir üreten işletmeler için maliyet kaynağı dönemin tamamında var mı */
  costsComplete: boolean;
  /** Banka ve kasa kaynakları güncel mi (son başarılı güncelleme dönem sonunu kapsıyor) */
  cashSourcesComplete: boolean;
  missingSources?: string[];
  /**
   * Paket 05 veri sağlığı: sonucu etkileyen eksikler (ör. bekleyen masraf onayı, işlenmemiş gelen fatura, eksik maaş
   * veya kira tahakkuku). Varsa yönetimsel sonuç "geçici" olur; tutar sıfırla tamamlanmaz.
   */
  resultGaps?: string[];
  /** Kapsamda dönem sonuna kadar hiç kayıt yok: göstergeler sıfır değil "eksik" gösterilir */
  noData?: boolean;
}

export interface SummaryMetrics {
  grossRevenue: Metric;
  returnsAndDiscounts: Metric;
  netRevenue: Metric;
  cogs: Metric;
  opex: Metric;
  costsAndExpenses: Metric;
  managementResult: Metric;
  availableCash: Metric;
  posPending: Metric;
  blocked: Metric;
  receivables: Metric;
  payables: Metric;
}

const d = (v: MoneyInput | undefined) => money(v ?? 0);

/**
 * Yönetimsel faaliyet sonucu = net faaliyet gelirleri − SMM − faaliyet giderleri.
 * flows: dönem içindeki satır toplamları; balances: dönem sonu itibarıyla bakiyeler.
 */
export function computeSummary(flows: KindTotals, balances: KindTotals, coverage: CoverageInput): SummaryMetrics {
  if (coverage.noData) {
    const miss = (measure: Metric['measure']): Metric => ({ value: null, status: 'missing', measure, note: 'Kapsamda henüz kayıt yok' });
    return {
      grossRevenue: miss('period_total'), returnsAndDiscounts: miss('period_total'), netRevenue: miss('period_total'), cogs: miss('period_total'),
      opex: miss('period_total'), costsAndExpenses: miss('period_total'), managementResult: miss('period_total'),
      availableCash: miss('point_balance'), posPending: miss('point_balance'), blocked: miss('point_balance'), receivables: miss('point_balance'), payables: miss('point_balance'),
    };
  }
  const gross = d(flows.REVENUE).neg();
  const contra = d(flows.CONTRA_REVENUE);
  const net = gross.minus(contra);
  const cogs = d(flows.COGS);
  const opex = d(flows.OPEX);
  const result = net.minus(cogs).minus(opex);
  const pt = (v: Decimal, status: MetricStatus = 'final', note?: string): Metric => ({ value: v.toFixed(2), status, measure: 'period_total', note });
  const pb = (v: Decimal, status: MetricStatus = 'final', note?: string): Metric => ({ value: v.toFixed(2), status, measure: 'point_balance', note });

  const costStatus: MetricStatus = coverage.costsComplete ? 'final' : 'provisional';
  const cashStatus: MetricStatus = coverage.cashSourcesComplete ? 'final' : 'provisional';
  const missingNote = coverage.missingSources?.length ? `Eksik kaynak: ${shortList(coverage.missingSources)}` : undefined;
  const gapNote = coverage.resultGaps?.length ? `Eksik veri: ${shortList(coverage.resultGaps)}` : undefined;
  const resultFinal = coverage.costsComplete && !coverage.resultGaps?.length;

  return {
    grossRevenue: pt(gross),
    returnsAndDiscounts: pt(contra),
    netRevenue: pt(net),
    cogs: coverage.costsComplete ? pt(cogs) : { value: cogs.toFixed(2), status: 'provisional', measure: 'period_total', note: 'Maliyet verisi eksik' },
    opex: pt(opex),
    costsAndExpenses: pt(cogs.plus(opex), costStatus),
    managementResult: resultFinal
      ? pt(result)
      : { value: result.toFixed(2), status: 'provisional', measure: 'period_total', note: [missingNote ?? (coverage.costsComplete ? undefined : 'Maliyet verisi eksik: sonuç kesin değil'), gapNote].filter(Boolean).join(' · ') },
    availableCash: pb(d(balances.CASH).plus(d(balances.BANK)), cashStatus, cashStatus === 'final' ? undefined : missingNote),
    posPending: pb(d(balances.POS_PENDING)),
    blocked: pb(d(balances.BLOCKED)),
    receivables: pb(d(balances.RECEIVABLE)),
    payables: pb(d(balances.PAYABLE).neg()),
  };
}

export interface ComparedValue {
  current: string;
  previous: string;
  difference: string;
  percent: string | null;
}

export function compare(current: MoneyInput, previous: MoneyInput): ComparedValue {
  const c = money(current);
  const p = money(previous);
  return { current: c.toFixed(2), previous: p.toFixed(2), difference: c.minus(p).toFixed(2), percent: percentChange(c, p) };
}

/** Uzun eksik listelerini kısaltır (gösterge notu okunur kalsın; tam liste veri sağlığı bölümünde) */
function shortList(items: string[], max = 3): string {
  return items.length > max ? `${items.slice(0, max).join(', ')} ve ${items.length - max} konu daha` : items.join(', ');
}
