'use client';
import { Money, StatusBadge, type Tone } from '@/components/ui';
import { date } from '@/lib/format';

/** Okunan alan: değer, 0–100 güven ve neden (sunucudaki fiş okuma kurallarından) */
export interface ReadField<T> { value: T | null; confidence: number; reason: string }
export interface ReadLine { name: string; quantity: string | null; unitPrice: string | null; total: string; vatRate: number | null; checked: boolean | null }
export interface ReceiptRead {
  vendorName: ReadField<string>; taxId: ReadField<string>; documentNo: ReadField<string>; date: ReadField<string>;
  lines: ReadField<ReadLine[]>; discount: ReadField<string>; vat: ReadField<{ rate: number; amount: string }[]>; vatTotal: ReadField<string>;
  total: ReadField<string>; paymentMethod: ReadField<'CASH' | 'CARD' | 'MEAL_CARD'>; attention: string[];
}
export const PAYMENT_LABEL: Record<string, string> = { CASH: 'Nakit', CARD: 'Kart', MEAL_CARD: 'Yemek kartı' };

/** Güven seviyesi: metin + ikon (renk tek başına anlam taşımaz) */
export function confidenceOf(f: { value: unknown; confidence: number }): { tone: Tone; label: string } {
  if (f.value === null || f.value === undefined) return { tone: 'neutral', label: 'Okunamadı' };
  if (f.confidence >= 85) return { tone: 'good', label: 'Emin' };
  if (f.confidence >= 60) return { tone: 'info', label: 'Kontrol edin' };
  return { tone: 'warning', label: 'Düşük güven' };
}

export function ConfidenceTag({ f }: { f: ReadField<unknown> | null | undefined }) {
  if (!f) return null;
  const c = confidenceOf(f);
  return <span title={f.reason}><StatusBadge tone={c.tone}>{c.label}{f.value !== null ? ` %${f.confidence}` : ''}</StatusBadge></span>;
}

/** Okunan diğer bilgiler: firma, VKN, satırlar, iskonto, KDV, genel toplam. Kaydedilmez; kontrol içindir. */
export function ReadDetails({ read }: { read: ReceiptRead }) {
  const lines = read.lines.value ?? [];
  const row = (label: string, f: ReadField<unknown>, v: React.ReactNode) => (
    <tr>
      <th scope="row">{label}</th>
      <td>
        <div className="dj-read-value">{f.value === null ? <span className="muted">—</span> : v} <ConfidenceTag f={f} /></div>
        <span className="dj-small muted dj-read-reason">{f.reason}</span>
      </td>
    </tr>
  );
  return (
    <div className="dj-read">
      <div className="dj-table-wrap">
        <table className="dj-table dj-read-table">
          <caption className="sr-only">Belgeden okunan alanlar</caption>
          <tbody>
            {row('Firma', read.vendorName, read.vendorName.value)}
            {row('VKN', read.taxId, read.taxId.value)}
            {row('Belge no', read.documentNo, read.documentNo.value)}
            {row('Belge tarihi', read.date, read.date.value ? date(read.date.value) : null)}
            {row('Ödeme', read.paymentMethod, read.paymentMethod.value ? PAYMENT_LABEL[read.paymentMethod.value] : null)}
            {row('İskonto', read.discount, <Money value={read.discount.value} />)}
            {row('KDV', read.vat, (read.vat.value ?? []).map((v) => <span key={v.rate} className="dj-read-vat">%{v.rate}: <Money value={v.amount} /></span>))}
            {row('Toplam KDV', read.vatTotal, <Money value={read.vatTotal.value} />)}
            {row('Genel toplam', read.total, <strong><Money value={read.total.value} /></strong>)}
          </tbody>
        </table>
      </div>
      {lines.length ? (
        <div className="dj-table-wrap">
          <table className="dj-table">
            <caption className="dj-small muted" style={{ textAlign: 'left' }}>Ürün satırları ({lines.length}) <ConfidenceTag f={read.lines} /></caption>
            <thead><tr><th>Ürün</th><th className="num">Miktar</th><th className="num">Birim fiyat</th><th className="num">KDV</th><th className="num">Tutar</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.name}{l.checked === false ? <> <StatusBadge tone="warning">Miktar × fiyat tutmuyor</StatusBadge></> : null}</td>
                  <td className="num">{l.quantity ? Number(l.quantity).toLocaleString('tr-TR') : '—'}</td>
                  <td className="num">{l.unitPrice ? <Money value={l.unitPrice} /> : '—'}</td>
                  <td className="num">{l.vatRate !== null ? `%${l.vatRate}` : '—'}</td>
                  <td className="num"><Money value={l.total} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="dj-small muted" style={{ margin: 0 }}>Ürün satırı okunamadı.</p>}
    </div>
  );
}

