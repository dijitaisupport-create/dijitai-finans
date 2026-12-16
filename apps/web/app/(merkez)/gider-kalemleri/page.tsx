'use client';
import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

import { Heading as CashGroup, HEADING_LABEL as CASH_GROUP } from '@/lib/headings';

interface Cat { id: string; name: string; kind: 'OPEX' | 'COGS'; cashGroup: CashGroup; active: boolean; parentId?: string | null; parent?: string | null }
interface Source { id: string; name: string; active: boolean }
interface Data { items: Cat[]; unlisted: { name: string; kind: 'OPEX' | 'COGS'; lineCount: number }[] }
const KIND = { OPEX: 'Faaliyet gideri', COGS: 'Satılan ürün/hizmet maliyeti' } as const;

export default function ExpenseCategoriesPage() {
  const meta = useMeta();
  const admin = meta.role === 'CENTER_ADMIN';
  const d = useApi<Data>('/gider-kalemleri');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'OPEX' | 'COGS'>('OPEX');
  const [group, setGroup] = useState<CashGroup | ''>('');
  const [parentId, setParent] = useState('');
  const add = useSubmit(async (n: string, k: 'OPEX' | 'COGS', g?: CashGroup | '', parent?: string) => {
    await api('/gider-kalemleri', { method: 'POST', json: parent ? { name: n, parentId: parent } : { name: n, kind: k, ...(g ? { cashGroup: g } : {}) } });
    setName('');
    setGroup('');
    setParent('');
    await d.reload();
  });
  const toggle = useSubmit(async (c: Cat) => {
    await api(`/gider-kalemleri/${c.id}`, { method: 'PUT', json: { active: !c.active } });
    await d.reload();
  });
  const regroup = useSubmit(async (c: Cat, g: CashGroup) => {
    await api(`/gider-kalemleri/${c.id}`, { method: 'PUT', json: { cashGroup: g } });
    await d.reload();
  });
  const src = useApi<{ items: Source[] }>('/gelir-kaynaklari');
  const [srcName, setSrcName] = useState('');
  const addSrc = useSubmit(async (n: string) => {
    await api('/gelir-kaynaklari', { method: 'POST', json: { name: n } });
    setSrcName('');
    await src.reload();
  });
  const toggleSrc = useSubmit(async (s: Source) => {
    await api(`/gelir-kaynaklari/${s.id}`, { method: 'PUT', json: { active: !s.active } });
    await src.reload();
  });
  return (
    <>
      <PageHeader title="Gider kalemleri ve gelir kaynakları" description="Gider ve maliyet hareketlerinde seçilen kalemler ile gelen paranın kaynakları. Aynı gider ve aynı gelir her zaman aynı adla raporlanır." actions={<Link className="dj-btn" href="/masraf-kartlari">Masraf kartları</Link>} />
      <ProcedureNote>
        <ul>
          <li>Hareket girerken kalem bu listeden seçilir; “Elektrik” ile “elektrik faturası” ayrı kalem olmaz.</li>
          <li>Kalem adı sonradan değiştirilmez, çünkü geçmiş raporlar bu adla durur. Kullanılmayan kalemi pasife alın.</li>
          <li>Yeni kalemi merkez yöneticisi ekler. Faaliyet gideri yönetimsel sonuçta giderlere, maliyet (SMM) satılan ürün/hizmet maliyetine yazılır.</li>
          <li>Başlık, giderin hangi grupta toplanacağını belirler: faturalar, kira, maaş, SGK primleri, vergi ve harçlar, tadilat ve temizlik, POS ve banka komisyonları, malzeme, diğer. Kasa defteri ve Gider başlıkları ekranı bu başlıkları kullanır. Değiştirmek geçmiş kayıtları değiştirmez, yalnız gruplamayı değiştirir.</li>
          <li>Gelir kaynakları, kasaya gelen paranın nereden geldiğini gösterir (otopark hasılatı, abonelik…).</li>
        </ul>
      </ProcedureNote>
      <div className="stack">
        {admin ? (
          <Card title="Kalem ekle">
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void add.run(name, kind, group, parentId); }}>
              <Field label="Kalem adı">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />}</Field>
              <Field label="Üst kalem" optional hint="Alt kalem açmak için seçin (ör. Elektrik › Ortak alan). Tür ve başlık üst kalemden gelir.">{(id) => <select id={id} value={parentId} onChange={(e) => setParent(e.target.value)}><option value="">Yok (ana kalem)</option>{(d.data?.items ?? []).filter((c) => c.active && !c.parentId && c.name !== 'Personel maaşı').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>
              {!parentId ? <Field label="Türü">{(id) => <select id={id} value={kind} onChange={(e) => setKind(e.target.value as 'OPEX' | 'COGS')}><option value="OPEX">{KIND.OPEX}</option><option value="COGS">{KIND.COGS}</option></select>}</Field> : null}
              {!parentId ? <Field label="Başlık" optional hint="Boşsa addan önerilir (ör. “SGK” → SGK primleri)">{(id) => <select id={id} value={group} onChange={(e) => setGroup(e.target.value as CashGroup | '')}><option value="">Addan öner</option>{(Object.keys(CASH_GROUP) as CashGroup[]).map((g) => <option key={g} value={g}>{CASH_GROUP[g]}</option>)}</select>}</Field> : null}
              {add.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kalem eklenemedi">{add.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={add.busy} disabled={name.trim().length < 2}>Kalemi kaydet</Button></div>
            </form>
          </Card>
        ) : <Alert tone="info" title="Kalem eklemeyi merkez yöneticisi yapar">Listede olmayan bir kalem gerekiyorsa merkez yöneticisinden eklemesini isteyin.</Alert>}
        <ErrorState error={d.error ?? toggle.error ?? regroup.error} onRetry={d.reload} />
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
            const all = d.data!.items.filter((c) => c.kind === k);
            const rows = all.filter((c) => !c.parentId || !all.some((p) => p.id === c.parentId)).flatMap((p) => [p, ...all.filter((c) => c.parentId === p.id)]);
            return (
              <Card key={k} title={k === 'OPEX' ? 'Faaliyet giderleri' : 'Satılan ürün/hizmet maliyeti (SMM)'}>
                {!rows.length ? <EmptyState title="Bu türde kalem yok" reason="Yukarıdan ekleyebilirsiniz." /> : (
                  <div className="dj-table-wrap">
                    <table className="dj-table">
                      <thead><tr><th>Kalem</th><th>Başlık</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                      <tbody>
                        {rows.map((c) => (
                          <tr key={c.id} className={c.parentId ? 'dj-row-sub' : undefined}>
                            <td>{c.parentId ? <span className="muted" aria-hidden="true">↳ </span> : null}{c.name}{c.parentId ? <span className="sr-only"> (alt kalem: {c.parent})</span> : null}</td>
                            <td>
                              {admin && !c.parentId && c.name !== 'Personel maaşı' ? (
                                <select aria-label={`${c.name} başlığı`} value={c.cashGroup} disabled={regroup.busy} onChange={(e) => void regroup.run(c, e.target.value as CashGroup)}>
                                  {(Object.keys(CASH_GROUP) as CashGroup[]).map((g) => <option key={g} value={g}>{CASH_GROUP[g]}</option>)}
                                </select>
                              ) : CASH_GROUP[c.cashGroup]}
                            </td>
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
        <Card title="Gelir kaynakları" subtitle="Kasaya gelen paranın nereden geldiği. Hareket ve günlük kasa girişinde seçilir.">
          {admin ? (
            <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void addSrc.run(srcName); }}>
              <Field label="Kaynak adı" hint="Örn. Otopark günlük hasılat, Vale hizmeti">{(id) => <input id={id} value={srcName} onChange={(e) => setSrcName(e.target.value)} required minLength={2} maxLength={60} />}</Field>
              {addSrc.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaynak eklenemedi">{addSrc.error.message}</Alert></div> : null}
              <div className="dj-form-actions"><Button variant="primary" type="submit" busy={addSrc.busy} disabled={srcName.trim().length < 2}>Kaynağı kaydet</Button></div>
            </form>
          ) : null}
          <ErrorState error={src.error ?? toggleSrc.error} onRetry={src.reload} />
          {src.data ? (
            src.data.items.length ? (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Kaynak</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {src.data.items.map((s) => (
                      <tr key={s.id}>
                        <td>{s.name}</td>
                        <td>{s.active ? <StatusBadge tone="good">Kullanımda</StatusBadge> : <StatusBadge tone="neutral">Pasif</StatusBadge>}</td>
                        <td>{admin ? <Button size="sm" variant="ghost" busy={toggleSrc.busy} onClick={() => void toggleSrc.run(s)}>{s.active ? 'Pasife al' : 'Etkinleştir'}</Button> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyState title="Gelir kaynağı yok" reason="Henüz kaynak tanımlanmadı." />
          ) : null}
        </Card>
      </div>
    </>
  );
}
