'use client';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useSubmit } from '@/lib/hooks';
import { tl } from '@/lib/format';
import { Alert, Button, Dialog, Field, MoneyInput, normalizeAmount, SelectOptions } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

/** Kasa sayımı ve POS banka geçişi diyaloglarının ihtiyaç duyduğu hesap bilgisi. balance: bekleyen/anlık bakiye. */
export interface DialogAcc { id: string; name: string; businessId: string; balance: string; posCommissionRate?: string | null; collectionChannel?: string; settlementDays?: number | null }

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
        {g > 0 && n > 0 && n <= g && acc.posCommissionRate ? (() => {
          const expected = Math.round(g * (100 - Number(acc.posCommissionRate)));
          const diff = Math.round(n * 100) - expected;
          return Math.abs(diff) > 100
            ? <Alert tone="warning" title={`Sözleşme oranına (%${Number(acc.posCommissionRate).toLocaleString('tr-TR')}) göre beklenen net ${tl(expected / 100)}`}>Fark {tl(diff / 100)}. Bankanın kestiği komisyonu kontrol edin; kayıt yine de girilebilir.</Alert>
            : <p className="muted" style={{ margin: 0 }}>Sözleşme oranıyla (%{Number(acc.posCommissionRate).toLocaleString('tr-TR')}) uyumlu.</p>;
        })() : null}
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
            Beklenen {tl(result.expected)}, sayılan {tl(result.counted)}. {result.difference !== '0.00' ? 'Sayım kaydedildi. Fark henüz deftere yazılmadı: Kontrol ve mutabakat sayfasında onay yetkisi olan kişi farkı onaylar veya gerekçeyle reddeder.' : ''}
          </Alert>
          <Button variant="primary" onClick={onClose}>Kapat</Button>
        </>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void s.run(); }}>
          <p style={{ margin: 0 }}>Beklenen tutar, sayım günü sonundaki defter bakiyesidir (önceki onay bekleyen farklar dahil) ve sunucuda hesaplanır. Kaydedilen sayım sonradan değiştirilemez.</p>
          <Field label="Sayım tarihi">{(id) => <input id={id} type="date" value={d} onChange={(e) => setD(e.target.value)} />}</Field>
          <Field label="Sayılan nakit">{(id) => <MoneyInput id={id} value={counted} onChange={setCounted} />}</Field>
          {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
          <div className="row"><Button variant="primary" type="submit" busy={s.busy} disabled={!counted}>Sayımı kaydet</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
        </form>
      )}
    </Dialog>
  );
}

/** Bekleyen POS hesabının sözleşmedeki komisyon oranı. Boş bırakılırsa oran bilinmiyor sayılır ve fark uyarısı üretilmez. */
export const CHANNEL_LABEL: Record<string, string> = { CARD: 'Kart (POS)', MEAL_CARD: 'Yemek kartı', ONLINE: 'Online platform' };
const CHANNEL_MAX: Record<string, number> = { CARD: 20, MEAL_CARD: 30, ONLINE: 50 };

