'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, SelectOptions, StatusBadge, Tone } from '@/components/ui';
import { CountDialog, DialogAcc, PosDialog } from '@/components/cash-dialogs';
import { useMeta } from '@/components/shell/meta';

interface Acc {
  id: string; name: string; kind: 'CASH' | 'POS_PENDING' | 'BANK'; businessId: string; branchId: string | null; status: string;
  opening: string; inflow: string; outflow: string; closing: string; activity: boolean;
  expected?: string; count?: { counted: string; difference: string; expected: string } | null; missingDays?: string[];
  oldestPending?: string | null; statementThrough?: string | null;
}
interface Group { businessId: string; businessName: string; branchId: string | null; branchName: string; accounts: Acc[]; open: number; closed: boolean }
interface DayEnd {
  date: string; today: string; posLateDays: number; countWindowDays: number;
  summary: { cashMissing: number; cashCounted: number; countDifference: string; posLate: number; posPending: string; statementsMissing: number; olderMissingDays: number };
  groups: Group[];
}

const STATUS: Record<string, { tone: Tone; label: string }> = {
  COUNTED: { tone: 'good', label: 'Sayıldı' },
  MISSING: { tone: 'warning', label: 'Sayım girilmedi' },
  NO_ACTIVITY: { tone: 'neutral', label: 'Hareket yok' },
  CLEAR: { tone: 'good', label: 'Bekleyen yok' },
  WAITING: { tone: 'info', label: 'Bankaya geçiş bekleniyor' },
  LATE: { tone: 'critical', label: 'Geçiş gecikti' },
  COVERED: { tone: 'good', label: 'Ekstre geldi' },
  STATEMENT_MISSING: { tone: 'warning', label: 'Ekstre gelmedi' },
  NO_SOURCE: { tone: 'warning', label: 'Ekstre kaynağı yok' },
};
const shiftDay = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

