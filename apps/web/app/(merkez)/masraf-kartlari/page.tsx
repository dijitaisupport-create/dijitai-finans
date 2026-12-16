'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { FormEvent, Fragment, Suspense, useMemo, useState } from 'react';
import { Heading, headingOf, HEADING_LABEL, HEADING_SHORT, HEADINGS } from '@/lib/headings';
import { api, newKey } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date, monthName, tl } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Money, MoneyInput, normalizeAmount, PageHeader, ProcedureNote, SearchSelect, Segmented, SelectOptions, StatusBadge, Tone, useConfirm } from '@/components/ui';
import { ColumnChart, monthLabel } from '@/components/ui/charts';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

interface CardView {
  id: string; name: string; businessId: string; branchId: string | null; allocation: string | null; activityId: string | null; categoryId: string; category: string; kind: 'OPEX' | 'COGS'; heading?: string;
  counterpartyId: string | null; counterparty: string | null; intervalMonths: number; dueDay: number; amountMode: 'FIXED' | 'ESTIMATED'; amount: string | null; startMonth: string; endMonth: string | null; note: string | null; active: boolean;
  cardKind?: 'GENERAL' | 'SUBSCRIPTION' | 'CONTRACT'; contractNo?: string | null; contractEnd?: string | null; responsible?: string | null; invoiceDay?: number | null; defaultAccountId?: string | null;
}
interface AnalysisCard extends CardView { current: string | null; previous: string | null; avg3: string | null; avg3Months: number; series: { month: string; amount: string | null }[]; accrued: string; paid: string; remaining: string }
interface Analysis {
  month: string; months: string[]; cards: AnalysisCard[];
  movements: { journalId: string; cardId: string; card: string; period: string; date: string; businessId: string; documentNo: string | null; amount: string; mode: 'PAID' | 'ACCRUED'; remaining: string }[];
  units: { businessId: string; branchId: string | null; current: string; previous: string; remaining: string; cards: number }[];
  totals: { current: string; previous: string; accrued: string; paid: string; remaining: string };
}
type View = 'takvim' | 'kartlar' | 'hareketler';
const CARD_KIND: Record<string, string> = { GENERAL: 'Düzenli gider', SUBSCRIPTION: 'Abonelik', CONTRACT: 'Sözleşme' };

/** 12 aylık mini sütunlar (tablo içinde eğilim); boş ay gri çizgi */
function Sparkbars({ series, label }: { series: { month: string; amount: string | null }[]; label: string }) {
  const max = Math.max(0, ...series.map((x) => Number(x.amount ?? 0)));
  const W = 96, H = 24, bw = W / series.length;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {series.map((x, i) => {
        const v = Number(x.amount ?? 0);
        const h = max > 0 && x.amount ? Math.max(2, (v / max) * (H - 2)) : 1;
        return <rect key={x.month} x={i * bw + 1} y={H - h} width={bw - 2} height={h} rx={1} fill={x.amount ? 'var(--dj-series-1)' : 'var(--dj-border-strong)'}><title>{`${monthLabel(x.month)}: ${x.amount ? tl(x.amount) : 'kayıt yok'}`}</title></rect>;
      })}
    </svg>
  );
}
interface Expected { value: string | null; basis: 'FIXED' | 'ESTIMATE' | 'AVERAGE' | 'NONE' }
interface CardRow extends CardView { lastRecorded: { period: string; amount: string; journalId: string } | null; expected: Expected }
interface Item { card: CardView; period: string; dueDate: string; status: 'RECORDED' | 'OVERDUE' | 'DUE_SOON' | 'UPCOMING'; expected: Expected; recorded: { amount: string; journalId: string; type: string; date: string } | null; variance: string | null; variancePct: string | null }
interface Calendar { month: string; today: string; items: Item[]; totals: { count: number; recorded: number; overdue: number; dueSoon: number; recordedAmount: string; pendingExpected: string; pendingUnknown: number } }

const STATUS: Record<Item['status'], { tone: Tone; label: string }> = {
  RECORDED: { tone: 'good', label: 'Kaydedildi' },
  OVERDUE: { tone: 'critical', label: 'Vadesi geçti' },
  DUE_SOON: { tone: 'warning', label: '7 gün içinde' },
  UPCOMING: { tone: 'neutral', label: 'İleride' },
};
const BASIS: Record<Expected['basis'], string> = { FIXED: 'sabit tutar', ESTIMATE: 'tahmini', AVERAGE: 'son kayıtların ortalaması', NONE: '' };
const INTERVAL: Record<number, string> = { 1: 'Her ay', 2: 'İki ayda bir', 3: 'Üç ayda bir', 6: 'Altı ayda bir', 12: 'Yılda bir' };
const shiftMonth = (m: string, d: number) => {
  const [y, mm] = m.split('-').map(Number);
  const i = y * 12 + mm - 1 + d;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};

