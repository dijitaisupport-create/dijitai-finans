'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, KIND_LABEL } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, SelectOptions, StatusBadge, ProcedureNote, useConfirm } from '@/components/ui';
import { api } from '@/lib/api';
import { useSubmit } from '@/lib/hooks';
import { ChannelAccountDialog, CHANNEL_LABEL, CountDialog, PosDialog, PosRateDialog } from '@/components/cash-dialogs';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface Acc { id: string; name: string; kind: string; businessId: string; branchId: string | null; isAvailable: boolean; informal: boolean; ibanLast4: string | null; posCommissionRate?: string | null; collectionChannel?: string; settlementDays?: number | null; balance: string; lastDate: string | null; inflow: string; outflow: string; source: { name: string; coveredThrough: string | null } | null }

export default function AccountsPage() {
  const meta = useMeta();
  const { data, error, loading, reload } = useApi<{ asOf: string; accounts: Acc[] }>('/hesaplar');
  const [dialog, setDialog] = useState<null | { kind: 'pos'; acc: Acc } | { kind: 'count'; acc: Acc } | { kind: 'rate'; acc: Acc } | { kind: 'channel' }>(null);
  const canApprove = meta.permissions.includes('approve');
  const [filterBiz, setFilterBiz] = useState('');
  const canInformal = meta.permissions.includes('informal_cash');
  const canMark = canInformal && meta.role === 'CENTER_ADMIN';
  const [confirmEl, confirm] = useConfirm();
  const mark = useSubmit(async (a: Acc) => {
    const on = !a.informal;
    const ok = await confirm({
      title: on ? 'Kasayı belgesiz olarak işaretle' : 'Belgesiz işaretini kaldır',
      message: on
        ? <p>{a.name} faturasız nakit akışı olan bir kasa olarak izlenir: yeni kayıtları varsayılan olarak faturasız girilir, eksik belge listesine düşmez, defterini yalnız “Belgesiz kasalar” izni olanlar görür. Grup toplamları değişmez.</p>
        : <p>{a.name} normal kasa olur. Geçmiş kayıtların faturasız işareti değişmez; yeni kayıtlar varsayılan olarak faturalı girilir.</p>,
      undo: 'İşaret istendiği zaman geri alınabilir. Kayıtlar silinmez veya değişmez.',
      confirmLabel: on ? 'Belgesiz olarak işaretle' : 'İşareti kaldır',
    });
    if (!ok) return;
    await api(`/hesaplar/${a.id}/belgesiz`, { method: 'PUT', json: { informal: on } });
    await reload();
  });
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
      {mark.error ? <Alert tone="critical" title="İşaret değiştirilemedi">{mark.error.message}</Alert> : null}
      {confirmEl}
      {loading && !data ? <Loading /> : null}
      {data ? (
        <div className="stack">
          {groups.map((g) => {
            const rows = list.filter((a) => a.kind === g);
            return (
              <Card key={g} title={g === 'BANK' ? 'Banka hesapları' : g === 'CASH' ? 'Kasalar' : 'Bekleyen tahsilat (bankaya geçmemiş kart, yemek kartı ve online platform satışları)'} actions={g === 'POS_PENDING' && meta.role === 'CENTER_ADMIN' ? <Button size="sm" onClick={() => setDialog({ kind: 'channel' })}>Tahsilat kanalı ekle</Button> : undefined}>
                {rows.length ? (
                  <div className="dj-table-wrap">
                    <table className="dj-table">
                      <thead><tr><th>Hesap</th><th>İşletme / şube</th><th className="num">Bu ay giriş</th><th className="num">Bu ay çıkış</th><th className="num">Bakiye</th><th>Son hareket</th><th>Kaynak güncelliği</th><th><span className="visually-hidden">İşlemler</span></th></tr></thead>
                      <tbody>
                        {rows.map((a) => (
                          <tr key={a.id}>
                            <td><Link href={`/kaynak?metric=${g === 'POS_PENDING' ? 'posPending' : 'availableCash'}&from=${data.asOf.slice(0, 8)}01&to=${data.asOf}&businessId=${a.businessId}${a.branchId ? `&branchId=${a.branchId}` : ''}`}>{a.name}</Link>{a.ibanLast4 ? <span className="muted"> ···{a.ibanLast4}</span> : null}{a.informal ? <> <StatusBadge tone="info">Belgesiz</StatusBadge></> : null}{g === 'POS_PENDING' ? <div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}><StatusBadge tone="neutral">{CHANNEL_LABEL[a.collectionChannel ?? 'CARD'] ?? 'Kart (POS)'}</StatusBadge> {a.posCommissionRate ? `Komisyon oranı %${Number(a.posCommissionRate).toLocaleString('tr-TR')}` : 'Komisyon oranı girilmedi'}{a.collectionChannel && a.collectionChannel !== 'CARD' ? ` · ${a.settlementDays != null ? `Ödeme süresi ${a.settlementDays} gün` : 'Ödeme süresi girilmedi'}` : null}</div> : null}</td>
                            <td>{bizName(meta, a.businessId)} · {branchName(meta, a.branchId)}</td>
                            <td className="num"><Money value={a.inflow} /></td>
                            <td className="num"><Money value={a.outflow} /></td>
                            <td className="num"><strong><Money value={a.balance} /></strong></td>
                            <td>{date(a.lastDate)}</td>
                            <td>{a.source?.coveredThrough ? `${date(a.source.coveredThrough)}'e kadar` : <StatusBadge tone="warning">Kaynak yok</StatusBadge>}</td>
                            <td>
                              {g === 'POS_PENDING' ? (
                                <div className="row" style={{ gap: 6 }}>
                                  {Number(a.balance) > 0 ? <Button size="sm" onClick={() => setDialog({ kind: 'pos', acc: a })}>Banka geçişini kaydet</Button> : null}
                                  {canApprove ? <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'rate', acc: a })}>{a.collectionChannel && a.collectionChannel !== 'CARD' ? 'Oran ve süreyi değiştir' : a.posCommissionRate ? 'Oranı değiştir' : 'Komisyon oranı gir'}</Button> : null}
                                </div>
                              ) : null}
                              {g === 'CASH' && (!a.informal || canInformal) ? (
                                <div className="row" style={{ gap: 6 }}>
                                  <Link className="dj-btn" data-size="sm" href={`/kasa-defteri?accountId=${a.id}`}>Kasa defteri</Link>
                                  <Button size="sm" onClick={() => setDialog({ kind: 'count', acc: a })}>Kasa sayımı gir</Button>
                                  {canMark ? <Button size="sm" variant="ghost" busy={mark.busy} onClick={() => void mark.run(a)}>{a.informal ? 'Belgesiz işaretini kaldır' : 'Belgesiz olarak işaretle'}</Button> : null}
                                </div>
                              ) : null}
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
      {dialog?.kind === 'rate' ? <PosRateDialog acc={dialog.acc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(); }} /> : null}
      {dialog?.kind === 'channel' ? <ChannelAccountDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(); }} /> : null}
      {dialog?.kind === 'count' ? <CountDialog acc={dialog.acc} onClose={() => setDialog(null)} onDone={() => void reload()} /> : null}
    </>
  );
}