export function PosRateDialog({ acc, onClose, onDone }: { acc: DialogAcc; onClose: () => void; onDone: () => void }) {
  const ch = acc.collectionChannel ?? 'CARD';
  const [rate, setRate] = useState(acc.posCommissionRate ? Number(acc.posCommissionRate).toLocaleString('tr-TR', { maximumFractionDigits: 3 }) : '');
  const [days, setDays] = useState(acc.settlementDays != null ? String(acc.settlementDays) : '');
  const s = useSubmit(async () => {
    const json: Record<string, unknown> = { rate: rate.trim() ? rate.trim().replace(',', '.') : null };
    if (ch !== 'CARD') json.settlementDays = days.trim() ? Number(days.trim()) : null;
    await api(`/hesaplar/${acc.id}/pos-komisyon`, { method: 'PUT', json });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title={`${ch === 'CARD' ? 'POS komisyon oranı' : `${CHANNEL_LABEL[ch]} oranı ve ödeme süresi`} · ${acc.name}`}>
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void s.run(); }}>
        <p style={{ margin: 0 }}>{ch === 'CARD'
          ? 'Bankayla yapılan üye işyeri sözleşmesindeki oranı girin. Banka ekstresi aktarılırken her POS geçişinde beklenen net hesaplanır; fark varsa Ay sonu › Kontrol ve mutabakat ekranında gösterilir.'
          : 'Sözleşmedeki komisyon oranını ve satıştan sonra ödemenin kaç günde geldiğini girin. Banka ekstresindeki toplu ödeme eski günlerden başlayarak eşleştirilir; ödeme süresi aşılan alacak Kontrol ve mutabakat ekranında gösterilir.'}</p>
        <Field label="Komisyon oranı (%)" optional hint={`Örnek: ${ch === 'CARD' ? '1,79' : '8'}. En çok %${CHANNEL_MAX[ch]}. Bilmiyorsanız boş bırakın.`}>{(id) => <input id={id} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />}</Field>
        {ch !== 'CARD' ? <Field label="Ödeme süresi (gün)" optional hint="Satış gününden bankaya geçişe kadar geçen gün. Bilmiyorsanız boş bırakın; tahminde 30 gün varsayılır ve bu açıkça belirtilir.">{(id) => <input id={id} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ''))} />}</Field> : null}
        {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" type="submit" busy={s.busy}>{ch === 'CARD' ? 'Oranı kaydet' : 'Oranı ve süreyi kaydet'}</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
      </form>
    </Dialog>
  );
}

export function ChannelAccountDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const meta = useMeta();
  const [v, setV] = useState({ businessId: '', branchId: '', channel: 'MEAL_CARD', name: '', rate: '', days: '' });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const branches = meta.branches.filter((b) => !v.businessId || b.businessId === v.businessId);
  const s = useSubmit(async () => {
    const acc = await api<{ id: string }>('/hesaplar', { method: 'POST', json: { businessId: v.businessId, branchId: v.branchId || undefined, kind: 'POS_PENDING', collectionChannel: v.channel, name: v.name.trim(), settlementDays: v.days.trim() ? Number(v.days) : undefined } });
    if (v.rate.trim()) await api(`/hesaplar/${acc.id}/pos-komisyon`, { method: 'PUT', json: { rate: v.rate.trim().replace(',', '.') } });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title="Tahsilat kanalı ekle">
      <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void s.run(); }}>
        <p style={{ margin: 0 }}>Yemek kartı veya online platform satışları gün sonunda bu hesaba alacak olarak yazılır; satış günü gelir oluşur. Ödeme bankaya geldiğinde ekstrede eşleştirilir, komisyon bir kez gider yazılır.</p>
        <Field label="Kanal">{(id) => <select id={id} value={v.channel} onChange={set('channel')}><option value="MEAL_CARD">Yemek kartı</option><option value="ONLINE">Online platform</option></select>}</Field>
        <Field label="İşletme">{(id) => <select id={id} required value={v.businessId} onChange={(e) => setV({ ...v, businessId: e.target.value, branchId: '' })}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="İşletme seçin" /></select>}</Field>
        <Field label="Şube" optional hint="Boş bırakılırsa işletmenin tüm şubeleri için kullanılır.">{(id) => <select id={id} value={v.branchId} onChange={set('branchId')}><SelectOptions items={branches.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm şubeler" /></select>}</Field>
        <Field label="Hesap adı" hint="Kartın veya platformun adını yazın.">{(id) => <input id={id} required value={v.name} onChange={set('name')} />}</Field>
        <Field label="Komisyon oranı (%)" optional hint={`En çok %${CHANNEL_MAX[v.channel]}. Bilmiyorsanız boş bırakın.`}>{(id) => <input id={id} inputMode="decimal" value={v.rate} onChange={set('rate')} />}</Field>
        <Field label="Ödeme süresi (gün)" optional hint="Satıştan bankaya geçişe kadar geçen gün. Bilmiyorsanız boş bırakın.">{(id) => <input id={id} inputMode="numeric" value={v.days} onChange={(e) => setV({ ...v, days: e.target.value.replace(/[^0-9]/g, '') })} />}</Field>
        {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" type="submit" busy={s.busy}>Kanalı kaydet</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
      </form>
    </Dialog>
  );
}
