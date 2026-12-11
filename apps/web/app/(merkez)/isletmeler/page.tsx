'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, ErrorState, Field, Loading, PageHeader, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Biz {
  id: string; name: string; shortName: string; currency: string; employeeCount: number;
  legal: { status: string; legalName: string | null; validFrom: string | null; note: string | null };
  legalHistory: { status: string; legalName: string | null; validFrom: string | null; validTo: string | null }[];
  branches: { id: string; name: string; code: string; city: string | null; validFrom: string | null; validTo: string | null; current: boolean }[];
}

export default function OrgPage() {
  const meta = useMeta();
  const list = useApi<Biz[]>('/isletmeler');
  const admin = meta.role === 'CENTER_ADMIN';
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
      <PageHeader title="İşletme, şube ve faaliyetler" description="İşletmeler yönetim birimidir; hukuki kişi eşlemesi ayrı ve doğrulama durumludur. Bir şube bir tarihte yalnız bir işletmeye bağlı olabilir; bağ değişince geçmiş raporlar korunur." />
      <ErrorState error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Loading /> : null}
      <div className="stack">
        {list.data?.map((b) => (
          <Card key={b.id} title={b.name} subtitle={`${b.employeeCount} aktif personel · ${b.currency}`}
            actions={<StatusBadge tone={b.legal.status === 'VERIFIED' ? 'good' : b.legal.status === 'REJECTED' ? 'critical' : 'warning'}>{b.legal.status === 'VERIFIED' ? 'Hukuki eşleme doğrulandı' : b.legal.status === 'REJECTED' ? 'Eşleme reddedildi' : 'Hukuki yapı doğrulanmadı'}</StatusBadge>}>
            {b.legal.status !== 'VERIFIED' ? <p className="muted" style={{ marginTop: 0 }}>Doğrulanmamış kayıttan resmî çıktı üretilmez. {b.legal.note}</p> : null}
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
        <Card title="Faaliyet türleri" subtitle="Şubeden bağımsız boyut: aynı işletmede kafe, otopark ve kira geliri birlikte bulunabilir.">
          <p style={{ margin: 0 }}>{meta.activities.map((a) => a.name).join(' · ')}</p>
        </Card>
      </div>
      <Dialog open={!!move} onClose={() => setMove(null)} title={`${move?.name ?? ''} şubesini devret`}>
        <p style={{ margin: 0 }}>Mevcut bağ, yeni başlangıçtan bir gün önce kapanır. Geçmiş dönem raporları eski işletmede kalır. Geçmişe dönük çakışan bağ reddedilir.</p>
        <Field label="Yeni işletme">{(id) => <select id={id} value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Seçin</option>{meta.businesses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
        <Field label="Geçerlilik başlangıcı">{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
        {mv.error ? <Alert tone="critical" title="Devredilemedi">{mv.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" busy={mv.busy} disabled={!target || !from} onClick={() => void mv.run()}>Devri kaydet</Button><Button onClick={() => setMove(null)}>Vazgeç</Button></div>
      </Dialog>
    </>
  );
}
