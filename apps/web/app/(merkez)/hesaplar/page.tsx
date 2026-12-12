'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, KIND_LABEL, tl } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, SelectOptions, StatusBadge, ProcedureNote } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface Acc { id: string; name: string; kind: string; businessId: string; branchId: string | null; isAvailable: boolean; ibanLast4: string | null; balance: string; lastDate: string | null; inflow: string; outflow: string; source: { name: string; coveredThrough: string | null } | null }

export default function AccountsPage() {
  const meta = useMeta();
  const { data, error, loading, reload } = useApi<{ asOf: string; accounts: Acc[] }>('/hesaplar');
  const [dialog, setDialog] = useState<null | { kind: 'pos'; acc: Acc } | { kind: 'count'; acc: Acc }>(null);
  const [filterBiz, setFilterBiz] = useState('');
  const groups = ['BANK', 'CASH', 'POS_PENDING'] as const;
  const list = (data?.accounts ?? []).filter((a) => !filterBiz || a.businessId === filterBiz);
  const totalAvail = list.filter((a) => a.isAvailable && (a.kind === 'BANK' || a.kind === 'CASH')).reduce((s, a) => s + Math.round(Number(a.balance) * 100), 0) / 100;
  return (
    <>
      <PageHeader title="Banka ve kasa" description="Anlık bakiyeler, bekleyen POS ve gün sonu kasa sayımı. Kullanılabilir nakit = kullanılabilir banka + kasa (bekleyen POS ve bloke hariç)." actions={<Link className="dj-btn" data-variant="primary" href="/transferler">Para transferi yap</Link>} />
      <ProcedureNote>
        <ul>
          <li>Kullanılabilir nakit, kullanılabilir banka ve kasa bakiyelerinin toplamıdır. Bekleyen POS ve bloke tutar ayrı gösterilir.</li>
          <li>POS geçişinde bankaya geçen net tutarı girin; brüt ile net arasındaki fark komisyon olarak bir kez kaydedilir.</li>
          <li>Gün sonunda kasayı sayın ve sayılan tutarı girin. Beklenenle fark, kasa farkı hareketi ve inceleme kaydı olarak açılır.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={filterBiz} onChange={(e) => setFilterBiz(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        {data ? <p style={{ margin: 0, alignSelf: 'center' }}><strong>Kullanılabilir nakit: <Money value={totalAvail} /></strong> <span className="muted">({date(data.asOf)} itibarıyla anlık bakiye)</span></p> : null}
      </form>
      <ErrorState error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : null}
      {data ? (
        <div className="stack">
          {groups.map((g) => {
            const rows = list.filter((a) => a.kind === g);
            return (
              <Card key={g} title={g === 'BANK' ? 'Banka hesapları' : g === 'CASH' ? 'Kasalar' : 'Bekleyen POS (bankaya geçmemiş kart satışları)'}>
                {rows.length ? (
                  <div className="dj-table-wrap">
                    <table className="dj-table">
                      <thead><tr><th>Hesap</th><th>İşletme / şube</th><th className="num">Bu ay giriş</th><th className="num">Bu ay çıkış</th><th className="num">Bakiye</th><th>Son hareket</th><th>Kaynak güncelliği</th><th><span className="visually-hidden">İşlemler</span></th></tr></thead>
                      <tbody>
                        {rows.map((a) => (
                          <tr key={a.id}>
                            <td><Link href={`/kaynak?metric=${g === 'POS_PENDING' ? 'posPending' : 'availableCash'}&from=${data.asOf.slice(0, 8)}01&to=${data.asOf}&businessId=${a.businessId}${a.branchId ? `&branchId=${a.branchId}` : ''}`}>{a.name}</Link>{a.ibanLast4 ? <span className="muted"> ···{a.ibanLast4}</span> : null}</td>
                            <td>{bizName(meta, a.businessId)} · {branchName(meta, a.branchId)}</td>
                            <td className="num"><Money value={a.inflow} /></td>
                            <td className="num"><Money value={a.outflow} /></td>
                            <td className="num"><strong><Money value={a.balance} /></strong></td>
                            <td>{date(a.lastDate)}</td>
                            <td>{a.source?.coveredThrough ? `${date(a.source.coveredThrough)}'e kadar` : <StatusBadge tone="warning">Kaynak yok</StatusBadge>}</td>
                            <td>
                              {g === 'POS_PENDING' && Number(a.balance) > 0 ? <Button size="sm" onClick={() => setDialog({ kind: 'pos', acc: a })}>Banka geçişini kaydet</Button> : null}
                              {g === 'CASH' ? <Button size="sm" onClick={() => setDialog({ kind: 'count', acc: a })}>Kasa sayımı gir</Button> : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <EmptyState title={`${KIND_LABEL[g]} hesabı yok`} reason="Bu kapsamda tanımlı hesap bulunmuyor." />}
              </Card>
            );
          })}
        </div>
      ) : null}
      {dialog?.kind === 'pos' ? <PosDialog acc={dialog.acc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(); }} /> : null}
      {dialog?.kind === 'count' ? <CountDialog acc={dialog.acc} onClose={() => setDialog(null)} onDone={() => void reload()} /> : null}
    </>
  );
}

function PosDialog({ acc, onClose, onDone }: { acc: Acc; onClose: () => void; onDone: () => void }) {
  const meta = useMeta();
  const banks = meta.accounts.filter((a) => a.kind === 'BANK' && a.businessId === acc.businessId);
  const [key] = useState(newKey());
  const [gross, setGross] = useState(acc.balance.replace('.', ','));
  const [net, setNet] = useState('');
  const [bank, setBank] = useState(banks[0]?.id ?? '');
  const [d, setD] = useState(new Date().toISOString().slice(0, 10));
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

function CountDialog({ acc, onClose, onDone }: { acc: Acc; onClose: () => void; onDone: () => void }) {
  const [counted, setCounted] = useState('');
  const [d, setD] = useState(new Date().toISOString().slice(0, 10));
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
