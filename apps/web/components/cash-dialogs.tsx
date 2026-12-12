'use client';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useSubmit } from '@/lib/hooks';
import { tl } from '@/lib/format';
import { Alert, Button, Dialog, Field, MoneyInput, normalizeAmount, SelectOptions } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

/** Kasa sayımı ve POS banka geçişi diyaloglarının ihtiyaç duyduğu hesap bilgisi. balance: bekleyen/anlık bakiye. */
export interface DialogAcc { id: string; name: string; businessId: string; balance: string }

/** Europe/Istanbul takvim günü (YYYY-AA-GG) */
export const todayTr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function PosDialog({ acc, onClose, onDone, defaultDate }: { acc: DialogAcc; onClose: () => void; onDone: () => void; defaultDate?: string }) {
  const meta = useMeta();
  const banks = meta.accounts.filter((a) => a.kind === 'BANK' && a.businessId === acc.businessId);
  const [key] = useState(newKey());
  const [gross, setGross] = useState(acc.balance.replace('.', ','));
  const [net, setNet] = useState('');
  const [bank, setBank] = useState(banks[0]?.id ?? '');
  const [d, setD] = useState(defaultDate ?? todayTr());
  const g = Number(normalizeAmount(gross) || 0);
  const n = Number(normalizeAmount(net) || 0);
  const s = useSubmit(async () => {
    await api('/pos/gecis', { method: 'POST', json: { posAccountId: acc.id, bankAccountId: bank, gross: normalizeAmount(gross), net: normalizeAmount(net), date: d, idempotencyKey: key } });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title="POS banka geçişi">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void s.run(); }}>
        <p style={{ margin: 0 }}>{acc.name} · bekleyen: <strong>{tl(acc.balance)}</strong>. Komisyon (brüt − banka girişi) bir kez gider yazılır; ikinci satış oluşmaz.</p>
        <Field label="Banka hesabı">{(id) => <select id={id} value={bank} onChange={(e) => setBank(e.target.value)}><SelectOptions items={banks} /></select>}</Field>
        <Field label="Kapanan brüt POS tutarı">{(id) => <MoneyInput id={id} value={gross} onChange={setGross} />}</Field>
        <Field label="Bankaya geçen net tutar">{(id) => <MoneyInput id={id} value={net} onChange={setNet} />}</Field>
        <Field label="Geçiş tarihi">{(id) => <input id={id} type="date" value={d} onChange={(e) => setD(e.target.value)} />}</Field>
        {g > 0 && n > 0 ? <Alert tone={n > g ? 'critical' : 'info'} title={n > g ? 'Banka girişi brüt tutarı aşamaz' : `Önerilen komisyon: ${tl((Math.round(g * 100) - Math.round(n * 100)) / 100)} (%${(((g - n) / g) * 100).toLocaleString('tr-TR', { maximumFractionDigits: 2 })})`} /> : null}
        {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" type="submit" busy={s.busy}>Geçişi kaydet</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
      </form>
    </Dialog>
  );
}

export function CountDialog({ acc, onClose, onDone, defaultDate }: { acc: DialogAcc; onClose: () => void; onDone: () => void; defaultDate?: string }) {
  const [counted, setCounted] = useState('');
  const [d, setD] = useState(defaultDate ?? todayTr());
  const [result, setResult] = useState<{ expected: string; counted: string; difference: string } | null>(null);
  const s = useSubmit(async () => {
    const r = await api<{ expected: string; counted: string; difference: string }>('/mutabakat/kasa-sayim', { method: 'POST', json: { accountId: acc.id, date: d, counted: normalizeAmount(counted) } });
    setResult(r);
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title={`Gün sonu kasa sayımı · ${acc.name}`}>
      {result ? (
        <>
          <Alert tone={result.difference === '0.00' ? 'good' : 'warning'} title={result.difference === '0.00' ? 'Kasa tuttu' : `Sayım farkı: ${tl(result.difference, { sign: true })}`}>
            Beklenen {tl(result.expected)}, sayılan {tl(result.counted)}. {result.difference !== '0.00' ? 'Fark kayda alındı ve inceleme kuyruğuna eklendi.' : ''}
          </Alert>
          <Button variant="primary" onClick={onClose}>Kapat</Button>
        </>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void s.run(); }}>
          <p style={{ margin: 0 }}>Beklenen tutar, sayım günü sonundaki defter bakiyesidir ve sunucuda hesaplanır.</p>
          <Field label="Sayım tarihi">{(id) => <input id={id} type="date" value={d} onChange={(e) => setD(e.target.value)} />}</Field>
          <Field label="Sayılan nakit">{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} />}</Field>
          {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
          <div className="row"><Button variant="primary" type="submit" busy={s.busy} disabled={!counted}>Sayımı kaydet</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
        </form>
      )}
    </Dialog>
  );
}
