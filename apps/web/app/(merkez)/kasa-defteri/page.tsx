'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, monthName, pct, TYPE_LABEL } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

type Dir = 'IN' | 'OUT';
interface Group { key: string; dir: Dir; label: string; total: string; count: number; items: { label: string; total: string; count: number }[] }
interface Summary { opening: string; inflow: string; outflow: string; net: string; closing: string; expense: string; groups: Group[] }
interface Line { journalId: string; accountId: string; account: string; date: string; type: string; group: string; dir: Dir; label: string; memo: string | null; amount: string; invoiceless: boolean; fromCard: boolean; isReversal: boolean; reversed: boolean; balance: string; cashCountId?: string | null }
interface CountRow { id?: string; accountId: string; account: string; date: string; expected: string; counted: string; difference: string; journalId?: string | null }
interface Book {
  month: string; today: string; isCurrentMonth: boolean;
  periods: { current: { from: string; to: string }; previous: { from: string; to: string }; previousFull: { from: string; to: string }; label: string; kind?: 'mtd' | 'full_month' | 'custom' | 'last_year'; custom?: boolean };
  accounts: { id: string; name: string; businessId: string; branchId: string | null; informal: boolean; balance: string }[];
  current: Summary; previous: Summary; previousFull: Summary; todaySummary: Summary | null;
  comparison: { key: string; dir: Dir; label: string; current: string; previous: string; previousFull: string; difference: string; percent: string | null }[];
  lines: Line[];
  listOpening?: string;
  counts: CountRow[];
  countsInPeriod?: CountRow[];
  countDifferenceTotal?: string;
  expenseByCategory?: { group: string; label: string; total: string; count: number; share: string | null; previous: string; difference: string }[];
  filter?: { group: string; label: string; item: string | null } | null;
  pending: null | { items: { id: string; name: string; dueDate: string; expected: string | null; status: string }[]; total: string; unknown: number; projectedClosing: string };
}

const ALL = '';
const EXPENSE_KEYS = ['BILL', 'RENT', 'PAYROLL', 'SGK', 'TAX', 'MAINT', 'FEES', 'SUPPLY', 'EXPENSE', 'PAYABLE'];

