'use client';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, StatusBadge, ProcedureNote, useConfirm } from '@/components/ui';
import { accName, bizName, useMeta } from '@/components/shell/meta';
import Link from 'next/link';

interface Tr { id: string; kind: string; fromAccountId: string; toAccountId: string; fromBusinessId: string; toBusinessId: string; amount: string; date: string; purpose: string | null; verificationStatus: string; journalId: string | null; reversed: boolean }

export default function TransfersPage() {
  const meta = useMeta();
  const list = useApi<Tr[]>('/transferler');
  const money = meta.accounts.filter((a) => a.kind === 'CASH' || a.kind === 'BANK');
  const [key, setKey] = useState(newKey());
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [d, setD] = useState(new Date().toISOString().slice(0, 10));
  const [purpose, setPurpose] = useState('Fon transferi');
  const [ok, setOk] = useState<string | null>(null);
  const fromAcc = money.find((a) => a.id === from);
  const toAcc = money.find((a) => a.id === to);
  const interco = fromAcc && toAcc && fromAcc.businessId !== toAcc.businessId;
  const s = useSubmit(async () => {
    const r = await api<{ verificationStatus: string; created: boolean }>('/transferler', { method: 'POST', json: { fromAccountId: from, toAccountId: to, amount: normalizeAmount(amount), date: d, purpose, idempotencyKey: key } });
    setOk(r.verificationStatus === 'VERIFIED' ? 'Transfer kaydedildi. Aynı işletme içinde olduğu için otomatik doğrulandı.' : 'Transfer kaydedildi ve doğrulama için inceleme kuyruğuna eklendi.');
    setKey(newKey());
    setAmount('');
    void list.reload();
  });
  const verify = useSubmit(async (id: string, decision: 'VERIFIED' | 'REJECTED') => {
    await api(`/transferler/${id}/dogrula`, { method: 'POST', json: { decision } });
    void list.reload();
  });
  const canApprove = meta.permissions.includes('approve');
  const [confirmEl, confirm] = useConfirm();
  const decide = async (t: { id: string; amount: string }, decision: 'VERIFIED' | 'REJECTED') => {
    const ok = await confirm(decision === 'VERIFIED'
      ? { title: 'Transferi doğrula', confirmLabel: 'Transferi doğrula', message: <p style={{ margin: 0 }}>Transferin iki işletmenin kayıtlarında da aynı tutarla göründüğünü onaylıyorsunuz. Doğrulanan iç transfer grup görünümünde karşılıklı elenir.</p>, undo: 'Doğrulama kararı geri alınamaz; denetim kaydına yazılır. Hatalı transfer, hareket ayrıntısından gerekçeli ters kayıtla düzeltilir.' }
      : { title: 'Transferi reddet', confirmLabel: 'Transferi reddet', danger: true, message: <p style={{ margin: 0 }}>Transfer “reddedildi” olarak işaretlenir ve grup içi eşleşmeden çıkar. Nakit hareketi kendiliğinden silinmez.</p>, undo: 'Ret kararı geri alınamaz; denetim kaydına yazılır. Nakit tarafını düzeltmek için hareket ayrıntısından ters kayıt girin.' });
    if (ok) void verify.run(t.id, decision);
  };
  const accLabel = (a: (typeof money)[number]) => `${a.name} (${bizName(meta, a.businessId)})`;
  return (
    <>
      <PageHeader title="Para transferleri" description="Aynı işletmede hesaplar arası transfer karşılıklı iki hareket oluşturur. İşletmeler arası transfer bağlı kayıtla iki tarafta ayrı işlenir ve doğrulanana kadar incelemede kalır. Stok transferi ayrı iş akışıdır." />
      <ProcedureNote>
        <ul>
          <li>Aynı işletmedeki hesaplar arası transfer hemen doğrulanır; toplam nakit ve sonuç değişmez.</li>
          <li>İşletmeler arası transfer iki tarafta bağlı kayıt oluşturur ve doğrulama bekler. Kaydı giren kişi kendi transferini doğrulayamaz.</li>
          <li>Transfer gelir veya gider yaratmaz.</li>
        </ul>
      </ProcedureNote>
      <div className="stack">
        <Card title="Yeni transfer">
          <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); setOk(null); void s.run(); }}>
            <Field label="Kaynak hesap">{(id) => <select id={id} value={from} onChange={(e) => setFrom(e.target.value)} required><option value="">Hesap seçin</option>{money.map((a) => <option key={a.id} value={a.id}>{accLabel(a)}</option>)}</select>}</Field>
            <Field label="Hedef hesap">{(id) => <select id={id} value={to} onChange={(e) => setTo(e.target.value)} required><option value="">Hesap seçin</option>{money.filter((a) => a.id !== from).map((a) => <option key={a.id} value={a.id}>{accLabel(a)}</option>)}</select>}</Field>
            <Field label="Tutar">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
            <Field label="Tarih">{(id) => <input id={id} type="date" value={d} onChange={(e) => setD(e.target.value)} />}</Field>
            <Field label="Amaç">{(id) => <select id={id} value={purpose} onChange={(e) => setPurpose(e.target.value)}><option>Fon transferi</option><option>Kasa-banka aktarımı</option><option>Borç ödemesi (grup içi)</option><option>Diğer</option></select>}</Field>
            {interco ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="warning" title="İşletmeler arası transfer">İki işletmede ayrı kayıt oluşur, gelir oluşmaz. Transferi giren kişi doğrulayamaz; onay yetkili başka bir kullanıcı tarafından verilir.</Alert></div> : null}
            {ok ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="good" title={ok} /></div> : null}
            {s.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Transfer kaydedilemedi">{s.error.message}</Alert></div> : null}
            <div className="dj-form-actions"><Button variant="primary" type="submit" busy={s.busy}>Transferi kaydet</Button></div>
          </form>
        </Card>
        <Card title="Son transferler">
          <ErrorState error={list.error ?? verify.error} onRetry={list.reload} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && !list.data.length ? <EmptyState title="Henüz transfer yok" reason="Yukarıdaki formla ilk transferi kaydedebilirsiniz." /> : null}
          {list.data?.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>Kaynak</th><th>Hedef</th><th>Tür</th><th>Durum</th><th className="num">Tutar</th><th><span className="visually-hidden">İşlemler</span></th></tr></thead>
                <tbody>
                  {list.data.map((t) => (
                    <tr key={t.id}>
                      <td>{t.journalId ? <Link href={`/hareketler/${t.journalId}`}>{date(t.date)}</Link> : date(t.date)}</td>
                      <td>{accName(meta, t.fromAccountId)}</td>
                      <td>{accName(meta, t.toAccountId)}</td>
                      <td>{t.kind === 'INTERCO' ? 'İşletmeler arası' : 'Aynı işletme'} · {t.purpose}</td>
                      <td><StatusBadge tone={t.verificationStatus === 'VERIFIED' ? 'good' : t.verificationStatus === 'REJECTED' ? 'critical' : 'warning'}>{t.verificationStatus === 'VERIFIED' ? 'Doğrulandı' : t.verificationStatus === 'REJECTED' ? 'Reddedildi' : 'Doğrulama bekliyor'}</StatusBadge></td>
                      <td className="num"><Money value={t.amount} /></td>
                      <td>{t.verificationStatus === 'UNVERIFIED' && canApprove ? <div className="row"><Button size="sm" onClick={() => void decide(t, 'VERIFIED')}>Transferi doğrula</Button><Button size="sm" variant="danger" onClick={() => void decide(t, 'REJECTED')}>Transferi reddet</Button></div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
      </div>
    {confirmEl}
    </>
  );
}
