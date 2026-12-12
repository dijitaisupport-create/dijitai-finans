'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Cat { id: string; name: string; kind: 'OPEX' | 'COGS'; active: boolean }
interface Data { items: Cat[]; unlisted: { name: string; kind: 'OPEX' | 'COGS'; lineCount: number }[] }
const KIND = { OPEX: 'Faaliyet gideri', COGS: 'Satılan ürün/hizmet maliyeti' } as const;

export default function ExpenseCategoriesPage() {
  const meta = useMeta();
  const admin = meta.role === 'CENTER_ADMIN';
  const d = useApi<Data>('/gider-kalemleri');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'OPEX' | 'COGS'>('OPEX');
  const add = useSubmit(async (n: string, k: 'OPEX' | 'COGS') => {
    await api('/gider-kalemleri', { method: 'POST', json: { name: n, kind: k } });
    setName('');
    await d.reload();
  });
  const toggle = useSubmit(async (c: Cat) => {
    await api(`/gider-kalemleri/${c.id}`, { method: 'PUT', json: { active: !c.active } });
    await d.reload();
  });
  return (
    <>
      <PageHeader title="Gider kalemleri" description="Gider ve maliyet hareketlerinde seçilen kalemlerin listesi. Aynı gider her zaman aynı adla raporlanır." actions={<Link className="dj-btn" href="/masraf-kartlari">Masraf kartları</Link>} />
      <ProcedureNote>
        <ul>
          <li>Hareket girerken kalem bu listeden seçilir; “Elektrik” ile “elektrik faturası” ayrı kalem olmaz.</li>
          <li>Kalem adı sonradan değiştirilmez, çünkü geçmiş raporlar bu adla durur. Kullanılmayan kalemi pasife alın.</li>
          <li>Yeni kalemi merkez yöneticisi ekler. Faaliyet gideri yönetimsel sonuçta giderlere, maliyet (SMM) satılan ürün/hizmet maliyetine yazılır.</li>
        </ul>
      </ProcedureNote>
      <div className="stack">
        {admin ? (
          <Card title="Kalem ekle">
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void add.run(name, kind); }}>
              <Field label="Kalem adı">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />}</Field>
              <Field label="Türü">{(id) => <select id={id} value={kind} onChange={(e) => setKind(e.target.value as 'OPEX' | 'COGS')}><option value="OPEX">{KIND.OPEX}</option><option value="COGS">{KIND.COGS}</option></select>}</Field>
              {add.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kalem eklenemedi">{add.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={add.busy} disabled={name.trim().length < 2}>Kalemi kaydet</Button></div>
            </form>
          </Card>
        ) : <Alert tone="info" title="Kalem eklemeyi merkez yöneticisi yapar">Listede olmayan bir kalem gerekiyorsa merkez yöneticisinden eklemesini isteyin.</Alert>}
        <ErrorState error={d.error ?? toggle.error} onRetry={d.reload} />
        {d.loading && !d.data ? <Loading /> : null}
        {d.data?.unlisted.length ? (
          <Card title="Listede olmayan, kayıtlarda geçen kalemler" subtitle="Eski kayıtlardan veya aktarımlardan gelir. Raporlarda ayrı görünürler; uygunsa listeye ekleyin.">
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Kalem</th><th>Tür</th><th className="num">Satır</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                <tbody>
                  {d.data.unlisted.map((u) => (
                    <tr key={`${u.kind}-${u.name}`}>
                      <td>{u.name}</td><td>{KIND[u.kind]}</td><td className="num">{u.lineCount}</td>
                      <td>{admin ? <Button size="sm" busy={add.busy} onClick={() => void add.run(u.name, u.kind)}>Listeye ekle</Button> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : null}
        {d.data ? (
          (['OPEX', 'COGS'] as const).map((k) => {
            const rows = d.data!.items.filter((c) => c.kind === k);
            return (
              <Card key={k} title={k === 'OPEX' ? 'Faaliyet giderleri' : 'Satılan ürün/hizmet maliyeti (SMM)'}>
                {!rows.length ? <EmptyState title="Bu türde kalem yok" reason="Yukarıdan ekleyebilirsiniz." /> : (
                  <div className="dj-table-wrap">
                    <table className="dj-table">
                      <thead><tr><th>Kalem</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                      <tbody>
                        {rows.map((c) => (
                          <tr key={c.id}>
                            <td>{c.name}</td>
                            <td>{c.active ? <StatusBadge tone="good">Kullanımda</StatusBadge> : <StatusBadge tone="neutral">Pasif</StatusBadge>}</td>
                            <td>{admin && c.name !== 'Personel maaşı' ? <Button size="sm" variant="ghost" busy={toggle.busy} onClick={() => void toggle.run(c)}>{c.active ? 'Pasife al' : 'Etkinleştir'}</Button> : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            );
          })
        ) : null}
      </div>
    </>
  );
}