/** Paket 09.3: alan doğrulaması (sunucudaki core.validateDocument sonucu) */
export interface FieldCheck { key: string; label: string; value: string | null; confidence: number; engineConf: number | null; status: 'OK' | 'WARN' | 'MISSING'; messages: string[]; expected?: string; required: boolean }
export interface Validation { kind: string | null; fields: FieldCheck[]; crossChecks: { name: string; ok: boolean | null; message: string }[]; needsConfirm: string[]; notes: string[] }
const STATUS: Record<FieldCheck['status'], { tone: Tone; label: string }> = { OK: { tone: 'good', label: 'Doğrulandı' }, WARN: { tone: 'warning', label: 'Kontrol edin' }, MISSING: { tone: 'neutral', label: 'Okunamadı' } };
const isMoneyKey = (k: string) => ['subtotal', 'discount', 'vatAmounts', 'total', 'cashAmount', 'cardAmount', 'change'].includes(k);
export function fieldValue(f: { key: string; value: string | null }) {
  if (f.value === null) return <span className="muted">—</span>;
  if (isMoneyKey(f.key)) return <Money value={f.value} />;
  if (f.key === 'date') return date(f.value);
  return f.value;
}

/** Sarı uyarı: şüpheli veya okunamayan önemli alanlar. Değer kendiliğinden düzeltilmez; beklenen değer yalnız gösterilir. */
export function ValidationNotice({ v }: { v: Validation | null | undefined }) {
  if (!v) return null;
  const suspect = v.fields.filter((f) => f.status === 'WARN' || (f.required && f.status === 'MISSING'));
  if (!suspect.length) return null;
  return (
    <div className="dj-alert" data-tone="warning" role="status">
      <span aria-hidden style={{ fontWeight: 700 }}>!</span>
      <div style={{ flex: 1 }}>
      <strong>Şu bilgileri belgeyle karşılaştırın</strong>
      <ul className="dj-validation-list">
        {suspect.map((f) => (
          <li key={f.key}>
            <span className="dj-validation-label">{f.label}:</span> {fieldValue(f)}
            {f.expected ? <> · beklenen {fieldValue({ key: f.key, value: f.expected })}</> : null}
            <span className="dj-small dj-validation-msg">{f.messages.filter((m) => !/etiketinden|satırından$/.test(m)).join(' ')}</span>
          </li>
        ))}
      </ul>
      </div>
    </div>
  );
}

/** Tüm alanların doğrulama tablosu (test merkezi ve merkez ayrıntısı için) */
export function ValidationTable({ v, actual, onActual }: { v: Validation; actual?: Record<string, string>; onActual?: (key: string, value: string) => void }) {
  return (
    <div className="dj-table-wrap">
      <table className="dj-table dj-read-table">
        <caption className="sr-only">Alan bazında doğrulama</caption>
        <thead><tr><th>Alan</th><th>Okunan</th><th>Durum</th><th className="num">Güven</th>{onActual ? <th>Gerçek değer</th> : null}</tr></thead>
        <tbody>
          {v.fields.map((f) => (
            <tr key={f.key}>
              <th scope="row">{f.label}{f.required ? <span className="dj-small muted"> · önemli</span> : null}</th>
              <td>
                <div className="dj-read-value">{fieldValue(f)}{f.expected ? <span className="dj-small"> (beklenen {fieldValue({ key: f.key, value: f.expected })})</span> : null}</div>
                <span className="dj-small muted dj-read-reason">{f.messages.join(' ')}</span>
              </td>
              <td><StatusBadge tone={STATUS[f.status].tone}>{STATUS[f.status].label}</StatusBadge></td>
              <td className="num">{f.value === null ? '—' : `%${f.confidence}`}{f.engineConf !== null ? <span className="dj-small muted"> · motor %{f.engineConf}</span> : null}</td>
              {onActual ? <td><input aria-label={`${f.label} gerçek değer`} value={actual?.[f.key] ?? ''} onChange={(e) => onActual(f.key, e.target.value)} placeholder="Belgedeki değer" /></td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
