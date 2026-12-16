'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date, dateTime, REVIEW_LABEL, tl } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, KpiData, KpiTile, Loading, Money, PageHeader, Segmented, StatusBadge } from '@/components/ui';
import { HBarList } from '@/components/ui/charts';
import { ScopeFilters, scopeQuery, ScopeValue } from '@/components/filters/ScopeFilters';
import { actName, branchName, bizName, useMeta } from '@/components/shell/meta';

interface SetupStatus { steps: { key: string; title: string; state: 'done' | 'todo' | 'optional' }[]; completed: number; ready: boolean }

/** Yeni müşteri: gösterge kartları yerine kurulum ilerlemesi ve sıradaki adım (eksik kartlar kalabalığı gösterilmez) */
function SetupStart({ s }: { s: SetupStatus }) {
  const next = s.steps.findIndex((x) => x.state === 'todo');
  const required = s.steps.filter((x) => x.state !== 'optional');
  const doneReq = required.filter((x) => x.state === 'done').length;
  return (
    <section className="dj-card dj-start" aria-labelledby="baslangic-h">
      <div className="dj-start-head">
        <div>
          <h2 id="baslangic-h">Kuruluma başlayın</h2>
          <p className="muted">Panel, işletmeleriniz ve açılış bakiyeleriniz girildikçe gerçek kayıtlardan hesaplanır. Göstergeler kurulumdan sonra burada görünür.</p>
        </div>
        <div className="dj-start-progress">
          <strong>{doneReq} / {required.length}</strong> <span className="muted">zorunlu adım</span>
          <progress value={doneReq} max={required.length} aria-label="Kurulum ilerlemesi" />
        </div>
      </div>
      <ol className="dj-start-steps">
        {s.steps.map((x, i) => (
          <li key={x.key} data-state={x.state} data-next={i === next || undefined}>
            <span className="dj-start-mark" aria-hidden>{x.state === 'done' ? '✓' : i + 1}</span>
            <a href={`/kurulum#adim-${i + 1}`}>{x.title}</a>
            <span className="muted">{x.state === 'done' ? 'Tamam' : x.state === 'optional' ? 'İsteğe bağlı' : i === next ? 'Sıradaki adım' : 'Yapılacak'}</span>
          </li>
        ))}
      </ol>
      <div className="row">
        <Link className="dj-btn" data-variant="primary" href={next >= 0 ? `/kurulum#adim-${next + 1}` : '/kurulum'}>{next >= 0 ? `Sıradaki adım: ${s.steps[next].title}` : 'Kurulum rehberini aç'}</Link>
        <Link className="dj-btn" href="/aktarim">Dosya aktar</Link>
      </div>
    </section>
  );
}

interface Panel {
  period: { kind: string; current: { from: string; to: string }; previous: { from: string; to: string }; label: string };
  kpis: Record<string, KpiData>;
  coverage: { costsComplete: boolean; cashSourcesComplete: boolean; missingSources: string[]; noData?: boolean };
  rows: { businessId: string; branchId: string | null; allocation: string | null; netRevenue: string; cogs: string; opex: string; result: string }[];
  activities: { activityId: string | null; netRevenue: string }[];
  expenseDiffs: { kind: string; category: string; current: string; previous: string; difference: string; percent: string | null }[];
  review: { openCount: number; items: { id: string; kind: string; title: string; amount: string | null; createdAt: string }[] };
  sources: { businessId: string; kind: string; name: string; lastSuccessAt: string | null; coveredThrough: string | null }[];
}

const prevMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export default function PanelPage() {
  const meta = useMeta();
  const [mode, setMode] = useState<'mtd' | 'full_month'>('mtd');
  const [month, setMonth] = useState(prevMonth());
  const [scope, setScope] = useState<ScopeValue>({ businessId: '', branchId: '', activityId: '' });
  const q = useMemo(() => {
    const s = scopeQuery(scope);
    return `/panel?compare=${mode}${mode === 'full_month' ? `&month=${month}` : ''}${s ? `&${s}` : ''}`;
  }, [mode, month, scope]);
  const { data, error, loading, reload } = useApi<Panel>(q);

  const setup = useApi<SetupStatus>('/kurulum/durum');
  const setupPending = !!setup.data && !setup.data.ready;
  // Gerçek kullanıma hazırlık: eksikler yöneticiye gösterilir (kurulum adımları bitmişse)
  const golive = useApi<{ ready: boolean; missing: number; startDate: string | null }>(meta.role === 'CENTER_ADMIN' ? '/kurulum/baslangic' : null);
  const src = (metric: string, extra = '') => (data ? `/kaynak?metric=${metric}&from=${data.period.current.from}&to=${data.period.current.to}${scopeQuery(scope) ? `&${scopeQuery(scope)}` : ''}${extra}` : undefined);
  const prevLabel = data ? `${date(data.period.previous.from)}–${date(data.period.previous.to)}` : '';

  return (
    <>
      <PageHeader
        title="Grup Finans Paneli"
        description="Yönetimsel rakamlar (yasal konsolidasyon değildir). Her rakamdan kaynak kayıtlara inebilirsiniz."
        actions={setupPending ? <Link className="dj-btn" data-variant="primary" href="/kurulum">Kuruluma devam et</Link> : <Link className="dj-btn" data-variant="primary" href="/hareketler/yeni">Hareket kaydet</Link>}
      />
      {!setupPending && golive.data && !golive.data.ready ? (
        <div style={{ marginBottom: 'var(--dj-space-4)' }}>
          <Alert tone="warning" title={`Başlangıç kontrol listesinde ${golive.data.missing} eksik`} action={<Link className="dj-btn" data-size="sm" href="/kurulum#baslangic">Eksikleri gör</Link>}>
            {golive.data.startDate ? `Sisteme başlangıç ${date(golive.data.startDate)}.` : 'Sisteme başlangıç tarihi henüz belirlenmedi.'} Eksik hesap, açılış bakiyesi veya cari kurulumu tamamlanmadan rakamlar eksik kalır.
          </Alert>
        </div>
      ) : null}
      <form className="dj-filters" aria-label="Panel filtreleri" onSubmit={(e) => e.preventDefault()}>
        <div className="dj-field" style={{ maxWidth: 'none', flex: '0 0 auto' }}>
          <span style={{ fontSize: 'var(--dj-text-sm)', color: 'var(--dj-text-secondary)', fontWeight: 500 }}>Dönem</span>
          <Segmented label="Dönem türü" value={mode} onChange={setMode} options={[{ value: 'mtd', label: 'Bu ay (bugüne kadar)' }, { value: 'full_month', label: 'Tam ay' }]} />
        </div>
        {mode === 'full_month' ? <Field label="Ay">{(id) => <input id={id} type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}</Field> : null}
        <ScopeFilters value={scope} onChange={setScope} />
      </form>

      <ErrorState error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : null}
      {data ? (
        <div className="stack" aria-busy={loading}>
          <p className="muted" style={{ margin: 0 }}>
            <strong style={{ color: 'var(--dj-text)' }}>{date(data.period.current.from)} – {date(data.period.current.to)}</strong> · {data.period.label} ({prevLabel}). Tutarlar TRY, saat dilimi Europe/Istanbul.
          </p>
          {data.coverage.noData ? (
            setup.data && !setup.data.ready ? <SetupStart s={setup.data} /> : (
              <EmptyState
                title="Bu kapsamda henüz kayıt yok"
                reason="Seçtiğiniz işletme, şube veya faaliyet için bu döneme kadar kayıt bulunmuyor. Göstergeler kayıt girilince hesaplanır; boş kapsam sıfır olarak gösterilmez."
                action={<div className="row"><Link className="dj-btn" data-variant="primary" href="/hareketler/yeni">Hareket kaydet</Link><Link className="dj-btn" href="/aktarim">Dosya aktar</Link></div>}
              />
            )
          ) : null}
          {data.coverage.noData ? null : (<>
          {data.coverage.missingSources.length ? (
            <Alert tone="warning" title="Bazı kaynaklar dönem sonunu kapsamıyor: sonuç geçici">
              Eksik: {data.coverage.missingSources.join(', ')}. Eksik veri sıfır kabul edilmez; kâr/zarar kesinleşmez.
            </Alert>
          ) : null}
          <section aria-label="Gelir ve sonuç" className="grid-kpi">
            <KpiTile label="Net faaliyet geliri" kpi={data.kpis.netRevenue} previousLabel="Önceki" href={src('netRevenue')} />
            <KpiTile label="Maliyet ve giderler" kpi={data.kpis.costsAndExpenses} upIsGood={false} href={src('costsAndExpenses')} />
            <KpiTile label="Yönetimsel sonuç (geçici kâr/zarar)" kpi={data.kpis.managementResult} />
            <KpiTile label="Kullanılabilir nakit" kpi={data.kpis.availableCash} href={src('availableCash')} />
          </section>
          <section aria-label="Nakit hareketleri ve bakiyeler" className="grid-kpi">
            <KpiTile label="Tahsilat" kpi={data.kpis.collections} href={src('collections')} />
            <KpiTile label="Ödeme" kpi={data.kpis.payments} upIsGood={false} href={src('payments')} />
            <KpiTile label="Net nakit hareketi" kpi={data.kpis.netCashMovement} />
            <KpiTile label="Bekleyen POS" kpi={data.kpis.posPending} href={src('posPending')} />
            <KpiTile label="Alacak" kpi={data.kpis.receivables} href={src('receivables')} />
            <KpiTile label="Borç" kpi={data.kpis.payables} upIsGood={false} href={src('payables')} />
          </section>
          {data.kpis.intercoNet.current && data.kpis.intercoNet.current !== '0.00' ? (
            <Alert tone="info" title={`Grup içi transfer etkisi: ${tl(data.kpis.intercoNet.current)}`}>Karşı taraf seçili kapsamın dışında olduğu için net nakit hareketinde görünür. İki taraf da kapsamdaysa birbirini götürür.</Alert>
          ) : null}

          <div className="grid-2">
            <Card title="İşletme ve şube performansı" subtitle="Şubesiz merkez ve dağıtılmamış tutarlar ayrı satırlarda. Satıra tıklayınca panel o kapsama daralır.">
              <PerfTable data={data} onPick={(businessId, branchId) => setScope({ ...scope, businessId, branchId })} />
            </Card>
            <Card title="Faaliyet dağılımı" subtitle="Net faaliyet geliri, faaliyet türüne göre. Tıklayınca filtrelenir.">
              {data.activities.length ? (
                <HBarList items={data.activities.map((a) => ({ id: a.activityId, label: actName(meta, a.activityId), value: Number(a.netRevenue) }))} selected={scope.activityId || null} onSelect={(id) => setScope({ ...scope, activityId: id ?? '' })} />
              ) : (
                <EmptyState title="Bu dönemde gelir yok" reason="Seçili kapsamda gelir kaydı bulunmadı." />
              )}
            </Card>
          </div>

          <div className="grid-2">
            <Card title="Aylık gider farkları" subtitle={`Aynı gün aralığında önceki dönemle (${prevLabel}). En büyük farklar üstte.`}>
              {data.expenseDiffs.length ? (
                <div className="dj-table-wrap">
                  <table className="dj-table">
                    <thead><tr><th>Kalem</th><th className="num">Bu dönem</th><th className="num">Önceki</th><th className="num">Fark</th></tr></thead>
                    <tbody>
                      {data.expenseDiffs.slice(0, 10).map((e) => (
                        <tr key={`${e.kind}${e.category}`}>
                          <td><Link href={src('category', `&category=${encodeURIComponent(e.category)}`) ?? '#'}>{e.category}</Link> <span className="muted">{e.kind === 'COGS' ? '(maliyet)' : ''}</span></td>
                          <td className="num"><Money value={e.current} /></td>
                          <td className="num"><Money value={e.previous} /></td>
                          <td className="num"><Money value={e.difference} sign /> <span className="muted">{e.percent ? `(${Number(e.percent) > 0 ? '+' : ''}${e.percent}%)` : ''}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="Gider kaydı yok" reason="Bu dönemde ve önceki dönemde gider bulunmadı." />
              )}
            </Card>
            <Card title={`İnceleme kuyruğu (${data.review.openCount} açık)`} actions={<Link href="/mutabakat">Tümünü gör →</Link>}>
              {data.review.items.length ? (
                <ul style={{ margin: 0, paddingLeft: 18 }} className="stack">
                  {data.review.items.map((i) => (
                    <li key={i.id}>
                      <StatusBadge tone="warning">{REVIEW_LABEL[i.kind] ?? i.kind}</StatusBadge> {i.title} {i.amount ? <strong><Money value={i.amount} /></strong> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Açık inceleme yok" reason="Kasa farkı, doğrulanmamış transfer veya aktarım hatası bulunmuyor." />
              )}
              <h3 style={{ fontSize: 'var(--dj-text-md)', marginTop: 'var(--dj-space-4)' }}>Kaynak güncelliği</h3>
              <div className="dj-table-wrap" style={{ marginTop: 8 }}>
                <table className="dj-table">
                  <thead><tr><th>İşletme</th><th>Kaynak</th><th>Kapsanan son tarih</th><th>Son başarılı güncelleme</th></tr></thead>
                  <tbody>
                    {!data.sources.length ? <tr><td colSpan={4} className="muted">Henüz tanımlı veri kaynağı yok. İlk aktarımla birlikte burada görünür.</td></tr> : null}
                    {data.sources.filter((s) => !scope.businessId || s.businessId === scope.businessId).map((s) => (
                      <tr key={`${s.businessId}${s.kind}`}>
                        <td>{bizName(meta, s.businessId)}</td>
                        <td>{s.name}</td>
                        <td>{date(s.coveredThrough)}</td>
                        <td>{s.lastSuccessAt ? dateTime(s.lastSuccessAt) : 'Hiç'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
          </>)}
        </div>
      ) : null}
    </>
  );
}

function PerfTable({ data, onPick }: { data: Panel; onPick: (businessId: string, branchId: string) => void }) {
  const meta = useMeta();
  const byBiz = new Map<string, Panel['rows']>();
  for (const r of data.rows) byBiz.set(r.businessId, [...(byBiz.get(r.businessId) ?? []), r]);
  if (!byBiz.size) return <EmptyState title="Bu dönemde hareket yok" reason="Seçili kapsamda gelir veya gider kaydı bulunmadı." />;
  const sum = (rows: Panel['rows'], k: 'netRevenue' | 'result' | 'cogs' | 'opex') => rows.reduce((s, r) => s + Math.round(Number(r[k]) * 100), 0) / 100;
  return (
    <div className="dj-table-wrap">
      <table className="dj-table">
        <thead><tr><th>İşletme / şube</th><th className="num">Net gelir</th><th className="num">Maliyet + gider</th><th className="num">Sonuç</th></tr></thead>
        <tbody>
          {[...byBiz.entries()].map(([biz, rows]) => (
            <FragmentRows key={biz}>
              <tr className="dj-row-total" data-clickable="true" onClick={() => onPick(biz, '')}>
                <td>{bizName(meta, biz)}</td>
                <td className="num"><Money value={sum(rows, 'netRevenue')} /></td>
                <td className="num"><Money value={sum(rows, 'cogs') + sum(rows, 'opex')} /></td>
                <td className="num"><Money value={sum(rows, 'result')} /></td>
              </tr>
              {rows
                .sort((a, b) => (a.branchId ? 0 : 1) - (b.branchId ? 0 : 1))
                .map((r) => (
                  <tr key={`${r.branchId}${r.allocation}`} className="dj-row-sub" data-clickable={r.branchId ? 'true' : undefined} onClick={r.branchId ? () => onPick(biz, r.branchId!) : undefined}>
                    <td>{r.branchId ? branchName(meta, r.branchId) : r.allocation === 'UNALLOCATED' ? 'Dağıtılmamış (henüz şubeye atanmadı)' : 'Merkez (şubesiz)'}</td>
                    <td className="num"><Money value={r.netRevenue} /></td>
                    <td className="num"><Money value={Number(r.cogs) + Number(r.opex)} /></td>
                    <td className="num"><Money value={r.result} /></td>
                  </tr>
                ))}
            </FragmentRows>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function FragmentRows({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