/** Satırları başlığa göre gruplar (başlık sırası sabit) */
function byHeading<T>(rows: T[], get: (r: T) => string | undefined): [Heading, T[]][] {
  return HEADINGS.map((h) => [h, rows.filter((r) => headingOf(get(r)) === h)] as [Heading, T[]]).filter(([, xs]) => xs.length > 0);
}

export default function RecurringExpensesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <RecurringExpenses />
    </Suspense>
  );
}

function RecurringExpenses() {
  const params = useSearchParams();
  const meta = useMeta();
  // Ödenecekler ekranından gelen ay: /masraf-kartlari?ay=YYYY-AA
  const ay = params.get('ay');
  const [month, setMonth] = useState(ay && /^\d{4}-\d{2}$/.test(ay) ? ay : '');
  const [businessId, setBusiness] = useState('');
  const [branchId, setBranch] = useState('');
  const [view, setView] = useState<View>(params.get('gorunum') === 'kartlar' ? 'kartlar' : params.get('gorunum') === 'hareketler' ? 'hareketler' : 'takvim');
  const [detail, setDetail] = useState<AnalysisCard | null>(null);
  const qs = new URLSearchParams();
  if (month) qs.set('month', month);
  if (businessId) qs.set('businessId', businessId);
  const cal = useApi<Calendar>(`/masraf-kartlari/takvim${qs.size ? `?${qs}` : ''}`);
  if (branchId) qs.set('branchId', branchId);
  const ana = useApi<Analysis>(`/masraf-kartlari/analiz${qs.size ? `?${qs}` : ''}`);
  const cards = useApi<CardRow[]>('/masraf-kartlari');
  const [recording, setRecording] = useState<Item | null>(null);
  const [editing, setEditing] = useState<CardView | 'new' | null>(null);
  const [confirmEl, confirm] = useConfirm();
  const toggle = useSubmit(async (c: CardRow) => {
    await api(`/masraf-kartlari/${c.id}`, { method: 'PUT', json: { active: !c.active } });
    await Promise.all([cards.reload(), cal.reload(), ana.reload()]);
  });
  const m = cal.data?.month ?? month;
  const reloadAll = async () => { await Promise.all([cards.reload(), cal.reload(), ana.reload()]); };
  const visibleCards = (cards.data ?? []).filter((c) => (!businessId || c.businessId === businessId) && (!branchId || c.branchId === branchId));
  const anaRow = new Map((ana.data?.cards ?? []).map((c) => [c.id, c]));
  return (
    <>
      <PageHeader title="Masraf kartları" description="Elektrik, su, kira, SGK, vergi, temizlik gibi düzenli giderler başlık başlık. Her ay hangi faturanın beklendiğini, hangisinin girildiğini ve tahminle farkını gösterir." actions={<div className="row" style={{ flexWrap: 'wrap' }}><Link className="dj-btn" href="/gider-basliklari">Başlıklara göre giderler</Link><Button variant="primary" onClick={() => setEditing('new')}>Masraf kartı ekle</Button></div>} />
      <ProcedureNote>
        <ul>
          <li>Kart yalnız bir hatırlatma ve tahmindir. Tahmini tutar hiçbir rakama gider olarak girmez; gider, faturayı gerçek tutarıyla kaydettiğinizde oluşur.</li>
          <li>Fatura geldi ama ödenmediyse “Fatura geldi, sonra ödenecek” seçin: gider o aya yazılır, karttaki tedarikçiye borç açılır. Ödeme sonra “Borç ödemesi” ile girilir.</li>
          <li>Bir kartın bir ayı yalnız bir kez kaydedilir. Yanlış girdiyseniz kaydı ters çevirip yeniden girin.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki ay" onClick={() => m && setMonth(shiftMonth(m, -1))}>‹</Button>
            <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} />
            <Button size="sm" type="button" aria-label="Sonraki ay" onClick={() => m && setMonth(shiftMonth(m, 1))}>›</Button>
          </div>
        )}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => { setBusiness(e.target.value); setBranch(''); }}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        <Field label="Şube">{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={meta.branches.filter((b) => !businessId || b.businessId === businessId).map((b) => ({ id: b.id, name: b.name }))} placeholder="Tüm şubeler" /></select>}</Field>
      </form>
      <div className="dj-seg-scroll" style={{ marginBottom: 'var(--dj-space-4)' }}><Segmented label="Görünüm" value={view} onChange={setView} options={[{ value: 'takvim', label: 'Bu ayın takvimi' }, { value: 'kartlar', label: 'Kartlar' }, { value: 'hareketler', label: 'Hareketler' }]} /></div>
      {view === 'takvim' ? <ErrorState error={cal.error} onRetry={cal.reload} /> : null}
      {view === 'takvim' && cal.loading && !cal.data ? <Loading /> : null}
      {view === 'takvim' && cal.data ? (
        <div className="stack">
          <div className="grid-kpi">
            <div className="dj-kpi"><div className="dj-kpi-label">{monthName(cal.data.month)} ödemesi olan kart</div><div className="dj-kpi-value">{cal.data.totals.count}</div><div className="muted" style={{ fontSize: 12 }}>{cal.data.totals.recorded} kaydedildi</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Vadesi geçmiş, girilmemiş</div><div className="dj-kpi-value">{cal.data.totals.overdue}</div><div className="muted" style={{ fontSize: 12 }}>{cal.data.totals.dueSoon} kalem 7 gün içinde</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Kaydedilen (gerçekleşen)</div><div className="dj-kpi-value"><Money value={cal.data.totals.recordedAmount} /></div><div className="muted" style={{ fontSize: 12 }}>Dönem toplamı</div></div>
            <div className="dj-kpi"><div className="dj-kpi-label">Girilmemişlerin tahmini</div><div className="dj-kpi-value"><Money value={cal.data.totals.pendingExpected} /></div><div className="muted" style={{ fontSize: 12 }}>Tahmindir, gidere dahil değil{cal.data.totals.pendingUnknown ? ` · ${cal.data.totals.pendingUnknown} kalemin tutarı bilinmiyor` : ''}</div></div>
          </div>
          <Card title={`${monthName(cal.data.month)} masraf takvimi`}>
            {!cal.data.items.length ? (
              <EmptyState title="Bu ay ödemesi olan masraf kartı yok" reason={cards.data?.length ? 'Kartların ödeme ayları bu aya denk gelmiyor ya da kartlar pasif.' : 'Elektrik, su, ödenen kira gibi düzenli giderleriniz için kart ekleyin; her ay neyin beklendiğini burada görürsünüz.'} action={<Button variant="primary" onClick={() => setEditing('new')}>Masraf kartı ekle</Button>} />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Kart</th><th>Vade</th><th>Durum</th><th className="num">Beklenen</th><th className="num">Gerçekleşen</th><th className="num">Fark</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {byHeading(cal.data.items, (i) => i.card.heading).map(([h, items]) => (
                      <Fragment key={h}>
                        <tr className="dj-row-section">
                          <th colSpan={3} scope="colgroup">{HEADING_LABEL[h]}</th>
                          <th className="num">{items.some((i) => i.expected.value) ? <Money value={items.reduce((a, i) => a + Number(i.expected.value ?? 0), 0).toFixed(2)} /> : null}</th>
                          <th className="num">{items.some((i) => i.recorded) ? <Money value={items.reduce((a, i) => a + Number(i.recorded?.amount ?? 0), 0).toFixed(2)} /> : null}</th>
                          <th colSpan={2} />
                        </tr>
                    {items.map((i) => (
                      <tr key={i.card.id}>
                        <td><strong>{i.card.name}</strong><div className="muted" style={{ fontSize: 12 }}>{i.card.category} · {bizName(meta, i.card.businessId)}{i.card.branchId ? ` · ${branchName(meta, i.card.branchId)}` : ''}{i.card.counterparty ? ` · ${i.card.counterparty}` : ''}</div></td>
                        <td>{date(i.dueDate)}</td>
                        <td><StatusBadge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</StatusBadge></td>
                        <td className="num">{i.expected.value ? <><Money value={i.expected.value} /><div className="muted" style={{ fontSize: 12 }}>{BASIS[i.expected.basis]}</div></> : <span className="muted">Bilinmiyor</span>}</td>
                        <td className="num">{i.recorded ? <Link href={`/hareketler/${i.recorded.journalId}`}><Money value={i.recorded.amount} /></Link> : '—'}</td>
                        <td className="num">{i.variance ? <><Money value={i.variance} sign />{i.variancePct ? <div className="muted" style={{ fontSize: 12 }}>{Number(i.variancePct) < 0 ? '−' : '+'}%{Math.abs(Number(i.variancePct)).toLocaleString('tr-TR')}</div> : null}{i.variancePct && Math.abs(Number(i.variancePct)) >= 20 ? <StatusBadge tone="warning">Tahminden %20+ farklı</StatusBadge> : null}</> : '—'}</td>
                        <td>{!i.recorded ? <Button size="sm" variant={i.status === 'OVERDUE' ? 'primary' : 'secondary'} onClick={() => setRecording(i)}>Faturayı kaydet</Button> : null}</td>
                      </tr>
                    ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
      {view !== 'takvim' && ana.data ? (
        <div className="grid-kpi" style={{ marginBottom: 'var(--dj-space-4)' }}>
          <div className="dj-kpi"><div className="dj-kpi-label">{monthName(ana.data.month)} gideri</div><div className="dj-kpi-value"><Money value={ana.data.totals.current} /></div><div className="muted" style={{ fontSize: 12 }}>Geçen ay <Money value={ana.data.totals.previous} /> · kartlara bağlı kayıtlar</div></div>
          <div className="dj-kpi"><div className="dj-kpi-label">Tahakkuk eden (12 ay)</div><div className="dj-kpi-value"><Money value={ana.data.totals.accrued} /></div><div className="muted" style={{ fontSize: 12 }}>Kaydedilen fatura toplamı</div></div>
          <div className="dj-kpi"><div className="dj-kpi-label">Ödenen</div><div className="dj-kpi-value"><Money value={ana.data.totals.paid} /></div><div className="muted" style={{ fontSize: 12 }}>Peşin ödenen + borcu kapanan</div></div>
          <div className="dj-kpi"><div className="dj-kpi-label">Kalan borç</div><div className="dj-kpi-value"><Money value={ana.data.totals.remaining} /></div><div className="muted" style={{ fontSize: 12 }}>Vadeli faturaların açık kısmı</div></div>
        </div>
      ) : null}
      {view !== 'takvim' ? <ErrorState error={ana.error} onRetry={ana.reload} /> : null}
      {view === 'kartlar' ? (
      <Card title="Kartlar" subtitle="Bu ay, geçen ay, son 3 ayın ortalaması ve 12 aylık eğilim. Kartın adına tıklayınca ayrıntı ve grafik açılır. Kart silinmez; artık ödenmeyen gider için pasife alın.">
        <ErrorState error={cards.error ?? toggle.error} onRetry={cards.reload} />
        {cards.data && !visibleCards.length ? <EmptyState title="Henüz masraf kartı yok" reason="İlk kartınızı ekleyin: örneğin bir şubenin elektriği, her ayın 20'si, tahmini 6.500 ₺." action={<Button variant="primary" onClick={() => setEditing('new')}>Masraf kartı ekle</Button>} /> : null}
        {visibleCards.length ? (
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Kart</th><th className="num">Bu ay</th><th className="num">Geçen ay</th><th className="num">3 ay ort.</th><th>12 ay</th><th className="num">Kalan borç</th><th><span className="sr-only">İşlem</span></th></tr></thead>
              <tbody>
                {byHeading(visibleCards, (c) => c.heading).map(([h, list]) => (
                  <Fragment key={h}>
                    <tr className="dj-row-section"><th colSpan={7} scope="colgroup">{HEADING_LABEL[h]} <span className="muted">({list.length} kart)</span></th></tr>
                {list.map((c) => {
                  const an = anaRow.get(c.id);
                  return (
                  <tr key={c.id}>
                    <td><button type="button" className="dj-linkbtn" onClick={() => an && setDetail(an)}><strong>{c.name}</strong></button> {!c.active ? <StatusBadge tone="neutral">Pasif</StatusBadge> : null}{c.cardKind && c.cardKind !== 'GENERAL' ? <> <StatusBadge tone="info">{CARD_KIND[c.cardKind]}</StatusBadge></> : null}<div className="muted" style={{ fontSize: 12 }}>{c.category} · {bizName(meta, c.businessId)}{c.branchId ? ` · ${branchName(meta, c.branchId)}` : c.allocation === 'UNALLOCATED' ? ' · dağıtılmamış' : ' · merkez'} · {INTERVAL[c.intervalMonths].toLocaleLowerCase('tr-TR')}, ayın {c.dueDay}&apos;i{c.responsible ? ` · sorumlu ${c.responsible}` : ''}</div></td>
                    <td className="num">{an?.current ? <Money value={an.current} /> : <span className="muted">—</span>}</td>
                    <td className="num">{an?.previous ? <Money value={an.previous} /> : <span className="muted">—</span>}</td>
                    <td className="num">{an?.avg3 ? <><Money value={an.avg3} />{an.avg3Months < 3 ? <div className="muted" style={{ fontSize: 12 }}>{an.avg3Months} ay</div> : null}</> : <span className="muted">—</span>}</td>
                    <td>{an ? <Sparkbars series={an.series} label={`${c.name} 12 aylık tutarlar`} /> : null}</td>
                    <td className="num">{an && Number(an.remaining) > 0 ? <Money value={an.remaining} /> : <span className="muted">—</span>}</td>
                    <td><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      <Button size="sm" onClick={() => setEditing(c)}>Kartı düzenle</Button>
                      <Button size="sm" variant="ghost" busy={toggle.busy} onClick={async () => {
                        if (!c.active || await confirm({ title: 'Kartı pasife al', confirmLabel: 'Kartı pasife al', message: <p style={{ margin: 0 }}><strong>{c.name}</strong> takvimde artık beklenmeyecek. Geçmiş kayıtlar değişmez.</p>, undo: 'Aynı satırdan “Kartı etkinleştir” ile geri alabilirsiniz.' })) void toggle.run(c);
                      }}>{c.active ? 'Pasife al' : 'Kartı etkinleştir'}</Button>
                    </div></td>
                  </tr>
                  );
                })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>
      ) : null}
      {view === 'kartlar' && ana.data && ana.data.units.length > 1 ? (
        <Card title="Firma ve şubeye göre" subtitle="Kartlara bağlı giderin bu ay ve geçen ay toplamı, kalan borç.">
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>İşletme · şube</th><th className="num">Kart</th><th className="num">Bu ay</th><th className="num">Geçen ay</th><th className="num">Kalan borç</th></tr></thead>
              <tbody>
                {ana.data.units.map((u) => (
                  <tr key={`${u.businessId}|${u.branchId}`}><td>{bizName(meta, u.businessId)} · {u.branchId ? branchName(meta, u.branchId) : 'şubesiz'}</td><td className="num">{u.cards}</td><td className="num"><Money value={u.current} /></td><td className="num"><Money value={u.previous} /></td><td className="num"><Money value={u.remaining} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      {view === 'hareketler' && ana.data ? (
        <Card title="Hareketler" subtitle="Kartlardan kaydedilen faturalar (son 12 ay). Kalan, vadeli faturanın henüz ödenmemiş kısmıdır; ödeme en eski faturaya mahsup edilir.">
          {!ana.data.movements.length ? <EmptyState title="Kayıt yok" reason="Takvimden “Faturayı kaydet” ile girilen faturalar burada listelenir." /> : (
            <div className="dj-table-wrap" style={{ maxHeight: 560 }}>
              <table className="dj-table">
                <thead><tr><th>Tarih</th><th>Kart</th><th>Dönem</th><th>Durum</th><th className="num">Tutar (KDV hariç)</th><th className="num">Kalan</th></tr></thead>
                <tbody>
                  {ana.data.movements.map((mv) => (
                    <tr key={mv.journalId}>
                      <td>{date(mv.date)}</td>
                      <td><Link href={`/hareketler/${mv.journalId}`}>{mv.card}</Link><div className="muted" style={{ fontSize: 12 }}>{bizName(meta, mv.businessId)}{mv.documentNo ? ` · fatura ${mv.documentNo}` : ''}</div></td>
                      <td>{monthName(mv.period)}</td>
                      <td>{mv.mode === 'PAID' ? <StatusBadge tone="good">Peşin ödendi</StatusBadge> : Number(mv.remaining) > 0 ? <StatusBadge tone="warning">Ödenecek</StatusBadge> : <StatusBadge tone="good">Ödendi</StatusBadge>}</td>
                      <td className="num"><Money value={mv.amount} /></td>
                      <td className="num">{Number(mv.remaining) > 0 ? <Money value={mv.remaining} /> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
      <Dialog open={!!detail} onClose={() => setDetail(null)} title={detail ? detail.name : ''}>
        {detail ? (
          <div className="stack">
            <ColumnChart rows={detail.series.map((x) => ({ x: x.month, values: { a: x.amount === null ? null : Number(x.amount) } }))} series={[{ key: 'a', label: 'Tutar', color: 'var(--dj-series-1)' }]} xLabel={monthLabel} caption={`${detail.name} son 12 ay`} />
            <dl className="dj-dl">
              <dt>Bu ay</dt><dd>{detail.current ? tl(detail.current) : '—'}</dd>
              <dt>Geçen ay</dt><dd>{detail.previous ? tl(detail.previous) : '—'}</dd>
              <dt>Son 3 ay ortalaması</dt><dd>{detail.avg3 ? `${tl(detail.avg3)}${detail.avg3Months < 3 ? ` (${detail.avg3Months} aylık kayıt)` : ''}` : '—'}</dd>
              <dt>Tahakkuk / ödenen / kalan (12 ay)</dt><dd>{tl(detail.accrued)} / {tl(detail.paid)} / {tl(detail.remaining)}</dd>
              <dt>Tür</dt><dd>{CARD_KIND[detail.cardKind ?? 'GENERAL']}{detail.contractNo ? ` · no ${detail.contractNo}` : ''}{detail.contractEnd ? ` · bitiş ${date(detail.contractEnd)}` : ''}</dd>
              <dt>Fatura ve ödeme günü</dt><dd>{detail.invoiceDay ? `fatura ayın ${detail.invoiceDay}'i · ` : ''}ödeme ayın {detail.dueDay}&apos;i</dd>
              <dt>Varsayılan ödeme hesabı</dt><dd>{detail.defaultAccountId ? (meta.accounts.find((x) => x.id === detail.defaultAccountId)?.name ?? '—') : 'Tanımlı değil'}</dd>
              {detail.responsible ? <><dt>Sorumlu</dt><dd>{detail.responsible}</dd></> : null}
            </dl>
          </div>
        ) : null}
      </Dialog>
      <Dialog open={!!recording} onClose={() => setRecording(null)} title={recording ? `${recording.card.name} · ${monthName(recording.period)}` : ''}>
        {recording ? <RecordForm item={recording} today={cal.data?.today ?? ''} onDone={async () => { setRecording(null); await reloadAll(); }} /> : null}
      </Dialog>
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Masraf kartı ekle' : 'Masraf kartını düzenle'}>
        {editing ? <CardForm card={editing === 'new' ? null : editing} onDone={async () => { setEditing(null); await reloadAll(); }} /> : null}
      </Dialog>
      {confirmEl}
    </>
  );
}

function RecordForm({ item, today, onDone }: { item: Item; today: string; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const [key] = useState(newKey());
  const [amount, setAmount] = useState(item.card.amountMode === 'FIXED' && item.expected.value ? item.expected.value.replace('.', ',') : '');
  const [d, setDate] = useState(today && today < item.dueDate ? today : item.dueDate);
  const [mode, setMode] = useState<'PAID' | 'ACCRUED'>('PAID');
  const [accountId, setAccount] = useState(item.card.defaultAccountId ?? '');
  const [dueDate, setDueDate] = useState('');
  const [memo, setMemo] = useState('');
  const [documentNo, setDocumentNo] = useState('');
  const accounts = meta.accounts.filter((a) => a.businessId === item.card.businessId && (a.kind === 'BANK' || a.kind === 'CASH'));
  const save = useSubmit(async () => {
    await api(`/masraf-kartlari/${item.card.id}/kaydet`, { method: 'POST', json: { period: item.period, date: d, amount: normalizeAmount(amount), mode, accountId: mode === 'PAID' ? accountId : undefined, dueDate: mode === 'ACCRUED' && dueDate ? dueDate : undefined, idempotencyKey: key, memo: memo || undefined, documentNo: documentNo.trim() || undefined } });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>{item.card.category} · vade {date(item.dueDate)}{item.expected.value ? ` · beklenen ${tl(item.expected.value)} (${BASIS[item.expected.basis]})` : ''}</p>
      <Field label="Faturadaki tutar (KDV hariç)" hint="Gerçek tutarı girin; tahmin otomatik yazılmaz">{(id) => <MoneyInput id={id} value={amount} onChange={setAmount} required />}</Field>
      <Field label="Fatura / ödeme tarihi" hint="Gider bu tarihin dönemine yazılır">{(id) => <input id={id} type="date" value={d} onChange={(e) => setDate(e.target.value)} required />}</Field>
      <Field label="Durum">{(id) => (
        <select id={id} value={mode} onChange={(e) => setMode(e.target.value as 'PAID' | 'ACCRUED')}>
          <option value="PAID">Ödendi (peşin)</option>
          <option value="ACCRUED">Fatura geldi, sonra ödenecek</option>
        </select>
      )}</Field>
      {mode === 'PAID' ? (
        <Field label="Ödenen hesap">{(id) => <SearchSelect id={id} label="Hesap" value={accountId} onChange={setAccount} placeholder="Kasa / banka seçin" options={accounts.map((a) => ({ id: a.id, name: a.name }))} />}</Field>
      ) : (
        <Field label="Son ödeme tarihi" optional hint={`Boşsa kart vadesi (${date(item.dueDate)})`}>{(id) => <input id={id} type="date" min={d} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}</Field>
      )}
      {mode === 'ACCRUED' && !item.card.counterparty ? <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>Kartta tedarikçi seçili değil; borç “cari atanmamış” görünür. Kartı düzenleyip tedarikçi ekleyebilirsiniz.</p> : null}
      <Field label="Fatura no" optional hint="Cari ekstresinde görünür">{(id) => <input id={id} value={documentNo} onChange={(e) => setDocumentNo(e.target.value)} maxLength={40} autoComplete="off" />}</Field>
      <Field label="Açıklama" optional>{(id) => <input id={id} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!amount || (mode === 'PAID' && !accountId)}>Faturayı kaydet</Button></div>
    </form>
  );
}

function CardForm({ card, onDone }: { card: CardView | null; onDone: () => Promise<void> }) {
  const meta = useMeta();
  const cats = useApi<{ items: { id: string; name: string; kind: string; cashGroup?: string; active: boolean }[] }>('/gider-kalemleri');
  const cps = useApi<{ items: { id: string; name: string; kind: string }[] }>('/cariler');
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [f, setF] = useState({
    name: card?.name ?? '', businessId: card?.businessId ?? meta.businesses[0]?.id ?? '', branchId: card?.branchId ?? '', allocation: card?.allocation ?? 'CENTER',
    categoryId: card?.categoryId ?? '', counterpartyId: card?.counterpartyId ?? '', intervalMonths: card?.intervalMonths ?? 1, dueDay: String(card?.dueDay ?? ''),
    amountMode: card?.amountMode ?? 'ESTIMATED', amount: card?.amount ? card.amount.replace('.', ',') : '', startMonth: card?.startMonth ?? thisMonth, endMonth: card?.endMonth ?? '', note: card?.note ?? '',
    cardKind: card?.cardKind ?? 'GENERAL', contractNo: card?.contractNo ?? '', contractEnd: card?.contractEnd ?? '', responsible: card?.responsible ?? '', invoiceDay: card?.invoiceDay ? String(card.invoiceDay) : '', defaultAccountId: card?.defaultAccountId ?? '',
  });
  const [more, setMore] = useState(!!(card && (card.cardKind !== 'GENERAL' || card.defaultAccountId || card.responsible || card.invoiceDay)));
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const catOptions = useMemo(() => (cats.data?.items ?? []).filter((c) => (c.active || c.id === f.categoryId) && c.name !== 'Personel maaşı').map((c) => ({ id: c.id, name: `${c.name} · ${HEADING_SHORT[headingOf(c.cashGroup)]}${c.kind === 'COGS' ? ' (maliyet)' : ''}` })), [cats.data, f.categoryId]);
  const save = useSubmit(async () => {
    const json = {
      name: f.name, businessId: f.businessId, branchId: f.branchId || null, allocation: f.branchId ? undefined : f.allocation, categoryId: f.categoryId, counterpartyId: f.counterpartyId || null,
      intervalMonths: Number(f.intervalMonths), dueDay: Number(f.dueDay), amountMode: f.amountMode, amount: f.amount ? normalizeAmount(f.amount) : null, startMonth: f.startMonth, endMonth: f.endMonth || null, note: f.note || null,
      cardKind: f.cardKind, contractNo: f.contractNo.trim() || null, contractEnd: f.contractEnd || null, responsible: f.responsible.trim() || null, invoiceDay: f.invoiceDay ? Number(f.invoiceDay) : null, defaultAccountId: f.defaultAccountId || null,
    };
    if (card) await api(`/masraf-kartlari/${card.id}`, { method: 'PUT', json });
    else await api('/masraf-kartlari', { method: 'POST', json });
    await onDone();
  });
  return (
    <form className="dj-form" onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
      <Field label="Kart adı" hint="ör. Kafe Çarşı elektrik">{(id) => <input id={id} value={f.name} onChange={(e) => set('name', e.target.value)} required minLength={2} maxLength={120} />}</Field>
      <Field label="Gider kalemi">{(id) => <SearchSelect id={id} label="Kalem" value={f.categoryId} onChange={(v) => set('categoryId', v)} placeholder="Kalem seçin" options={catOptions} />}</Field>
      <Field label="İşletme">{(id) => <select id={id} value={f.businessId} onChange={(e) => setF((x) => ({ ...x, businessId: e.target.value, branchId: '' }))}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.name }))} /></select>}</Field>
      <Field label="Şube" optional hint="Boşsa şubesiz (merkez) gider">{(id) => <SearchSelect id={id} label="Şube" value={f.branchId} onChange={(v) => set('branchId', v)} placeholder="Şubesiz" options={meta.branches.filter((b) => b.businessId === f.businessId).map((b) => ({ id: b.id, name: b.name }))} />}</Field>
      {!f.branchId ? <Field label="Şubesiz giderin niteliği">{(id) => <select id={id} value={f.allocation} onChange={(e) => set('allocation', e.target.value)}><option value="CENTER">Gerçekten merkeze ait</option><option value="UNALLOCATED">Henüz dağıtılmadı</option></select>}</Field> : null}
      <Field label="Tedarikçi (cari)" optional hint="Vadeli girilen faturada borç bu cariye yazılır">{(id) => <SearchSelect id={id} label="Cari" value={f.counterpartyId} onChange={(v) => set('counterpartyId', v)} placeholder="Seçilmedi" options={(cps.data?.items ?? []).filter((c) => c.kind !== 'CUSTOMER').map((c) => ({ id: c.id, name: c.name }))} />}</Field>
      <Field label="Sıklık">{(id) => <select id={id} value={f.intervalMonths} onChange={(e) => set('intervalMonths', Number(e.target.value))}>{Object.entries(INTERVAL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}</Field>
      <Field label="Ödeme (vade) günü" hint="1–28 (her ayda bulunan gün)">{(id) => <input id={id} inputMode="numeric" value={f.dueDay} onChange={(e) => set('dueDay', e.target.value.replace(/\D/g, '').slice(0, 2))} required />}</Field>
      <Field label="Tutar türü">{(id) => <select id={id} value={f.amountMode} onChange={(e) => set('amountMode', e.target.value as 'FIXED' | 'ESTIMATED')}><option value="ESTIMATED">Değişken (fatura her ay farklı)</option><option value="FIXED">Sabit (ör. sözleşmeli kira)</option></select>}</Field>
      <Field label={f.amountMode === 'FIXED' ? 'Tutar (KDV hariç)' : 'Tahmini tutar'} optional={f.amountMode === 'ESTIMATED'} hint={f.amountMode === 'ESTIMATED' ? 'Boşsa son kayıtların ortalaması gösterilir' : undefined}>{(id) => <MoneyInput id={id} value={f.amount} onChange={(v) => set('amount', v)} required={f.amountMode === 'FIXED'} />}</Field>
      <Field label="Başlangıç ayı">{(id) => <input id={id} type="month" value={f.startMonth} onChange={(e) => set('startMonth', e.target.value)} required />}</Field>
      <Field label="Bitiş ayı" optional hint="Sözleşme bitişi; boşsa süresiz">{(id) => <input id={id} type="month" min={f.startMonth} value={f.endMonth} onChange={(e) => set('endMonth', e.target.value)} />}</Field>
      <div style={{ gridColumn: '1 / -1' }}><Button type="button" size="sm" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Ek bilgileri gizle' : 'Ödeme hesabı, sözleşme ve sorumlu ekle'}</Button></div>
      {more ? (
        <>
          <Field label="Varsayılan ödeme hesabı" optional hint="Faturayı kaydederken hazır seçili gelir">{(id) => <SearchSelect id={id} label="Hesap" value={f.defaultAccountId} onChange={(v) => set('defaultAccountId', v)} placeholder="Seçilmedi" options={meta.accounts.filter((a) => a.businessId === f.businessId && (a.kind === 'BANK' || a.kind === 'CASH')).map((a) => ({ id: a.id, name: a.name }))} />}</Field>
          <Field label="Kart türü">{(id) => <select id={id} value={f.cardKind} onChange={(e) => set('cardKind', e.target.value as typeof f.cardKind)}><option value="GENERAL">Düzenli gider</option><option value="SUBSCRIPTION">Abonelik (elektrik, internet…)</option><option value="CONTRACT">Sözleşme (kira, hizmet…)</option></select>}</Field>
          {f.cardKind !== 'GENERAL' ? <Field label={f.cardKind === 'SUBSCRIPTION' ? 'Abone no' : 'Sözleşme no'} optional>{(id) => <input id={id} value={f.contractNo} onChange={(e) => set('contractNo', e.target.value)} maxLength={60} />}</Field> : null}
          {f.cardKind === 'CONTRACT' ? <Field label="Sözleşme bitiş tarihi" optional>{(id) => <input id={id} type="date" value={f.contractEnd} onChange={(e) => set('contractEnd', e.target.value)} />}</Field> : null}
          <Field label="Beklenen fatura günü" optional hint="Faturanın genelde geldiği gün (1–28)">{(id) => <input id={id} inputMode="numeric" value={f.invoiceDay} onChange={(e) => set('invoiceDay', e.target.value.replace(/\D/g, '').slice(0, 2))} />}</Field>
          <Field label="Sorumlu kişi" optional hint="Faturayı takip eden kişi">{(id) => <input id={id} value={f.responsible} onChange={(e) => set('responsible', e.target.value)} maxLength={80} />}</Field>
        </>
      ) : null}
      <Field label="Not" optional hint="ör. abone no son 4 hane, sözleşme notu">{(id) => <input id={id} value={f.note} onChange={(e) => set('note', e.target.value)} maxLength={300} />}</Field>
      {save.error ? <div style={{ gridColumn: '1 / -1' }}><Alert tone="critical" title="Kart kaydedilemedi">{save.error.message}</Alert></div> : null}
      <div className="dj-form-actions"><Button variant="primary" type="submit" busy={save.busy} disabled={!f.name.trim() || !f.categoryId || !f.dueDay}>{card ? 'Değişiklikleri kaydet' : 'Kartı kaydet'}</Button></div>
    </form>
  );
}