function Figures({ rows }: { rows: [string, string, boolean?][] }) {
  return (
    <dl className="dj-dayend-figs">
      {rows.map(([label, value, strong]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="num">{strong ? <strong><Money value={value} /></strong> : <Money value={value} />}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function DayEndPage() {
  const meta = useMeta();
  const [day, setDay] = useState('');
  const [biz, setBiz] = useState('');
  const qs = new URLSearchParams({ ...(day ? { date: day } : {}), ...(biz ? { businessId: biz } : {}) }).toString();
  const { data, error, loading, reload } = useApi<DayEnd>(`/gun-sonu${qs ? `?${qs}` : ''}`);
  const d = data?.date ?? day;
  const [dialog, setDialog] = useState<null | { kind: 'pos' | 'count'; acc: DialogAcc }>(null);
  const open = (kind: 'pos' | 'count', a: Acc) => setDialog({ kind, acc: { id: a.id, name: a.name, businessId: a.businessId, balance: a.closing } });
  const s = data?.summary;

  return (
    <>
      <PageHeader title="Gün sonu" description="Seçilen gün için kasa sayımı, bankaya geçmemiş kart satışları ve banka ekstresi tek ekranda. Her şube kendi kartında kapanır." />
      <ProcedureNote>
        <ol>
          <li>Her şubede kasayı sayın ve sayılan tutarı <strong>Kasayı say</strong> ile girin. Beklenen tutar sunucuda hesaplanır, fark kayda alınır ve yetkili onayına kadar deftere yazılmaz (Kontrol ve mutabakat).</li>
          <li>Bankaya geçen kart tutarlarını <strong>Banka geçişini kaydet</strong> ile girin. Komisyon bir kez gider yazılır, ikinci satış oluşmaz.</li>
          <li>Banka ekstresi gelmediyse <Link href="/aktarim">Veri aktarımı</Link> ekranından yükleyin.</li>
          <li>Kasası sayılmış ve gecikmiş POS kalmamış şube kartı <strong>Gün kapandı</strong> olarak görünür.</li>
        </ol>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Gün">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki gün" onClick={() => d && setDay(shiftDay(d, -1))}>‹</Button>
            <input id={id} type="date" value={d} max={data?.today} onChange={(e) => setDay(e.target.value)} />
            <Button size="sm" type="button" aria-label="Sonraki gün" disabled={!data || d >= data.today} onClick={() => d && setDay(shiftDay(d, 1))}>›</Button>
          </div>
        )}</Field>
        <Field label="İşletme">{(id) => <select id={id} value={biz} onChange={(e) => setBiz(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data && s ? (
        <div className="stack">
          <div className="dj-dayend-summary" role="list" aria-label="Gün özeti">
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Sayımı girilmemiş kasa</span><span className="dj-kpi-value">{s.cashMissing.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">{s.cashCounted.toLocaleString('tr-TR')} kasa sayıldı</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Kasa sayım farkı</span><span className="dj-kpi-value"><Money value={s.countDifference} sign /></span><span className="dj-kpi-meta">Bu günün sayımları, toplam</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Bankaya geçmemiş kart satışı</span><span className="dj-kpi-value"><Money value={s.posPending} /></span><span className="dj-kpi-meta">{s.posLate ? `${s.posLate} POS hesabında ${data.posLateDays} günden eski` : 'Gecikmiş geçiş yok'}</span></div>
            <div className="dj-kpi" role="listitem"><span className="dj-kpi-label">Ekstresi gelmemiş banka</span><span className="dj-kpi-value">{s.statementsMissing.toLocaleString('tr-TR')}</span><span className="dj-kpi-meta">Bu günü kapsayan ekstre yok</span></div>
          </div>
          {s.olderMissingDays ? <Alert tone="warning" title={`Son ${data.countWindowDays} günde sayımı girilmemiş ${s.olderMissingDays} kasa günü var`}>Kasa kartlarındaki tarihlere tıklayarak o güne gidebilirsiniz.</Alert> : null}
          {!data.groups.length ? (
            <EmptyState title="Kasa, POS veya banka hesabı yok" reason="Kapsamınızdaki işletmelerde tanımlı hesap bulunmuyor." action={<Link className="dj-btn" href="/kurulum">Hesap tanımla</Link>} />
          ) : (
            <div className="dj-closing-grid">
              {data.groups.map((g) => (
                <Card
                  key={`${g.businessId}:${g.branchId ?? ''}`}
                  title={`${g.businessName} · ${g.branchName}`}
                  subtitle={g.closed ? `${date(data.date)} günü kapandı` : `${g.open} açık iş var`}
                  actions={<StatusBadge tone={g.closed ? 'good' : 'warning'}>{g.closed ? 'Gün kapandı' : 'Açık'}</StatusBadge>}
                >
                  <ul className="dj-dayend-list">
                    {g.accounts.map((a) => (
                      <li key={a.id} data-kind={a.kind}>
                        <div className="dj-dayend-head">
                          <span className="dj-dayend-name">{a.name}</span>
                          <StatusBadge tone={STATUS[a.status]?.tone ?? 'neutral'}>{STATUS[a.status]?.label ?? a.status}</StatusBadge>
                        </div>
                        {a.kind === 'CASH' ? (
                          <>
                            <Figures rows={[['Gün başı', a.opening], ['Giren', a.inflow], ['Çıkan', a.outflow], ['Beklenen', a.expected ?? a.closing, true]]} />
                            {a.count ? (
                              <p className="dj-dayend-note">Sayılan <strong><Money value={a.count.counted} /></strong> · Fark <strong><Money value={a.count.difference} sign /></strong>{a.count.difference !== '0.00' ? <> · <Link href="/mutabakat">Onay durumunu gör</Link></> : null}</p>
                            ) : (
                              <Button size="sm" variant={a.status === 'MISSING' ? 'primary' : 'secondary'} onClick={() => open('count', a)}>Kasayı say</Button>
                            )}
                            {a.missingDays?.filter((x) => x !== data.date).length ? (
                              <p className="dj-dayend-note muted">Sayımı eksik önceki günler: {a.missingDays.filter((x) => x !== data.date).map((x, i) => <span key={x}>{i ? ', ' : ''}<button type="button" className="dj-linklike" onClick={() => setDay(x)}>{date(x)}</button></span>)}</p>
                            ) : null}
                          </>
                        ) : a.kind === 'POS_PENDING' ? (
                          <>
                            <Figures rows={[['Önceki günlerden bekleyen', a.opening], ['Bugünkü kart satışı', a.inflow], ['Bankaya geçen (brüt)', a.outflow], ['Gün sonu bekleyen', a.closing, true]]} />
                            {a.oldestPending ? <p className="dj-dayend-note muted">En eski bekleyen satış: {date(a.oldestPending)}</p> : null}
                            {Number(a.closing) > 0 ? <Button size="sm" variant={a.status === 'LATE' ? 'primary' : 'secondary'} onClick={() => open('pos', a)}>Banka geçişini kaydet</Button> : null}
                          </>
                        ) : (
                          <>
                            <Figures rows={[['Giriş', a.inflow], ['Çıkış', a.outflow], ['Gün sonu bakiye', a.closing, true]]} />
                            <p className="dj-dayend-note muted">{a.statementThrough ? `Ekstre ${date(a.statementThrough)} tarihine kadar yüklü` : 'Henüz ekstre yüklenmedi'}{a.status !== 'COVERED' ? <> · <Link href="/aktarim">Ekstre yükle</Link></> : null}</p>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : null}
      {dialog?.kind === 'pos' ? <PosDialog acc={dialog.acc} defaultDate={d} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void reload(); }} /> : null}
      {dialog?.kind === 'count' ? <CountDialog acc={dialog.acc} defaultDate={d} onClose={() => setDialog(null)} onDone={() => void reload()} /> : null}
    </>
  );
}