/** Üst bilgi şeridi: bugün ve bu ay ne geldi, ne çıktı, bunun ne kadarı masraf; şu an kasada ne var */
function InfoStrip({ data, onShowToday, onDrill }: { data: Book; onShowToday: () => void; onDrill: (group: string | null) => void }) {
  const t = data.todaySummary;
  const todayExpenses = (t?.groups ?? []).filter((g) => EXPENSE_KEYS.includes(g.key)).flatMap((g) => g.items).sort((a, b) => Number(b.total) - Number(a.total));
  const fig = (label: string, value: string, meta?: string) => (
    <div className="dj-info-fig">
      <span className="dj-info-label">{label}</span>
      <span className="dj-info-value"><Money value={value} /></span>
      {meta ? <span className="dj-info-meta">{meta}</span> : null}
    </div>
  );
  /** Dönem rakamı: tıklanınca hareket listesi o yöne göre daralır */
  const drill = (label: string, value: string, group: string, meta?: string) => (
    <button type="button" className="dj-info-fig dj-info-drill" onClick={() => onDrill(group)} aria-label={`${label}: hareketleri göster`}>
      <span className="dj-info-label">{label} ›</span>
      <span className="dj-info-value"><Money value={value} /></span>
      {meta ? <span className="dj-info-meta">{meta}</span> : null}
    </button>
  );
  return (
    <section className="dj-info" data-blocks={t ? 3 : 2} aria-label={t ? 'Kasa bilgisi: bugün ve bu ay' : 'Kasa bilgisi: seçilen dönem'}>
      {t ? (
        <div className="dj-info-block">
          <h2 className="dj-info-title">Bugün · {date(data.today)}</h2>
          <div className="dj-info-figs">
            {fig('Gelen', t.inflow)}
            {fig('Çıkan', t.outflow)}
            {fig('Masraf', t.expense, 'çıkanın masraf kısmı')}
          </div>
          <p className="dj-info-note">
            {todayExpenses.length ? (
              <>Bugünkü masraflar: {todayExpenses.slice(0, 4).map((i, n) => <span key={i.label}>{n ? ', ' : ''}{i.label} <Money value={i.total} /></span>)}{todayExpenses.length > 4 ? ` ve ${todayExpenses.length - 4} kalem daha` : ''}. </>
            ) : <>Bugün masraf girilmedi. </>}
            <button type="button" className="dj-linklike" onClick={onShowToday}>Bugünün hareketlerini göster</button>
          </p>
        </div>
      ) : null}
      <div className="dj-info-block">
        <h2 className="dj-info-title">{periodTitle(data)}</h2>
        <div className="dj-info-figs">
          {drill('Gelen', data.current.inflow, 'IN')}
          {drill('Çıkan', data.current.outflow, 'OUT')}
          {drill('Masraf', data.current.expense, 'EXPENSE_ALL', `${compareName(data)} ${Number(data.previous.expense).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`)}
        </div>
      </div>
      <div className="dj-info-block dj-info-now">
        <h2 className="dj-info-title">{data.isCurrentMonth ? 'Şu an kasada' : data.periods.custom ? 'Dönem sonu kalan' : 'Ay sonu kalan'}</h2>
        <span className="dj-info-big"><Money value={data.current.closing} /></span>
        <span className="dj-info-meta">Anlık bakiye · {data.periods.custom ? 'dönem başı' : 'ay başı'} <Money value={data.current.opening} />{data.periods.kind === 'mtd' || data.periods.kind === 'full_month' ? <> · geçen ay sonu <Money value={data.previousFull.closing} /></> : null}</span>
      </div>
    </section>
  );
}
const INFORMAL = 'informal';
const dayRange = (r: { from: string; to: string }) =>
  r.from.slice(0, 7) === r.to.slice(0, 7) ? `${Number(r.from.slice(8))}–${Number(r.to.slice(8))} ${monthName(r.from.slice(0, 7))}` : `${date(r.from)} – ${date(r.to)}`;
const periodTitle = (d: Book) => (d.periods.custom ? `Seçilen dönem · ${dayRange(d.periods.current)}` : d.isCurrentMonth ? `Bu ay · ${dayRange(d.periods.current)}` : `${monthName(d.month)} · tam ay`);
const compareName = (d: Book) => (d.periods.kind === 'last_year' ? 'geçen yıl aynı dönem' : d.periods.kind === 'custom' ? 'önceki dönem' : d.isCurrentMonth ? 'geçen ay aynı dönem' : 'önceki ay');
/** Sentetik grup anahtarları: yön veya tüm masraf grupları. API'ye gerçek grup gönderilir, bunlar istemcide süzülür. */
const DRILL_LABEL: Record<string, string> = { IN: 'Gelen para', OUT: 'Çıkan para', EXPENSE_ALL: 'Masraflar' };

