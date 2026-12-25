'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, tl } from '@/lib/format';
import { Alert, Button, Dialog, Field, Loading, normalizeAmount } from '@/components/ui';

interface Plan { journalId: string; memo: string | null; date: string; dueDate: string | null; total: string; installments: { seq: number; dueDate: string; amount: string }[] }
type Row = { dueDate: string; amount: string };

const cents = (v: string) => Math.round(Number(normalizeAmount(v) || '0') * 100);
const addMonths = (d: string, n: number) => {
  const [y, m, day] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString().slice(0, 10);
};

/** F4: borç kaydını tarihli taksitlere bölme. Toplam borca eşit olmalı; defter değişmez, yalnız vadeler dağılır. */
export function PaymentPlanDialog({ journalId, onClose, onDone }: { journalId: string; onClose: () => void; onDone: () => void }) {
  const p = useApi<Plan>(`/odeme-plani/${journalId}`);
  const [rows, setRows] = useState<Row[]>([]);
  const [count, setCount] = useState('3');
  // Yeni veri geldiğinde satırlar kayıtlı planla yeniden doldurulur
  const [loaded, setLoaded] = useState<Plan | null>(null);
  if (p.data && p.data !== loaded) {
    setLoaded(p.data);
    setRows(p.data.installments.length ? p.data.installments.map((i) => ({ dueDate: i.dueDate, amount: Number(i.amount).toLocaleString('tr-TR', { minimumFractionDigits: 2 }) })) : []);
  }
  const spread = () => {
    if (!p.data) return;
    const n = Math.min(60, Math.max(2, Number(count) || 2));
    const total = Math.round(Number(p.data.total) * 100);
    const each = Math.floor(total / n);
    const start = p.data.dueDate ?? p.data.date;
    setRows(Array.from({ length: n }, (_, i) => ({ dueDate: addMonths(start, i), amount: ((i === n - 1 ? total - each * (n - 1) : each) / 100).toLocaleString('tr-TR', { minimumFractionDigits: 2 }) })));
  };
  const sum = rows.reduce((s, r) => s + cents(r.amount), 0);
  const total = p.data ? Math.round(Number(p.data.total) * 100) : 0;
  const save = useSubmit(async () => {
    await api(`/odeme-plani/${journalId}`, { method: 'PUT', json: { installments: rows.map((r) => ({ dueDate: r.dueDate, amount: normalizeAmount(r.amount) })) } });
    onDone();
  });
  const remove = useSubmit(async () => {
    await api(`/odeme-plani/${journalId}`, { method: 'DELETE' });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title="Ödeme planı">
      {p.loading && !p.data ? <Loading /> : p.error ? <Alert tone="critical" title="Açılamadı">{p.error.message}</Alert> : p.data ? (
        <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
          <p style={{ margin: 0 }}><strong>{p.data.memo ?? 'Borç kaydı'}</strong> · kayıt {date(p.data.date)} · toplam {tl(p.data.total)}. Taksitler yalnız vadeleri böler: defter, cari bakiye ve gider değişmez. Ödemeler en eski taksitten düşer.</p>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label="Taksit sayısı">{(id) => <input id={id} inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, ''))} style={{ width: 80 }} />}</Field>
            <Button type="button" onClick={spread}>Aylık eşit böl</Button>
          </div>
          {rows.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Taksit</th><th>Vade</th><th className="num">Tutar (TL)</th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td>{i + 1}/{rows.length}</td>
                      <td><input aria-label={`${i + 1}. taksit vadesi`} type="date" value={r.dueDate} min={p.data!.date} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, dueDate: e.target.value } : x)))} /></td>
                      <td className="num"><input aria-label={`${i + 1}. taksit tutarı`} inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} style={{ textAlign: 'right', width: 140 }} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted" style={{ margin: 0 }}>Plan yok: borç tek vadede ({date(p.data.dueDate ?? p.data.date)}). Taksit sayısını girip “Aylık eşit böl” ile başlayın, sonra tarih ve tutarları düzenleyin.</p>}
          {rows.length && sum !== total ? <Alert tone="warning" title="Toplam tutmuyor">Taksitler {tl((sum / 100).toFixed(2))}, borç {tl(p.data.total)}. Fark {tl(((total - sum) / 100).toFixed(2))}.</Alert> : null}
          {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
          {remove.error ? <Alert tone="critical" title="Kaldırılamadı">{remove.error.message}</Alert> : null}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button variant="primary" type="submit" busy={save.busy} disabled={rows.length < 2 || sum !== total}>Ödeme planını kaydet</Button>
            {p.data.installments.length ? <Button type="button" variant="ghost" busy={remove.busy} onClick={() => void remove.run()}>Planı kaldır (tek vadeye dön)</Button> : null}
            <Button type="button" onClick={onClose}>Vazgeç</Button>
          </div>
        </form>
      ) : null}
    </Dialog>
  );
}
