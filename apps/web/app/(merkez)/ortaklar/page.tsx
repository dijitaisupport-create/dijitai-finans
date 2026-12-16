'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, todayTr } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface Partner { id: string; businessId: string; name: string; sharePct: string | null; note: string | null; active: boolean; capital: string; deposits: string; withdrawals: string; distributions: string; current: string; receivable: string; payable: string }
interface List { items: Partner[]; totals: { capital: string; receivableFromPartners: string; payableToPartners: string; net: string; distributions: string }; moveTypes: { id: string; label: string; needsAccount: boolean }[] }
interface Detail extends Partner { moves: { journalId: string; date: string; type: string; label: string; amount: string; reversed: boolean; isReversal: boolean }[] }

const HINT: Record<string, string> = {
  PARTNER_CAPITAL: 'Taahhüt edilen sermayenin işletmeye ödenmesi. Gelir değildir.',
  PARTNER_DEPOSIT: 'Ortağın işletmeye borç olarak verdiği para (ortağa borç). Gelir değildir.',
  PARTNER_WITHDRAWAL: 'İşletmeden ortağa ödenen para: ortağa borcu kapatır veya ortağı borçlandırır. Gider değildir.',
  PROFIT_DISTRIBUTION: 'Alınmış kâr dağıtım kararı: ortağa borç doğar, para hareketi yoktur. Ödeme ayrıca "Ortağa para çıkışı" ile girilir.',
};