function BookPage() {
  const meta = useMeta();
  const params = useSearchParams();
  const canInformal = meta.permissions.includes('informal_cash');
  const cashAccounts = meta.accounts.filter((a) => a.kind === 'CASH');
  const [sel, setSel] = useState(params.get('accountId') ?? (params.get('informal') === '1' ? INFORMAL : ALL));
  const [biz, setBiz] = useState(params.get('businessId') ?? '');
  const [month, setMonth] = useState(params.get('month') ?? '');
  const [day, setDay] = useState('');
  const [mode, setMode] = useState<'month' | 'range'>(params.get('from') ? 'range' : 'month');
  const [from, setFrom] = useState(params.get('from') ?? '');
  const [to, setTo] = useState(params.get('to') ?? '');
  const [compare, setCompare] = useState<'onceki' | 'gecen-yil'>(params.get('compare') === 'gecen-yil' ? 'gecen-yil' : 'onceki');
  // Rakamdan detaya geçiş: gerçek kasa grubu (ve alt kalem) API'de, yön/masraf toplamı istemcide süzülür
  const [drill, setDrill] = useState<{ group: string; item?: string } | null>(params.get('group') ? { group: params.get('group')!, item: params.get('item') ?? undefined } : null);
  const rangeReady = mode === 'range' && from && to && from <= to;
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (sel === INFORMAL) p.set('informal', '1');
    else if (sel) p.set('accountId', sel);
    if (!sel && biz) p.set('businessId', biz);
    if (sel === INFORMAL && biz) p.set('businessId', biz);
    if (rangeReady) {
      p.set('from', from);
      p.set('to', to);
    } else {
      if (month) p.set('month', month);
      if (day) p.set('day', day);
    }
    if (compare === 'gecen-yil') p.set('compare', compare);
    if (drill && !DRILL_LABEL[drill.group]) {
      p.set('group', drill.group);
      if (drill.item) p.set('item', drill.item);
    }
    return p.toString();
  }, [sel, biz, month, day, rangeReady, from, to, compare, drill]);
  const showLines = (g: { group: string; item?: string } | null) => {
    setDrill(g);
    setTimeout(() => document.getElementById('kasa-hareketler')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };
  const { data, error, loading, reload } = useApi<Book>(`/kasa-defteri${qs ? `?${qs}` : ''}`);
  const m = data?.month ?? month;
  const single = data?.accounts.length === 1 ? data.accounts[0] : null;
  const prevLabel = data ? (data.periods.kind === 'mtd' ? `Geçen ay (${dayRange(data.periods.previous)})` : data.periods.kind === 'full_month' ? `${monthName(data.periods.previous.from.slice(0, 7))}` : `${data.periods.kind === 'last_year' ? 'Geçen yıl' : 'Önceki dönem'} (${dayRange(data.periods.previous)})`) : '';
  const fullCol = data?.periods.kind === 'mtd';
  const expenseKeys = new Set(EXPENSE_KEYS);
  const lines = data
    ? data.lines.filter((l) => !drill || !DRILL_LABEL[drill.group] || (drill.group === 'EXPENSE_ALL' ? expenseKeys.has(l.group) : l.dir === drill.group))
    : [];
  const drillLabel = drill ? (DRILL_LABEL[drill.group] ?? data?.filter?.label ?? drill.group) + (drill.item ? ` › ${drill.item}` : '') : '';
  const entryHref = `/kasa-defteri/gunluk${single ? `?accountId=${single.id}` : ''}`;

  return (
    <>
      <PageHeader
        title="Kasa defteri"
        description="Kasaya giren para (nereden geldiği), çıkan para (fatura, kira, maaş, masraf, elden nakit çıkışı), anlık kalan ve geçen ayla karşılaştırma."
        actions={<Link className="dj-btn" data-variant="primary" href={entryHref}>Günlük kasa girişi yap</Link>}
      />
      <ProcedureNote>
        <ul>
          <li>Gelen para gelir kaynağına, giden para gider kaleminin kasa grubuna göre toplanır (grupları Gider kalemleri sayfasından değiştirebilirsiniz).</li>
          <li>Elden nakit çıkışı ve elden nakit girişi gelir veya gider sayılmaz; kasadan çıkan/giren para olarak ayrı satırda görünür. Satış hasılatı ise nakit gelir olarak gelir kaynağıyla girilir.</li>
          <li>Kalan = ay başı kasa + gelen − çıkan. Ters kayıt, düzelttiği kaydın satırında eksi tutar olarak görünür.</li>
          <li><strong>Kasa defteri ile Gelir ve gider farkı:</strong> Kasa defteri yalnız kasadaki nakdin girişini ve çıkışını gösterir (ne zaman ödendiyse o gün). Gelir ve gider ise işin kendisini gösterir: vadeli satış, sonradan ödenecek fatura, bankadan ödenen gider de oradadır. Kasada ne kaldığını burada, işletmenin kâr ettiğini veya zarar ettiğini Gelir ve gider ile raporlarda izleyin.</li>
          <li>Belgesiz kasa, faturasız nakit akışı olan yerlerin kasasıdır (ör. otopark). Görmek ve kayıt girmek ayrı izin ister; grup toplamları herkes için aynıdır.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Kasa">
          {(id) => (
            <select id={id} value={sel} onChange={(e) => { setSel(e.target.value); setDay(''); }}>
              <option value={ALL}>Tüm kasalar</option>
              {canInformal ? <option value={INFORMAL}>Yalnız belgesiz kasalar</option> : null}
              {meta.businesses.map((b) => {
                const list = cashAccounts.filter((a) => a.businessId === b.id);
                return list.length ? (
                  <optgroup key={b.id} label={b.shortName}>
                    {list.map((a) => <option key={a.id} value={a.id}>{a.name}{a.informal ? ' (belgesiz)' : ''}</option>)}
                  </optgroup>
                ) : null;
              })}
            </select>
          )}
        </Field>
        {sel === ALL || sel === INFORMAL ? (
          <Field label="İşletme">{(id) => <select id={id} value={biz} onChange={(e) => setBiz(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
        ) : null}
        <Field label="Dönem">
          {(id) => (
            <select id={id} value={mode} onChange={(e) => { const v = e.target.value as 'month' | 'range'; setMode(v); setDay(''); if (v === 'range' && !from && data) { setFrom(data.periods.current.from); setTo(data.periods.current.to); } }}>
              <option value="month">Ay</option>
              <option value="range">Tarih aralığı</option>
            </select>
          )}
        </Field>
        {mode === 'month' ? (
          <>
            <Field label="Ay">{(id) => <input id={id} type="month" value={m} max={data?.today.slice(0, 7)} onChange={(e) => { setMonth(e.target.value); setDay(''); }} />}</Field>
            <Field label="Hareket listesi günü" optional hint="Boşsa ayın tüm hareketleri">{(id) => <input id={id} type="date" value={day} min={data?.periods.current.from} max={data?.periods.current.to} onChange={(e) => setDay(e.target.value)} />}</Field>
          </>
        ) : (
          <>
            <Field label="Başlangıç">{(id) => <input id={id} type="date" value={from} max={to || data?.today} onChange={(e) => setFrom(e.target.value)} />}</Field>
            <Field label="Bitiş" error={from && to && from > to ? 'Bitiş başlangıçtan önce olamaz' : undefined}>{(id) => <input id={id} type="date" value={to} min={from} max={data?.today} onChange={(e) => setTo(e.target.value)} />}</Field>
          </>
        )}
        <Field label="Karşılaştır">
          {(id) => (
            <select id={id} value={compare} onChange={(e) => setCompare(e.target.value as 'onceki' | 'gecen-yil')}>
              <option value="onceki">{mode === 'range' ? 'Önceki eşit dönem' : 'Geçen ay'}</option>
              <option value="gecen-yil">Geçen yıl aynı dönem</option>
            </select>
          )}
        </Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        !data.accounts.length ? (
          <EmptyState title="Kasa yok" reason={sel === INFORMAL ? 'Kapsamınızda belgesiz olarak işaretlenmiş kasa yok. Banka ve kasa ekranından bir kasayı belgesiz olarak işaretleyebilirsiniz.' : biz ? 'Seçilen işletmede kasa yok. Banka ve kasa ekranından kasa ekleyin.' : 'Henüz kasa açılmadı. Banka ve kasa ekranından bir kasa ekleyin; firmaya bağlı olmayan nakit akışı için İşletme ve şubeler ekranından firmasız nakit birimi açın (kasası birlikte açılır).'} action={<div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}><Link className="dj-btn" data-variant="primary" href="/hesaplar">Kasa ekle</Link><Link className="dj-btn" href="/isletmeler">Firmasız nakit birimi aç</Link></div>} />
        ) : (
          <div className="stack">
            <p className="muted" style={{ margin: 0 }}>
              {single ? <><strong>{single.name}</strong> · {bizName(meta, single.businessId)} {single.informal ? <StatusBadge tone="info">Belgesiz kasa</StatusBadge> : null}</> : <>{data.accounts.length} kasa birlikte · {data.accounts.filter((a) => a.informal).length} belgesiz</>}
              {' · '}{data.periods.custom ? `${dayRange(data.periods.current)}` : data.isCurrentMonth ? `${dayRange(data.periods.current)} (bugüne kadar)` : `${monthName(data.month)} tam ay`}
              {' · karşılaştırma: '}{compareName(data)} ({dayRange(data.periods.previous)})
            </p>
            <InfoStrip data={data} onShowToday={() => { setMode('month'); setDay(data.today); showLines(null); }} onDrill={(g) => showLines(g ? { group: g } : null)} />
            {data.pending ? (
              <Card title="Ay sonu tahmini" subtitle="Tahmindir: bu ay ödenmesi beklenen ama henüz girilmemiş masraf kartları. Kartta ödeme hesabı olmadığından bu kasadan ödeneceği varsayılır." actions={<StatusBadge tone="warning">Tahmini</StatusBadge>}>
                {data.pending.items.length ? (
                  <>
                    <p style={{ marginTop: 0 }}>
                      Beklenen ödemeler <strong><Money value={data.pending.total} /></strong>
                      {data.pending.unknown ? <span className="muted"> ({data.pending.unknown} kartın tutarı bilinmiyor, toplama girmedi)</span> : null}.
                      {' '}Bunlar ödenince tahmini ay sonu kalan <strong><Money value={data.pending.projectedClosing} /></strong>.
                    </p>
                    <div className="dj-table-wrap">
                      <table className="dj-table">
                        <thead><tr><th>Masraf kartı</th><th>Son gün</th><th>Durum</th><th className="num">Beklenen tutar</th></tr></thead>
                        <tbody>
                          {data.pending.items.map((i) => (
                            <tr key={i.id}>
                              <td>{i.name}</td>
                              <td>{date(i.dueDate)}</td>
                              <td>{i.status === 'OVERDUE' ? <StatusBadge tone="critical">Gecikti</StatusBadge> : i.status === 'DUE_SOON' ? <StatusBadge tone="warning">Yaklaşıyor</StatusBadge> : <StatusBadge tone="neutral">Bekliyor</StatusBadge>}</td>
                              <td className="num">{i.expected ? <Money value={i.expected} /> : <span className="muted">Bilinmiyor</span>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : <p className="muted" style={{ margin: 0 }}>Bu ay için girilmemiş masraf kartı yok. Tahmini ay sonu kalan, şu anki kasa ile aynı.</p>}
              </Card>
            ) : null}

            <Card title={data.periods.kind === 'mtd' || data.periods.kind === 'full_month' ? 'Bu ay ve geçen ay' : 'Dönem karşılaştırması'} subtitle={`${data.periods.kind === 'mtd' ? `Aynı gün aralığı (${data.periods.label.toLowerCase()}) ve geçen ayın tamamı.` : `${data.periods.label}.`} Tüm tutarlar dönem toplamıdır. Kaleme tıklayınca hareketleri açılır.`}>
              {data.comparison.length ? (
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead>
                      <tr>
                        <th>Kalem</th>
                        <th className="num">{data.periods.custom || data.periods.kind === 'last_year' ? `Seçilen (${dayRange(data.periods.current)})` : data.isCurrentMonth ? `Bu ay (${dayRange(data.periods.current)})` : monthName(data.month)}</th>
                        <th className="num">{prevLabel}</th>
                        <th className="num">Fark</th>
                        {fullCol ? <th className="num">Geçen ayın tamamı</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {(['IN', 'OUT'] as const).map((dir) => (
                        <FragmentRows key={dir} dir={dir} data={data} onDrill={(g) => showLines({ group: g })} />
                      ))}
                      <tr>
                        <th scope="row">Net (gelen − çıkan)</th>
                        <td className="num"><strong><Money value={data.current.net} sign /></strong></td>
                        <td className="num"><Money value={data.previous.net} sign /></td>
                        <td className="num"><Money value={(Number(data.current.net) - Number(data.previous.net)).toFixed(2)} sign /></td>
                        {fullCol ? <td className="num"><Money value={data.previousFull.net} sign /></td> : null}
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState title="Bu dönemde hareket yok" reason="Seçilen kasalarda bu ay ve geçen ay kayıt bulunmuyor." action={<Link className="dj-btn" href={entryHref}>Günlük kasa girişi yap</Link>} />}
            </Card>

            <div className="dj-closing-grid">
              {(['IN', 'OUT'] as const).map((dir) => {
                const groups = data.current.groups.filter((x) => x.dir === dir);
                return (
                  <Card key={dir} title={dir === 'IN' ? 'Gelen para: nereden geldi' : 'Çıkan para: nereye gitti'} subtitle={`${data.isCurrentMonth || data.periods.custom ? dayRange(data.periods.current) : monthName(data.month)}, dönem toplamı. Kaleme tıklayınca hareketleri açılır.`}>
                    {groups.length ? (
                      <ul className="dj-dayend-list">
                        {groups.map((gr) => (
                          <li key={gr.key}>
                            <div className="dj-dayend-head"><button type="button" className="dj-linklike dj-dayend-name" onClick={() => showLines({ group: gr.key })}>{gr.label}</button><strong className="num"><Money value={gr.total} /></strong></div>
                            <dl className="dj-dayend-figs">
                              {gr.items.map((i) => (
                                <div key={i.label}><dt><button type="button" className="dj-linklike" onClick={() => showLines({ group: gr.key, item: i.label })}>{i.label}</button> <span className="muted">({i.count} kayıt)</span></dt><dd className="num"><Money value={i.total} /></dd></div>
                              ))}
                            </dl>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="muted" style={{ margin: 0 }}>{dir === 'IN' ? 'Bu dönemde kasaya para girmedi.' : 'Bu dönemde kasadan para çıkmadı.'}</p>}
                  </Card>
                );
              })}
            </div>

            <ExpenseDistribution data={data} onDrill={(g, item) => showLines({ group: g, item })} />

            <CountsCard data={data} onDrill={() => showLines({ group: 'COUNT_OUT' })} />

            <Card id="kasa-hareketler" title={day ? `${date(day)} hareketleri ve kalan` : 'Hareketler ve kalan (cari)'} subtitle="Ne geldi, ne çıktı, her hareketten sonra kasada ne kaldı. Satıra tıklayınca kaynak kayıt açılır. En yeni üstte." actions={drill ? <span className="dj-filter-chip">Yalnız: {drillLabel} <button type="button" className="dj-linklike" onClick={() => setDrill(null)} aria-label="Filtreyi kaldır, tüm hareketleri göster">Tümünü göster</button></span> : null}>
              {drill ? <p className="muted" style={{ marginTop: 0 }}>Kalan sütunu kasanın tüm hareketleriyle hesaplanır; filtre yalnız listeyi daraltır.</p> : null}
              {lines.length ? (
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead>
                      <tr><th>Tarih</th>{single ? null : <th>Kasa</th>}<th>Kalem / kaynak</th><th>Açıklama</th><th className="num">Gelen</th><th className="num">Çıkan</th><th className="num">Kalan</th><th>Durum</th></tr>
                    </thead>
                    <tbody>
                      {lines.map((l) => {
                        const v = Number(l.amount);
                        return (
                          <tr key={`${l.journalId}:${l.accountId}`}>
                            <td><Link href={`/hareketler/${l.journalId}`}>{date(l.date)}</Link></td>
                            {single ? null : <td>{l.account}</td>}
                            <td>{l.label}<div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>{TYPE_LABEL[l.type] ?? l.type}{l.fromCard ? ' · masraf kartı' : ''}</div></td>
                            <td>{l.memo ?? <span className="muted">—</span>}</td>
                            <td className="num">{v > 0 ? <Money value={l.amount} /> : null}</td>
                            <td className="num">{v < 0 ? <Money value={(-v).toFixed(2)} /> : null}</td>
                            <td className="num"><strong><Money value={l.balance} /></strong></td>
                            <td>
                              {l.invoiceless ? <StatusBadge tone="neutral">Faturasız</StatusBadge> : null}{' '}
                              {l.isReversal ? <StatusBadge tone="info">Ters kayıt</StatusBadge> : l.reversed ? <StatusBadge tone="warning">Ters çevrildi</StatusBadge> : null}
                              {l.cashCountId ? <StatusBadge tone="warning">Sayım farkı</StatusBadge> : null}
                            </td>
                          </tr>
                        );
                      })}
                      {data.listOpening !== undefined && !drill && data.lines.length < 1000 ? (
                        <tr className="dj-row-opening">
                          <td colSpan={single ? 5 : 6}>Devreden ({date(day || data.periods.current.from)} öncesi kalan)</td>
                          <td className="num"><strong><Money value={data.listOpening} /></strong></td>
                          <td />
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              ) : drill ? <EmptyState title="Bu filtrede hareket yok" reason={`${drillLabel} için seçilen dönemde kayıt bulunmuyor.`} action={<button type="button" className="dj-btn" onClick={() => setDrill(null)}>Tüm hareketleri göster</button>} />
              : <EmptyState title="Hareket yok" reason={day ? 'Seçilen günde bu kasalarda kayıt yok.' : 'Bu dönemde bu kasalarda kayıt yok.'} action={<Link className="dj-btn" href={entryHref}>Günlük kasa girişi yap</Link>} />}
            </Card>
          </div>
        )
      ) : null}
    </>
  );
}

function FragmentRows({ dir, data, onDrill }: { dir: Dir; data: Book; onDrill: (group: string) => void }) {
  const fullCol = data.periods.kind === 'mtd';
  const rows = data.comparison.filter((c) => c.dir === dir);
  const s = (x: Summary) => (dir === 'IN' ? x.inflow : x.outflow);
  return (
    <>
      <tr className="dj-row-section"><th colSpan={fullCol ? 5 : 4} scope="colgroup">{dir === 'IN' ? 'Gelen para' : 'Çıkan para'}</th></tr>
      {rows.map((r) => (
        <tr key={r.key}>
          <td><button type="button" className="dj-linklike" onClick={() => onDrill(r.key)}>{r.label}</button></td>
          <td className="num"><Money value={r.current} /></td>
          <td className="num"><Money value={r.previous} /></td>
          <td className="num"><Money value={r.difference} sign />{r.percent !== null ? <span className="muted"> ({pct(r.percent)})</span> : null}</td>
          {fullCol ? <td className="num"><Money value={r.previousFull} /></td> : null}
        </tr>
      ))}
      <tr>
        <th scope="row">{dir === 'IN' ? 'Toplam gelen' : 'Toplam çıkan'}</th>
        <td className="num"><strong><Money value={s(data.current)} /></strong></td>
        <td className="num"><Money value={s(data.previous)} /></td>
        <td className="num"><Money value={(Number(s(data.current)) - Number(s(data.previous))).toFixed(2)} sign /></td>
        {fullCol ? <td className="num"><Money value={s(data.previousFull)} /></td> : null}
      </tr>
    </>
  );
}

/** Kategori bazlı masraf dağılımı: kalem, tutar, pay, karşılaştırma dönemi ve fark */
function ExpenseDistribution({ data, onDrill }: { data: Book; onDrill: (group: string, item: string) => void }) {
  const items = data.expenseByCategory ?? [];
  if (!items.length) return null;
  return (
    <Card title="Masrafların kalemlere dağılımı" subtitle={`Kasadan ödenen masraflar, ${compareName(data)} ile. Pay, dönem masraf toplamına göredir. Kaleme tıklayınca hareketleri açılır.`}>
      <div className="dj-table-wrap">
        <table className="dj-table">
          <thead><tr><th>Kalem</th><th className="num">Tutar</th><th>Pay</th><th className="num">{compareName(data).replace(/^./, (c) => c.toLocaleUpperCase('tr-TR'))}</th><th className="num">Fark</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={`${i.group}:${i.label}`}>
                <td><button type="button" className="dj-linklike" onClick={() => onDrill(i.group, i.label)}>{i.label}</button><div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>{i.count} kayıt</div></td>
                <td className="num"><Money value={i.total} /></td>
                <td>{i.share !== null ? <span className="dj-share"><span className="dj-share-bar" aria-hidden><span style={{ width: `${Math.min(100, Number(i.share))}%` }} /></span><span className="num">%{Number(i.share).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}</span></span> : <span className="muted">—</span>}</td>
                <td className="num"><Money value={i.previous} /></td>
                <td className="num"><Money value={i.difference} sign /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** Dönemdeki sayımlar ve farkları; fark kaydı hareket listesindeki satıra bağlıdır */
function CountsCard({ data, onDrill }: { data: Book; onDrill: () => void }) {
  const inPeriod = data.countsInPeriod ?? [];
  const latest = data.counts;
  if (!inPeriod.length && !latest.length) {
    return <Alert tone="warning" title="Bu kasalarda henüz sayım girilmedi">Gün sonunda sayılan tutarı Günlük kasa girişi veya Gün sonu ekranından girin. Fark kayda alınır ve incelemeye düşer.</Alert>;
  }
  const withDiff = inPeriod.filter((c) => c.difference !== '0.00');
  return (
    <Card
      title="Kasa sayımları ve farklar"
      subtitle={inPeriod.length ? `Bu dönemde ${inPeriod.length} sayım, ${withDiff.length} farklı. Fark, sayım günü kasa hareketi olarak kaydedilir.` : 'Bu dönemde sayım yok; son sayım aşağıda.'}
      actions={withDiff.length ? <button type="button" className="dj-btn" data-size="sm" onClick={onDrill}>Sayım eksiklerini göster</button> : null}
    >
      {inPeriod.length ? (
        <>
          <p style={{ marginTop: 0 }}>Dönem sayım farkı toplamı <strong><Money value={data.countDifferenceTotal ?? '0'} sign /></strong></p>
          <div className="dj-table-wrap">
            <table className="dj-table">
              <thead><tr><th>Tarih</th><th>Kasa</th><th className="num">Beklenen</th><th className="num">Sayılan</th><th className="num">Fark</th><th><span className="sr-only">Kayıt</span></th></tr></thead>
              <tbody>
                {inPeriod.map((c) => (
                  <tr key={c.id ?? `${c.accountId}:${c.date}`}>
                    <td>{date(c.date)}</td>
                    <td>{c.account}</td>
                    <td className="num"><Money value={c.expected} /></td>
                    <td className="num"><Money value={c.counted} /></td>
                    <td className="num">{c.difference === '0.00' ? <StatusBadge tone="good">Fark yok</StatusBadge> : <Money value={c.difference} sign />}</td>
                    <td>{c.journalId ? <Link href={`/hareketler/${c.journalId}`}>Fark kaydı</Link> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <ul className="dj-dayend-list">
          {latest.map((c) => (
            <li key={c.accountId}>
              <div className="dj-dayend-head">
                <span className="dj-dayend-name">{c.account} · {date(c.date)}</span>
                {c.difference === '0.00' ? <StatusBadge tone="good">Fark yok</StatusBadge> : <StatusBadge tone="warning">Fark <Money value={c.difference} sign /></StatusBadge>}
              </div>
              <p className="dj-dayend-note">Beklenen <Money value={c.expected} /> · Sayılan <Money value={c.counted} /></p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <BookPage />
    </Suspense>
  );
}
