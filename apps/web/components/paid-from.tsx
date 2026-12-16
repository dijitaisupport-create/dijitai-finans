'use client';

/** Paket 08: masrafı ne ödedi. Yalnız “Şube kasası” şube kasasını azaltır; diğerleri merkezde borç olarak izlenir. */
export type PaidFrom = 'CASH' | 'COMPANY_CARD' | 'EMPLOYEE' | 'CREDIT';
export const PAID_FROM_SHORT: Record<PaidFrom, string> = { CASH: 'Kasadan', COMPANY_CARD: 'Şirket kartı', EMPLOYEE: 'Kendi cebinden', CREDIT: 'Veresiye' };
const OPTIONS: { value: PaidFrom; label: string; hint: string }[] = [
  { value: 'CASH', label: 'Şube kasasından', hint: 'Kasadaki para azalır' },
  { value: 'COMPANY_CARD', label: 'Şirket kartıyla', hint: 'Kasa değişmez; kart borcu merkezde izlenir' },
  { value: 'EMPLOYEE', label: 'Kendi cebimden', hint: 'Kasa değişmez; onaydan sonra size geri ödenir' },
  { value: 'CREDIT', label: 'Veresiye (sonra ödenecek)', hint: 'Kasa değişmez; tedarikçiye borç yazılır' },
];

export function PaidFromPicker({ value, onChange, hasCash, name = 'paidFrom' }: { value: PaidFrom | ''; onChange: (v: PaidFrom) => void; hasCash: boolean; name?: string }) {
  return (
    <fieldset className="dj-paid-from">
      <legend className="dj-field-label">Kim / ne ödedi?</legend>
      {OPTIONS.filter((o) => hasCash || o.value !== 'CASH').map((o) => (
        <label key={o.value} className="dj-check dj-paid-opt">
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span><strong>{o.label}</strong><span className="dj-small muted"> · {o.hint}</span></span>
        </label>
      ))}
    </fieldset>
  );
}