export default function PartnersPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const list = useApi<List>(`/ortaklar${businessId ? `?businessId=${businessId}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const isAdmin = meta.role === 'CENTER_ADMIN';
  if (list.error?.status === 403) return (<><PageHeader title="Ortaklar ve sermaye" /><Alert tone="info" title="Bu bölüm ayrı izin ister">Ortak kartları ve sermaye hareketleri “Ortaklar ve sermaye” izniyle görülür. İzin için merkez yöneticisine başvurun.</Alert></>);
  return (
    <>
      <PageHeader title="Ortaklar ve sermaye" description="Ortak kartları, sermaye, ortak cari (ortağa borç / ortaktan alacak), para çekme-yatırma ve kâr dağıtımı." actions={isAdmin ? <Button variant="primary" onClick={() => setCreating(true)}>Ortak ekle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li>Bu hareketler faaliyet geliri veya gideri <strong>değildir</strong>; kâr/zarara girmez, nakitte ve ortak carisinde görünür.</li>
          <li>Kayıt dört doğrulanmış türle yapılır: sermaye girişi, ortaktan para girişi, ortağa para çıkışı, kâr dağıtımı kararı. Yanlış kayıt silinmez, Gelir ve gider ekranından ters kayıtla düzeltilir.</li>
          <li>Pay oranı ve ortak bilgisi resmî kayıt yerine geçmez; hukuki ortaklık yapısı ayrıca doğrulanmalıdır.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      {list.loading && !list.data ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : list.data ? (
        <div className="stack">
          <div className="dj-plan-grid">
            <div className="dj-plan-cell"><span className="dj-plan-label">Ödenmiş sermaye</span><span className="dj-plan-value"><Money value={list.data.totals.capital} /></span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Ortaklara borç</span><span className="dj-plan-value"><Money value={list.data.totals.payableToPartners} /></span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Ortaklardan alacak</span><span className="dj-plan-value"><Money value={list.data.totals.receivableFromPartners} /></span></div>
            <div className="dj-plan-cell"><span className="dj-plan-label">Dağıtılan kâr</span><span className="dj-plan-value"><Money value={list.data.totals.distributions} /></span></div>
          </div>
          <Card title="Ortaklar">
            {list.data.items.length === 0 ? <EmptyState title="Ortak kartı yok" reason="Ortak hareketlerini izlemek için önce ortak kartı açın." action={isAdmin ? <Button variant="primary" onClick={() => setCreating(true)}>Ortak ekle</Button> : undefined} /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Ortak</th><th>İşletme</th><th className="num">Pay</th><th className="num">Sermaye</th><th className="num">Ortağa borç</th><th className="num">Ortaktan alacak</th><th></th></tr></thead>
                  <tbody>
                    {list.data.items.map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}{p.active ? null : <> <StatusBadge tone="neutral">Pasif</StatusBadge></>}</td>
                        <td>{bizName(meta, p.businessId)}</td>
                        <td className="num">{p.sharePct ? `%${Number(p.sharePct).toLocaleString('tr-TR')}` : '—'}</td>
                        <td className="num"><Money value={p.capital} /></td>
                        <td className="num"><Money value={p.payable} /></td>
                        <td className="num"><Money value={p.receivable} /></td>
                        <td><button type="button" className="dj-linklike" onClick={() => setOpen(p.id)}>Hareketler</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
      {creating ? <CreateDialog onClose={() => setCreating(false)} onDone={() => { setCreating(false); list.reload(); }} /> : null}
      {open && list.data ? <PartnerDialog id={open} types={list.data.moveTypes} onClose={() => setOpen(null)} onChanged={list.reload} /> : null}
    </>
  );
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const meta = useMeta();
  const [businessId, setBusiness] = useState(meta.businesses[0]?.id ?? '');
  const [name, setName] = useState('');
  const [share, setShare] = useState('');
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api('/ortaklar', { method: 'POST', json: { businessId, name, sharePct: share.trim() ? share.replace(',', '.') : null } });
    onDone();
  });
  return (
    <Dialog open onClose={onClose} title="Ortak ekle">
      <form className="dj-form" onSubmit={(e) => void save.run(e)}>
        <Field label="İşletme">{(id) => <select id={id} required value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} /></select>}</Field>
        <Field label="Ortak adı">{(id) => <input id={id} required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Pay oranı (%)" optional hint="Doğrulanmamışsa boş bırakın">{(id) => <input id={id} inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} />}</Field>
        {save.error ? <ErrorState error={save.error} /> : null}
        <div className="dj-form-actions"><Button type="button" onClick={onClose}>Vazgeç</Button><Button type="submit" variant="primary" busy={save.busy}>Ortağı kaydet</Button></div>
      </form>
    </Dialog>
  );
}

function PartnerDialog({ id, types, onClose, onChanged }: { id: string; types: List['moveTypes']; onClose: () => void; onChanged: () => void }) {
  const meta = useMeta();
  const d = useApi<Detail>(`/ortaklar/${id}`);
  const [type, setType] = useState(types[0]?.id ?? 'PARTNER_CAPITAL');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(todayTr());
  const [accountId, setAccount] = useState('');
  const [key, setKey] = useState(newKey());
  const needs = types.find((t) => t.id === type)?.needsAccount ?? true;
  const accounts = meta.accounts.filter((a) => a.businessId === d.data?.businessId && (a.kind === 'BANK' || a.kind === 'CASH') && !a.informal);
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api(`/ortaklar/${id}/hareket`, { method: 'POST', json: { type, amount: normalizeAmount(amount), date: day, accountId: needs ? accountId : undefined, idempotencyKey: key } });
    setAmount(''); setKey(newKey());
    d.reload(); onChanged();
  });
  return (
    <Dialog open onClose={onClose} title={d.data ? d.data.name : 'Ortak'}>
      {d.loading && !d.data ? <Loading /> : d.error ? <ErrorState error={d.error} onRetry={d.reload} /> : d.data ? (
        <div className="stack">
          <dl className="dj-dl">
            <dt>Sermaye</dt><dd><Money value={d.data.capital} /></dd>
            <dt>Ortak cari</dt><dd>{Number(d.data.current) < 0 ? <>Ortağa borç <Money value={d.data.payable} /></> : Number(d.data.current) > 0 ? <>Ortaktan alacak <Money value={d.data.receivable} /></> : 'Bakiye yok'}</dd>
          </dl>
          {d.data.active ? (
            <form className="dj-form" onSubmit={(e) => void save.run(e)}>
              <Field label="Hareket türü" hint={HINT[type]}>{(fid) => <select id={fid} value={type} onChange={(e) => setType(e.target.value)}>{types.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>}</Field>
              <Field label="Tarih">{(fid) => <input id={fid} type="date" required value={day} onChange={(e) => setDay(e.target.value)} />}</Field>
              <Field label="Tutar (₺)">{(fid) => <MoneyInput id={fid} required value={amount} onChange={setAmount} />}</Field>
              {needs ? <Field label="Kasa veya banka hesabı">{(fid) => <select id={fid} required value={accountId} onChange={(e) => setAccount(e.target.value)}><SelectOptions items={accounts.map((a) => ({ id: a.id, name: a.name }))} placeholder="Hesap seçin" /></select>}</Field> : null}
              {save.error ? <ErrorState error={save.error} /> : null}
              <div className="dj-form-actions"><Button type="submit" variant="primary" busy={save.busy}>Hareketi kaydet</Button></div>
            </form>
          ) : <Alert tone="info" title="Pasif ortak">Pasif ortak için yeni hareket girilemez.</Alert>}
          {d.data.moves.length === 0 ? <EmptyState title="Hareket yok" reason="Bu ortak için henüz kayıt girilmedi." /> : (
            <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Tarih</th><th>Tür</th><th className="num">Tutar</th><th></th></tr></thead>
              <tbody>{d.data.moves.map((m) => <tr key={m.journalId}><td>{date(m.date)}</td><td>{m.label}{m.reversed ? <> <StatusBadge tone="neutral">Ters çevrildi</StatusBadge></> : null}</td><td className="num"><Money value={m.amount} /></td><td><Link href={`/hareketler/${m.journalId}`}>Kayıt</Link></td></tr>)}</tbody></table></div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
