'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta, useMetaReload } from '@/components/shell/meta';
import { LegalInfo, type Legal } from './legal-info';

interface Biz {
  id: string; name: string; shortName: string; currency: string; employeeCount: number; standalone: boolean;
  legal: Legal;
  legalHistory: { status: string; legalName: string | null; validFrom: string | null; validTo: string | null }[];
  branches: { id: string; name: string; code: string; city: string | null; validFrom: string | null; validTo: string | null; current: boolean }[];
}

type NewKind = 'business' | 'branch' | 'unit' | null;
const firstOfMonth = () => `${new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }).slice(0, 7)}-01`;

export default function OrgPage() {
  const meta = useMeta();
  const reloadMeta = useMetaReload();
  const list = useApi<Biz[]>('/isletmeler');
  const admin = meta.role === 'CENTER_ADMIN';
  const canInformal = meta.permissions.includes('informal_cash');
  const firms = list.data?.filter((b) => !b.standalone) ?? [];
  const units = list.data?.filter((b) => b.standalone) ?? [];
  const [adding, setAdding] = useState<NewKind>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const open = (k: NewKind) => { setAdding(k); setF(k === 'branch' ? { validFrom: firstOfMonth() } : {}); };
  const add = useSubmit(async () => {
    if (adding === 'business') await api('/isletmeler', { method: 'POST', json: { name: f.name, shortName: f.shortName || (f.name ?? '').slice(0, 30) } });
    if (adding === 'branch') await api('/subeler', { method: 'POST', json: { businessId: f.businessId, name: f.name, code: f.code, city: f.city || undefined, validFrom: f.validFrom } });
    if (adding === 'unit') await api('/nakit-birimleri', { method: 'POST', json: { name: f.name, activityId: f.activityId || undefined, incomeSourceName: f.source || undefined } });
    setAdding(null);
    reloadMeta();
    await list.reload();
  });
  const ready = adding === 'business' ? (f.name ?? '').trim().length >= 2 : adding === 'branch' ? !!(f.businessId && (f.name ?? '').trim().length >= 2 && f.code && f.validFrom) : (f.name ?? '').trim().length >= 2;
  const [move, setMove] = useState<{ branchId: string; name: string } | null>(null);
  const [target, setTarget] = useState('');
  const [from, setFrom] = useState('');
  const mv = useSubmit(async () => {
    await api(`/subeler/${move!.branchId}/baglanti`, { method: 'POST', json: { businessId: target, validFrom: from } });
    setMove(null);
    await list.reload();
  });
  return (
    <>
      <PageHeader title="İşletme, şube ve faaliyetler" description="Firmaları ve şubelerini, firmaya bağlı olmayan nakit birimlerini (ör. lunapark) buradan ekleyin. Bir şube bir tarihte yalnız bir işletmeye bağlı olabilir; bağ değişince geçmiş raporlar korunur."
        actions={admin ? <div className="row"><Button variant="primary" onClick={() => open('business')}>Firma ekle</Button><Button onClick={() => open('branch')} disabled={!firms.length}>Şube ekle</Button>{canInformal ? <Button onClick={() => open('unit')}>Firmasız nakit birimi ekle</Button> : null}</div> : null} />
      <ProcedureNote>
        <ul>
          <li><strong>Firma</strong>: işletme (yönetim birimi). Önce firmayı, sonra şubelerini ekleyin. Vergi numarası, vergi dairesi ve adres gibi bilgileri firma kartındaki Resmî bilgiler bölümünden girin.</li>
          <li><strong>Şube</strong>: firmaya bağlı yer (ör. kafe şubesi). Şubesi olmayan firma şubesiz çalışır.</li>
          <li><strong>Firmasız nakit birimi</strong>: hiçbir firmaya bağlı olmayan, yalnız para giriş-çıkışı izlenen yer (ör. lunapark). Eklenince kendi belgesiz kasası ve gelir kaynağı açılır; carisi kasa defteridir: ne geldi, ne masraf yapıldı, ne çıktı, ne kaldı.</li>
        </ul>
      </ProcedureNote>
      <ErrorState error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Loading /> : null}
      <div className="stack">
        {list.data && !firms.length ? <EmptyState title="Firma yok" reason="Henüz firma eklenmedi. Firmayı ekleyin, ardından şubelerini bağlayın." action={admin ? <Button variant="primary" onClick={() => open('business')}>Firma ekle</Button> : undefined} /> : null}
        {firms.map((b) => (
          <Card key={b.id} title={b.name} subtitle={`${b.employeeCount} aktif personel · ${b.currency}`}
            actions={<StatusBadge tone={b.legal.status === 'VERIFIED' ? 'good' : b.legal.status === 'REJECTED' ? 'critical' : 'warning'}>{b.legal.status === 'VERIFIED' ? 'Resmî bilgiler doğrulandı' : b.legal.status === 'REJECTED' ? 'Resmî bilgiler reddedildi' : 'Resmî bilgiler doğrulanmadı'}</StatusBadge>}>
            <LegalInfo business={b} admin={admin} onSaved={list.reload} />
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Şube</th><th>Kod</th><th>Şehir</th><th>Bağ başlangıcı</th><th>Bağ bitişi</th><th><span className="visually-hidden">İşlemler</span></th></tr></thead>
                <tbody>
                  {b.branches.map((br) => (
                    <tr key={`${br.id}${br.validFrom}`}>
                      <td>{br.name} {br.current ? null : <StatusBadge tone="neutral">Geçmiş bağ</StatusBadge>}</td>
                      <td>{br.code}</td>
                      <td>{br.city ?? '—'}</td>
                      <td>{date(br.validFrom)}</td>
                      <td>{br.validTo ? date(br.validTo) : 'Devam ediyor'}</td>
                      <td>{admin && br.current ? <Button size="sm" onClick={() => { setMove({ branchId: br.id, name: br.name }); setTarget(''); setFrom(''); }}>Başka işletmeye devret</Button> : null}</td>
                    </tr>
                  ))}
                  {!b.branches.length ? <tr><td colSpan={6} className="muted">Şube yok. Merkez hareketleri şubesiz kaydedilebilir.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </Card>
        ))}
        {list.data ? (
          <Card title="Firmasız nakit birimleri" subtitle="Firmaya bağlı olmayan, yalnız nakit giriş-çıkışı izlenen yerler. Her birimin carisi kendi kasa defteridir.">
            {units.length ? (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Birim</th><th>Kasa</th><th><span className="visually-hidden">İşlemler</span></th></tr></thead>
                  <tbody>
                    {units.map((u) => {
                      const acc = meta.accounts.filter((a) => a.businessId === u.id && a.kind === 'CASH');
                      return (
                        <tr key={u.id}>
                          <td>{u.name} <StatusBadge tone="neutral">Firmasız</StatusBadge></td>
                          <td>{acc.length ? acc.map((a) => a.name).join(', ') : <span className="muted">Kasayı görmek için Belgesiz kasalar izni gerekir</span>}</td>
                          <td>{acc.length ? <div className="row"><Link className="dj-btn" data-size="sm" href={acc.length === 1 ? `/kasa-defteri?accountId=${acc[0].id}` : `/kasa-defteri?businessId=${u.id}`}>Carisini aç</Link><Link className="dj-btn" data-size="sm" href={`/kasa-defteri/gunluk?accountId=${acc[0].id}`}>Günlük giriş</Link></div> : null}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted" style={{ margin: 0 }}>Henüz firmasız nakit birimi yok.{admin && canInformal ? ' Lunapark gibi bir yeri eklemek için Firmasız nakit birimi ekle düğmesini kullanın.' : ''}</p>}
          </Card>
        ) : null}
        <Card title="Faaliyet türleri" subtitle="Şubeden bağımsız boyut: aynı işletmede kafe, otopark ve kira geliri birlikte bulunabilir.">
          <p style={{ margin: 0 }}>{meta.activities.map((a) => a.name).join(' · ')}</p>
        </Card>
      </div>
      <Dialog open={!!adding} onClose={() => setAdding(null)} title={adding === 'business' ? 'Firma ekle' : adding === 'branch' ? 'Şube ekle' : 'Firmasız nakit birimi ekle'}>
        {adding === 'unit' ? <p style={{ margin: 0 }}>Birim, kendi belgesiz kasası ve gelir kaynağıyla birlikte açılır. Gelen parası nakit gelir olarak, masrafları gider kalemiyle girilir.</p> : null}
        {adding === 'branch' ? (
          <Field label="Bağlı olduğu firma">{(id) => <select id={id} value={f.businessId ?? ''} onChange={set('businessId')}><SelectOptions items={firms.map((b) => ({ id: b.id, name: b.name }))} placeholder="Seçin" /></select>}</Field>
        ) : null}
        <Field label={adding === 'business' ? 'Firma adı' : adding === 'branch' ? 'Şube adı' : 'Birim adı'} hint={adding === 'unit' ? 'ör. Lunapark' : undefined}>{(id) => <input id={id} value={f.name ?? ''} onChange={set('name')} maxLength={120} />}</Field>
        {adding === 'business' ? <Field label="Kısa ad" optional hint="Tablolarda görünür, en çok 30 karakter. Boşsa adın başı kullanılır.">{(id) => <input id={id} value={f.shortName ?? ''} onChange={set('shortName')} maxLength={30} />}</Field> : null}
        {adding === 'branch' ? (
          <>
            <Field label="Şube kodu" hint="Kısa ve benzersiz, ör. KDK-01">{(id) => <input id={id} value={f.code ?? ''} onChange={set('code')} maxLength={20} />}</Field>
            <Field label="Şehir" optional>{(id) => <input id={id} value={f.city ?? ''} onChange={set('city')} maxLength={60} />}</Field>
            <Field label="Bağlılık başlangıcı">{(id) => <input id={id} type="date" value={f.validFrom ?? ''} onChange={set('validFrom')} />}</Field>
          </>
        ) : null}
        {adding === 'unit' ? <Field label="Gelir kaynağı adı" optional hint={`Boşsa "${(f.name ?? '').trim() || 'Birim'} hasılatı"`}>{(id) => <input id={id} value={f.source ?? ''} onChange={set('source')} maxLength={80} />}</Field> : null}
        {adding === 'unit' ? <Field label="Faaliyet" optional hint="Aynı işi yapan yerlerde ortak faaliyeti seçin (ör. bütün otoparklar için Otopark). Boşsa birim adıyla faaliyet açılır.">{(id) => <select id={id} value={f.activityId ?? ''} onChange={set('activityId')}><SelectOptions items={meta.activities.map((a) => ({ id: a.id, name: a.name }))} placeholder="Birim adıyla aç" /></select>}</Field> : null}
        {add.error ? <Alert tone="critical" title="Kaydedilemedi">{add.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" busy={add.busy} disabled={!ready} onClick={() => void add.run()}>{adding === 'business' ? 'Firmayı kaydet' : adding === 'branch' ? 'Şubeyi kaydet' : 'Birimi kaydet'}</Button><Button onClick={() => setAdding(null)}>Vazgeç</Button></div>
      </Dialog>
      <Dialog open={!!move} onClose={() => setMove(null)} title={`${move?.name ?? ''} şubesini devret`}>
        <p style={{ margin: 0 }}>Mevcut bağ, yeni başlangıçtan bir gün önce kapanır. Geçmiş dönem raporları eski işletmede kalır. Geçmişe dönük çakışan bağ reddedilir.</p>
        <Field label="Yeni işletme">{(id) => <select id={id} value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Seçin</option>{meta.businesses.filter((x) => !x.standalone).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
        <Field label="Geçerlilik başlangıcı">{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        {mv.error ? <Alert tone="critical" title="Devredilemedi">{mv.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" busy={mv.busy} disabled={!target || !from} onClick={() => void mv.run()}>Devri kaydet</Button><Button onClick={() => setMove(null)}>Vazgeç</Button></div>
      </Dialog>
    </>
  );
}
