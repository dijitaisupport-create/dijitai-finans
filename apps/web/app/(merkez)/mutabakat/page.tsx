'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { PosReconciliation } from '@/components/pos-reconciliation';
import { date, dateTime, REVIEW_LABEL } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, PageHeader, StatusBadge, ProcedureNote, useConfirm } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface Q {
  items: { id: string; kind: string; title: string; amount: string | null; businessId: string | null; refType: string | null; refId: string | null; createdAt: string; assignedTo: string | null; assignedToId: string | null }[];
  checks: { kind: string; title: string; amount: string | null; businessId: string; href?: string }[];
  assignees: { id: string; name: string }[];
}
interface Count { id: string; account: string; businessId: string; date: string; expected: string; counted: string; difference: string; journalId: string | null }
interface Lock { businessId: string; month: string; lockedAt: string }

export default function ReconPage() {
  const meta = useMeta();
  const q = useApi<Q>('/mutabakat/kuyruk');
  const counts = useApi<Count[]>('/mutabakat/kasa-sayim');
  const locks = useApi<Lock[]>('/donemler');
  const [resolve, setResolve] = useState<Q['items'][number] | null>(null);
  const [text, setText] = useState('');
  const assign = useSubmit(async (id: string, userId: string) => {
    await api(`/mutabakat/kuyruk/${id}/ata`, { method: 'POST', json: { userId } });
    await q.reload();
  });
  const res = useSubmit(async () => {
    await api(`/mutabakat/kuyruk/${resolve!.id}/coz`, { method: 'POST', json: { resolution: text } });
    setResolve(null);
    setText('');
    await q.reload();
  });
  const [lockBiz, setLockBiz] = useState(meta.businesses[0]?.id ?? '');
  const [lockMonth, setLockMonth] = useState('');
  const [confirmEl, confirm] = useConfirm();
  const askLock = async () => {
    if (await confirm({ title: 'Dönemi kilitle', confirmLabel: 'Dönemi kilitle', message: <p style={{ margin: 0 }}><strong>{bizName(meta, lockBiz)}</strong> için <strong>{lockMonth}</strong> dönemine artık yeni kayıt, düzeltme veya ters kayıt girilemez. Açık inceleme kalmadığından emin olun.</p>, undo: 'Kilit bu ekrandan açılamaz. Kilitli döneme ait düzeltme, açık bir sonraki dönemde gerekçeli kayıtla yapılır.' })) void lock.run();
  };
  const lock = useSubmit(async () => {
    await api('/donemler/kilitle', { method: 'POST', json: { businessId: lockBiz, month: lockMonth } });
    await locks.reload();
  });
  const refLink = (i: Q['items'][number]) => (i.refType === 'journal' && i.refId ? `/hareketler/${i.refId}` : i.refType === 'transfer' ? '/transferler' : i.refType === 'import_batch' && i.refId ? `/aktarim/${i.refId}` : null);
  return (
    <>
      <PageHeader title="Kontrol ve mutabakat" description="Kasa sayım farkları, doğrulanmamış grup içi işlemler, aktarım hataları ve otomatik kontroller. Her kayda sorumlu atanabilir; çözüm gerekçesi denetim kaydına yazılır." actions={<Link className="dj-btn" href="/hesaplar">Kasa sayımı gir</Link>} />
      <ProcedureNote>
        <ol>
          <li>Kasa farkları, doğrulama bekleyen iç transferler ve aktarım hataları inceleme kuyruğuna düşer.</li>
          <li>Her kayda bir sorumlu atayın. Sorumlu nedeni araştırıp çözüm açıklamasıyla kaydı kapatır; açıklama denetim kaydına yazılır.</li>
          <li>Ay içindeki tüm incelemeler kapandığında dönemi kilitleyin. Kilitli döneme kayıt girilemez.</li>
        </ol>
      </ProcedureNote>
      <div className="stack">
        <Card title="Otomatik kontroller" subtitle="Her açılışta yeniden hesaplanır. Belirsiz farklar gizlenmez.">
          {q.data ? (q.data.checks.length ? (
            <ul style={{ margin: 0, paddingLeft: 18 }} className="stack">
              {q.data.checks.map((c, i) => <li key={i}><StatusBadge tone="warning">{REVIEW_LABEL[c.kind] ?? c.kind}</StatusBadge> {bizName(meta, c.businessId)}: {c.title} {c.amount ? <strong><Money value={c.amount} /></strong> : null}{c.href ? <> · <Link href={c.href}>Aç</Link></> : null}</li>)}
            </ul>
          ) : <EmptyState title="Kontroller temiz" reason="Bekleyen eski POS, grup içi fark veya güncel olmayan kaynak yok." />) : <Loading />}
        </Card>
        <PosReconciliation />
        <Card title={`İnceleme kuyruğu${q.data ? ` (${q.data.items.length})` : ''}`}>
          <ErrorState error={q.error ?? assign.error} onRetry={q.reload} />
          {q.data && !q.data.items.length ? <EmptyState title="Açık inceleme yok" reason="Yeni kasa farkı, transfer veya aktarım hatası oluştuğunda burada listelenir." /> : null}
          {q.data?.items.length ? (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Tür</th><th>Konu</th><th>İşletme</th><th className="num">Tutar</th><th>Oluşma</th><th>Sorumlu</th><th><span className="visually-hidden">İşlemler</span></th></tr></thead>
                <tbody>
                  {q.data.items.map((i) => (
                    <tr key={i.id}>
                      <td><StatusBadge tone="warning">{REVIEW_LABEL[i.kind] ?? i.kind}</StatusBadge></td>
                      <td>{refLink(i) ? <Link href={refLink(i)!}>{i.title}</Link> : i.title}</td>
                      <td>{i.businessId ? bizName(meta, i.businessId) : '—'}</td>
                      <td className="num"><Money value={i.amount} /></td>
                      <td>{dateTime(i.createdAt)}</td>
                      <td>
                        <select aria-label={`${i.title} için sorumlu`} className="dj-btn" data-size="sm" value={i.assignedToId ?? ''} onChange={(e) => e.target.value && void assign.run(i.id, e.target.value)}>
                          <option value="">Atanmadı</option>
                          {q.data!.assignees.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </select>
                      </td>
                      <td>{i.kind === 'INTERCO_UNVERIFIED' ? <Link href="/transferler">Doğrula →</Link> : <Button size="sm" onClick={() => setResolve(i)}>Çözüldü olarak kapat</Button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
        <div className="grid-2">
          <Card title="Son kasa sayımları">
            {counts.data?.length ? (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Tarih</th><th>Kasa</th><th className="num">Beklenen</th><th className="num">Sayılan</th><th className="num">Fark</th></tr></thead>
                  <tbody>{counts.data.map((c) => <tr key={c.id}><td>{date(c.date)}</td><td>{c.account}</td><td className="num"><Money value={c.expected} /></td><td className="num"><Money value={c.counted} /></td><td className="num">{c.journalId ? <Link href={`/hareketler/${c.journalId}`}><Money value={c.difference} sign /></Link> : <Money value={c.difference} />}</td></tr>)}</tbody>
                </table>
              </div>
            ) : counts.data ? <EmptyState title="Sayım yok" reason="Banka ve kasa sayfasından gün sonu sayımı girin." /> : <Loading />}
          </Card>
          <Card title="Dönem kapanışı" subtitle="Kilitli döneme yeni kayıt veya düzeltme girilemez (veritabanında da engellenir).">
            {meta.permissions.includes('period_close') ? (
              <form className="dj-form" onSubmit={(e) => { e.preventDefault(); void askLock(); }}>
                <Field label="İşletme">{(id) => <select id={id} value={lockBiz} onChange={(e) => setLockBiz(e.target.value)}>{meta.businesses.map((b) => <option key={b.id} value={b.id}>{b.shortName}</option>)}</select>}</Field>
                <Field label="Ay">{(id) => <input id={id} type="month" value={lockMonth} onChange={(e) => setLockMonth(e.target.value)} required />}</Field>
                {lock.error ? <div style={{ gridColumn: '1/-1' }}><Alert tone="critical" title="Kilitlenemedi">{lock.error.message}</Alert></div> : null}
                <div className="dj-form-actions"><Button variant="primary" type="submit" busy={lock.busy} disabled={!lockMonth}>Dönemi kilitle</Button></div>
              </form>
            ) : <Alert tone="info" title="Dönem kapanışı merkez yöneticisi izni gerektirir" />}
            <ul>{(locks.data ?? []).map((l) => <li key={`${l.businessId}${l.month}`}>{bizName(meta, l.businessId)} · {l.month} <span className="muted">({dateTime(l.lockedAt)})</span></li>)}</ul>
          </Card>
        </div>
      </div>
      <Dialog open={!!resolve} onClose={() => setResolve(null)} title="İncelemeyi kapat">
        <p style={{ margin: 0 }}>{resolve?.title}</p>
        <Field label="Çözüm açıklaması" hint="En az 5 karakter. Örn. “Sayım tekrarlandı, fark kasiyer hatası; tutanak alındı.”">{(id) => <textarea id={id} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
        {res.error ? <Alert tone="critical" title="Kapatılamadı">{res.error.message}</Alert> : null}
        <div className="row"><Button variant="primary" busy={res.busy} disabled={text.trim().length < 5} onClick={() => void res.run()}>İncelemeyi kapat</Button><Button onClick={() => setResolve(null)}>Vazgeç</Button></div>
      </Dialog>
    {confirmEl}
    </>
  );
}
