'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, StatusBadge, trMatch } from '@/components/ui';

import { CP_KIND_LABEL } from '@/components/aging';

const CLASS_LABEL: Record<string, string | undefined> = { BANK: 'Banka', PUBLIC: 'Kamu kurumu', OTHER: 'Diğer kişi / kurum' };
interface CpRow { id: string; name: string; kind: 'CUSTOMER' | 'SUPPLIER' | 'BOTH'; partyClass?: string; active: boolean; hasTaxId: boolean; receivable: string; receivableOverdue: string; payable: string; payableOverdue: string; lastMovement: string | null }

export default function CounterpartiesPage() {
  const [kind, setKind] = useState('');
  const [active, setActive] = useState('true');
  const [cls, setCls] = useState('');
  const [newCls, setNewCls] = useState('TRADE');
  const [q, setQ] = useState('');
  const list = useApi<{ asOf: string; items: CpRow[] }>(`/cariler?active=${active}${kind ? `&kind=${kind}` : ''}${cls ? `&partyClass=${cls}` : ''}`);
  const [name, setName] = useState('');
  const [newKind, setNewKind] = useState<'CUSTOMER' | 'SUPPLIER' | 'BOTH'>('CUSTOMER');
  const [taxId, setTaxId] = useState('');
  const [note, setNote] = useState('');
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  const add = useSubmit(async () => {
    const r = await api<{ id: string; name: string }>('/cariler', { method: 'POST', json: { name, kind: newKind, partyClass: newCls, taxId: taxId || null, note: note || null } });
    setCreated(r);
    setName('');
    setTaxId('');
    setNote('');
    await list.reload();
  });
  const rows = (list.data?.items ?? []).filter((c) => !q || trMatch(c.name, q));
  return (
    <>
      <PageHeader title="Cari hesaplar" description="Müşteri ve tedarikçilerin borç/alacak bakiyeleri. Bakiyeler kapsamınızdaki işletmelerin kayıtlarından hesaplanır." actions={<Link className="dj-btn" data-variant="primary" href="/borc-alacak">Borç ve alacak özetini aç</Link>} />
      <ProcedureNote>
        <ul>
          <li>Vadeli satış, vadeli gider/maliyet, kira tahakkuku, tahsilat ve borç ödemesi kaydederken cariyi seçin. Bakiye ve yaşlandırma buradan izlenir.</li>
          <li>Aktarım dosyasında cari adı sütunu varsa, adı burada birebir aynı yazılmış cariye bağlanır. Benzer adlar kendiliğinden birleştirilmez.</li>
          <li>Vergi numarasını yalnız fatura veya resmî belgeden girin; bilinmiyorsa boş bırakın. Cari silinmez, pasife alınır.</li>
        </ul>
      </ProcedureNote>
      <div className="stack">
        <Card title="Cari ekle">
          <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void add.run(); }}>
            <Field label="Cari adı / unvanı" hint="Faturadaki gibi yazın">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />}</Field>
            <Field label="Türü">
              {(id) => (
                <select id={id} value={newKind} onChange={(e) => setNewKind(e.target.value as typeof newKind)}>
                  <option value="CUSTOMER">Müşteri (alacak)</option>
                  <option value="SUPPLIER">Tedarikçi (borç)</option>
                  <option value="BOTH">Müşteri ve tedarikçi</option>
                </select>
              )}
            </Field>
            <Field label="Kurum türü" hint="Personel, ortak ve grup şirketi için cari açmayın; kendi kartlarından izlenir">
              {(id) => (
                <select id={id} value={newCls} onChange={(e) => setNewCls(e.target.value)}>
                  <option value="TRADE">Ticari (tedarikçi / müşteri)</option>
                  <option value="BANK">Banka</option>
                  <option value="PUBLIC">Kamu kurumu</option>
                  <option value="OTHER">Diğer kişi / kurum</option>
                </select>
              )}
            </Field>
            <Field label="Vergi numarası" optional hint="10 hane, yalnız belgeden">{(id) => <input id={id} value={taxId} onChange={(e) => setTaxId(e.target.value.replace(/\D/g, '').slice(0, 10))} inputMode="numeric" />}</Field>
            <Field label="Not" optional>{(id) => <input id={id} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />}</Field>
            {add.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Cari eklenemedi">{add.error.message}</Alert></div> : null}
            {created ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="good" title={`${created.name} eklendi`} action={<Link className="dj-btn" data-size="sm" href={`/cariler/${created.id}`}>Cari kartını aç</Link>} /></div> : null}
            <div className="dj-form-actions"><Button variant="primary" type="submit" busy={add.busy} disabled={name.trim().length < 2}>Cariyi kaydet</Button></div>
          </form>
        </Card>
        <Card title="Cari listesi" subtitle={list.data ? `${date(list.data.asOf)} itibarıyla anlık bakiye` : undefined}>
          <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
            <Field label="Ara">{(id) => <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari adı" />}</Field>
            <Field label="Tür">{(id) => <select id={id} value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Tümü</option><option value="CUSTOMER">Müşteriler</option><option value="SUPPLIER">Tedarikçiler</option></select>}</Field>
            <Field label="Kurum türü">{(id) => <select id={id} value={cls} onChange={(e) => setCls(e.target.value)}><option value="">Tümü</option><option value="TRADE">Ticari</option><option value="BANK">Banka</option><option value="PUBLIC">Kamu kurumu</option><option value="OTHER">Diğer kişi / kurum</option></select>}</Field>
            <Field label="Durum">{(id) => <select id={id} value={active} onChange={(e) => setActive(e.target.value)}><option value="true">Aktif</option><option value="false">Pasif</option><option value="all">Tümü</option></select>}</Field>
          </form>
          <ErrorState error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? <Loading /> : null}
          {list.data && !list.data.items.length ? <EmptyState title="Henüz cari yok" reason="Borç ve alacakları kişi/firma bazında izlemek için yukarıdan ilk carinizi ekleyin." /> : null}
          {list.data?.items.length && !rows.length ? <EmptyState title="Eşleşen cari yok" reason="Aramayı kısaltın veya filtreleri değiştirin." /> : null}
          {rows.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Cari</th><th>Tür</th><th className="num">Alacak</th><th className="num">Vadesi geçen alacak</th><th className="num">Borç</th><th className="num">Vadesi geçen borç</th><th>Son hareket</th></tr></thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.id}>
                      <td><Link href={`/cariler/${c.id}`}>{c.name}</Link>{!c.active ? <> <StatusBadge tone="neutral">Pasif</StatusBadge></> : null}</td>
                      <td>{CLASS_LABEL[c.partyClass ?? 'TRADE'] ?? CP_KIND_LABEL[c.kind]}</td>
                      <td className="num"><Money value={c.receivable} /></td>
                      <td className="num">{Number(c.receivableOverdue) > 0 ? <StatusBadge tone="warning"><Money value={c.receivableOverdue} /></StatusBadge> : <Money value={c.receivableOverdue} />}</td>
                      <td className="num"><Money value={c.payable} /></td>
                      <td className="num">{Number(c.payableOverdue) > 0 ? <StatusBadge tone="warning"><Money value={c.payableOverdue} /></StatusBadge> : <Money value={c.payableOverdue} />}</td>
                      <td>{date(c.lastMovement)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
      </div>
    </>
  );
}
