'use client';
import { tl } from '@/lib/format';
import { Money } from '@/components/ui';

export const CP_KIND_LABEL = { CUSTOMER: 'Müşteri', SUPPLIER: 'Tedarikçi', BOTH: 'Müşteri ve tedarikçi' } as const;

export const BUCKETS = ['notDue', 'd1_30', 'd31_60', 'd61_90', 'd90p'] as const;
export type Bucket = (typeof BUCKETS)[number];
export const BUCKET_LABEL: Record<Bucket, string> = { notDue: 'Vadesi gelmemiş', d1_30: '1–30 gün', d31_60: '31–60 gün', d61_90: '61–90 gün', d90p: '90 günden fazla' };

export interface Aging {
  balance: string;
  open: string;
  advance: string;
  overdue: string;
  buckets: Record<Bucket, string>;
  oldestOverdueDays: number | null;
}

/** Yaşlandırma çubuğu: yalnız görsel özet; aynı rakamlar her zaman yanında metin/tablo olarak verilir */
export function AgingBar({ aging, label }: { aging: Aging; label: string }) {
  const open = Number(aging.open);
  if (!(open > 0)) return null;
  const desc = BUCKETS.filter((b) => Number(aging.buckets[b]) > 0).map((b) => `${BUCKET_LABEL[b]} ${tl(aging.buckets[b])}`).join(', ');
  return (
    <div className="dj-aging" role="img" aria-label={`${label}: ${desc}`}>
      {BUCKETS.map((b) => {
        const v = Number(aging.buckets[b]);
        return v > 0 ? <span key={b} data-b={b} style={{ flexGrow: v }} title={`${BUCKET_LABEL[b]}: ${tl(aging.buckets[b])}`} /> : null;
      })}
    </div>
  );
}

/** Kova tablosu (mobilde de okunur: iki sütun) */
export function AgingTable({ aging }: { aging: Aging }) {
  return (
    <div className="dj-table-wrap">
      <table className="dj-table">
        <tbody>
          {BUCKETS.map((b) => (
            <tr key={b}>
              <th scope="row" style={{ fontWeight: 500 }}><span className="dj-aging-key" data-b={b} aria-hidden /> {BUCKET_LABEL[b]}</th>
              <td className="num"><Money value={aging.buckets[b]} /></td>
            </tr>
          ))}
          {Number(aging.advance) > 0 ? (
            <tr><th scope="row" style={{ fontWeight: 500 }}>Avans / fazla ödeme</th><td className="num"><Money value={-Number(aging.advance)} /></td></tr>
          ) : null}
          <tr><th scope="row">Bakiye</th><td className="num"><strong><Money value={aging.balance} /></strong></td></tr>
        </tbody>
      </table>
    </div>
  );
}
