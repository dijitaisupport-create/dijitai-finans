'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { PaymentPlanDialog } from '@/components/payment-plan';
import { date, monthName } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge, Tone } from '@/components/ui';
import { bizName, branchName, useMeta } from '@/components/shell/meta';

type DueStatus = 'OVERDUE' | 'DUE_SOON' | 'LATER';
interface Payable { source: 'PAYABLE'; journalId: string; businessId: string; branchId: string | null; counterpartyId: string | null; counterparty: string | null; memo: string | null; date: string; dueDate: string; amount: string; open: string; daysOverdue: number; status: DueStatus; installment?: { seq: number; count: number } | null }
interface CardDue { source: 'CARD'; cardId: string; name: string; businessId: string; branchId: string | null; category: string; counterparty: string | null; period: string; dueDate: string; expected: string | null; expectedBasis: string; daysOverdue: number; status: DueStatus }
interface PriceChange { name: string; unit: string | null; previousPrice: string; currentPrice: string; changePct: string }
interface InvoiceAlert { id: string; businessId: string; number: string; partyName: string; issueDate: string; status: string; taxExclusive: string; previous: { id: string; number: string; issueDate: string; taxExclusive: string } | null; totalChangePct: string | null; changes: PriceChange[]; effect: { price: string; quantity: string; driver: 'PRICE' | 'QUANTITY' | 'MIXED' | null; baseline: string | null } | null; reasons: string[] }
interface CardAlert { cardId: string; name: string; businessId: string; branchId: string | null; period: string; expected: string | null; recorded: string; journalId: string; variancePct: string }
interface Due {
  today: string;
  soonDays: number;
  thresholds: { cardVariancePct: number; unitPricePct: number; totalPct: number; minEffect: number };
  summary: {
    overdue: { count: number; amount: string; unknown: number };
    dueSoon: { count: number; amount: string; unknown: number };
    later: { count: number; amount: string };
    payableTotal: string;
    pendingInvoices: { count: number; amount: string; oldest: string | null };
    alerts: number;
  };
  payables: Payable[];
  cards: CardDue[];
  alerts: { invoices: InvoiceAlert[]; cards: CardAlert[] };
}

const STATUS: Record<DueStatus, { tone: Tone; label: (d: number) => string }> = {
  OVERDUE: { tone: 'critical', label: (d) => (d === 0 ? 'Bugün son gün' : `${d} gün gecikti`) },
  DUE_SOON: { tone: 'warning', label: () => 'Yaklaşıyor' },
  LATER: { tone: 'neutral', label: () => 'İleride' },
};
const signedPct = (p: string | null) => (p === null ? '' : `${Number(p) > 0 ? '+' : '−'}%${Math.abs(Number(p)).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`);

export default function DuePage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [show, setShow] = useState<'urgent' | 'all'>('urgent');
  const [planFor, setPlanFor] = useState<string | null>(null);
  const canPlan = meta.permissions.includes('approve');
  const d = useApi<Due>(`/odenecekler${businessId ? `?businessId=${businessId}` : ''}`);
  const where = (b: string, br: string | null) => `${bizName(meta, b)}${br ? ` · ${branchName(meta, br)}` : ''}`;

  const rows = d.data
    ? ([...d.data.payables, ...d.data.cards] as (Payable | CardDue)[])
        .filter((r) => show === 'all' || r.status !== 'LATER')
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    : [];
  // Ödeme planı düğmesi her borç kaydının ilk görünen satırında
  const planRow = new Set<string>();
  for (const r of rows) if (r.source === 'PAYABLE' && ![...planRow].some((k) => k.startsWith(`${r.journalId}|`))) planRow.add(`${r.journalId}|${r.dueDate}`);

  return (
    <>
      <PageHeader
        title="Ödenecekler"
        description="Vadesi geçen ve yaklaşan fatura ve borçlar, ayı gelip girilmemiş düzenli giderler ve önceki faturaya göre fiyatı aşırı değişen faturalar. Hangi işletme ve şubenin ne ödeyeceğini tek listede gösterir."
        actions={<div className="row" style={{ flexWrap: 'wrap' }}><Link className="dj-btn" href="/gider-basliklari">Geçen ayla karşılaştır</Link><Link className="dj-btn" data-variant="primary" href="/hareketler/yeni?type=PAYABLE_PAYMENT">Borç ödemesi gir</Link></div>}
      />
      <ProcedureNote>
        <ul>
          <li><strong>Fatura veya borç:</strong> vadeli girilen gider, onaylanan e-Fatura veya masraf kartında “sonra ödenecek” denen fatura. Ödeme girilince listeden kalkar (en eski açık kalem önce kapanır).</li>
          <li><strong>Girilmemiş düzenli gider:</strong> masraf kartının bu ay (veya son iki ayda) vadesi gelmiş, faturası hiç girilmemiş. Tutar tahmindir; gerçek tutarla kaydedince gider oluşur.</li>
          <li><strong>Fiyat uyarısı:</strong> aynı tedarikçinin son üç faturasının medyanına göre bir kalemin birim fiyatı %{d.data?.thresholds.unitPricePct ?? 15}, fatura toplamı %{d.data?.thresholds.totalPct ?? 30} veya üzerinde değiştiyse (yalnız miktar artışı sayılmaz, fiyat farkının etkisi {d.data?.thresholds.minEffect ?? 100} ₺ altındaysa uyarı yok; eşikler Ayarlar › Kontrol ve bildirim ayarlarından değişir); masraf kartında gerçekleşen tutar tahminden %{d.data?.thresholds.cardVariancePct ?? 20} veya üzerinde saptıysa.</li>
          <li>Hatırlatmalar uygulama içindedir: bu ekran, Günlük özet ve Masraf kartları. Sistem dışarıya e-posta veya SMS göndermez.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={businessId} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tüm işletmeler" /></select>}</Field>
      </form>
      <ErrorState error={d.error} onRetry={d.reload} />
      {d.loading && !d.data ? <Loading /> : null}
      {d.data ? (
        <div className="stack">
          <div className="grid-kpi">
            <div className="dj-kpi" data-tone={d.data.summary.overdue.count ? 'critical' : undefined}>
              <div className="dj-kpi-label">Gecikmiş</div>
              <div className="dj-kpi-value"><Money value={d.data.summary.overdue.amount} /></div>
              <div className="muted" style={{ fontSize: 12 }}>{d.data.summary.overdue.count} kalem{d.data.summary.overdue.unknown ? ` · ${d.data.summary.overdue.unknown} kartın tutarı bilinmiyor` : ''}</div>
            </div>
            <div className="dj-kpi">
              <div className="dj-kpi-label">{d.data.soonDays} gün içinde</div>
              <div className="dj-kpi-value"><Money value={d.data.summary.dueSoon.amount} /></div>
              <div className="muted" style={{ fontSize: 12 }}>{d.data.summary.dueSoon.count} kalem{d.data.summary.dueSoon.unknown ? ` · ${d.data.summary.dueSoon.unknown} kartın tutarı bilinmiyor` : ''}</div>
            </div>
            <div className="dj-kpi">
              <div className="dj-kpi-label">Toplam açık borç</div>
              <div className="dj-kpi-value"><Money value={d.data.summary.payableTotal} /></div>
              <div className="muted" style={{ fontSize: 12 }}>{date(d.data.today)} itibarıyla, carilere borç</div>
            </div>
            <div className="dj-kpi">
              <div className="dj-kpi-label">Onay bekleyen e-Fatura</div>
              <div className="dj-kpi-value">{d.data.summary.pendingInvoices.count}</div>
              <div className="muted" style={{ fontSize: 12 }}>{d.data.summary.pendingInvoices.count ? <><Money value={d.data.summary.pendingInvoices.amount} /> · onaylanana kadar borca girmez</> : 'Bekleyen fatura yok'}</div>
            </div>
          </div>

          {d.data.summary.pendingInvoices.count ? (
            <Alert tone="info" title={`${d.data.summary.pendingInvoices.count} gelen e-Fatura onay bekliyor`} action={<Link className="dj-btn" data-size="sm" href="/e-fatura">Faturaları incele</Link>}>
              Onaylanmamış fatura borç listesine ve hatırlatmaya girmez{d.data.summary.pendingInvoices.oldest ? `; en eskisi ${date(d.data.summary.pendingInvoices.oldest)} tarihli` : ''}.
            </Alert>
          ) : null}

          <Card
            title="Ödenecek fatura ve borçlar"
            subtitle="Vade tarihine göre. Satırdaki düğmeyle ödemeyi veya faturayı girin."
            actions={<Segmented label="Gösterilen" value={show} onChange={setShow} options={[{ value: 'urgent', label: 'Gecikmiş ve yaklaşan' }, { value: 'all', label: 'Tümü' }]} />}
          >
            {!rows.length ? (
              <EmptyState
                title={show === 'urgent' ? 'Gecikmiş veya yaklaşan ödeme yok' : 'Açık borç veya girilmemiş düzenli gider yok'}
                reason={show === 'urgent' ? `Önümüzdeki ${d.data.soonDays} günde vadesi gelen fatura veya borç bulunmuyor.` : 'Vadeli gider ve masraf kartı girildikçe burada görünür.'}
                action={show === 'urgent' && d.data.summary.later.count ? <button type="button" className="dj-btn" onClick={() => setShow('all')}>İleri tarihlileri göster ({d.data.summary.later.count})</button> : undefined}
              />
            ) : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Vade</th><th>Ne</th><th>Kime</th><th>Nerede</th><th className="num">Tutar</th><th>Durum</th><th><span className="sr-only">İşlem</span></th></tr></thead>
                  <tbody>
                    {rows.map((r) =>
                      r.source === 'PAYABLE' ? (
                        <tr key={`p-${r.journalId}-${r.dueDate}`}>
                          <td>{date(r.dueDate)}</td>
                          <td><Link href={`/hareketler/${r.journalId}`}>{r.memo ?? 'Vadeli gider'}</Link><div className="muted" style={{ fontSize: 12 }}>{r.installment ? <><StatusBadge tone="info">Taksit {r.installment.seq}/{r.installment.count}</StatusBadge> · </> : null}Fatura veya borç · {date(r.date)}{r.open !== r.amount ? <> · toplam <Money value={r.amount} />, kalan aşağıda</> : null}</div></td>
                          <td>{r.counterpartyId ? <Link href={`/cariler/${r.counterpartyId}`}>{r.counterparty}</Link> : <span className="muted">Cari yok</span>}</td>
                          <td>{where(r.businessId, r.branchId)}</td>
                          <td className="num"><strong><Money value={r.open} /></strong></td>
                          <td><StatusBadge tone={STATUS[r.status].tone}>{STATUS[r.status].label(r.daysOverdue)}</StatusBadge></td>
                          <td>
                            <Link className="dj-btn" data-size="sm" data-variant={r.status === 'OVERDUE' ? 'primary' : undefined} href={`/hareketler/yeni?${new URLSearchParams({ type: 'PAYABLE_PAYMENT', businessId: r.businessId, ...(r.counterpartyId ? { counterpartyId: r.counterpartyId } : {}), amount: r.open, memo: r.memo ?? '' })}`}>Ödemeyi gir</Link>
                            {canPlan && planRow.has(`${r.journalId}|${r.dueDate}`) ? <button type="button" className="dj-btn" data-size="sm" data-variant="ghost" onClick={() => setPlanFor(r.journalId)}>{r.installment ? 'Ödeme planı' : 'Taksitlere böl'}</button> : null}
                          </td>
                        </tr>
                      ) : (
                        <tr key={`c-${r.cardId}-${r.period}`}>
                          <td>{date(r.dueDate)}</td>
                          <td><strong>{r.name}</strong><div className="muted" style={{ fontSize: 12 }}>Düzenli gider · {r.category} · {monthName(r.period)} faturası girilmedi</div></td>
                          <td>{r.counterparty ?? <span className="muted">—</span>}</td>
                          <td>{where(r.businessId, r.branchId)}</td>
                          <td className="num">{r.expected ? <><Money value={r.expected} /><div className="muted" style={{ fontSize: 12 }}>tahmini</div></> : <span className="muted">Bilinmiyor</span>}</td>
                          <td><StatusBadge tone={STATUS[r.status].tone}>{STATUS[r.status].label(r.daysOverdue)}</StatusBadge></td>
                          <td><Link className="dj-btn" data-size="sm" href={`/masraf-kartlari?ay=${r.period}`}>Faturayı kaydet</Link></td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card id="fiyat-uyarilari" title="Fiyat uyarıları" subtitle={`Son 60 günün gelen faturaları (aynı tedarikçinin son faturalarının medyanıyla; eşikler birim fiyat %${d.data.thresholds.unitPricePct}, toplam %${d.data.thresholds.totalPct}) ve son iki ayın masraf kartları (tahminden %${d.data.thresholds.cardVariancePct} sapma). Bilgi amaçlıdır; kayıt değiştirmez.`}>
            {!d.data.alerts.invoices.length && !d.data.alerts.cards.length ? (
              <p className="muted" style={{ margin: 0 }}>Aşırı fiyat farkı yok.</p>
            ) : (
              <ul className="dj-dayend-list">
                {d.data.alerts.invoices.map((a) => (
                  <li key={a.id}>
                    <div className="dj-dayend-head">
                      <span className="dj-dayend-name"><Link href={`/e-fatura?fatura=${a.id}`}>{a.partyName} · {a.number}</Link> <span className="muted">({date(a.issueDate)}, {bizName(meta, a.businessId)})</span></span>
                      <StatusBadge tone="warning">Fiyat farkı</StatusBadge>
                    </div>
                    <dl className="dj-dayend-figs">
                      {a.changes.map((c) => (
                        <div key={c.name}><dt>{c.name}{c.unit ? ` (${c.unit})` : ''}</dt><dd className="num"><Money value={c.previousPrice} /> → <Money value={c.currentPrice} /> <strong>{signedPct(c.changePct)}</strong></dd></div>
                      ))}
                      {a.effect?.baseline && a.totalChangePct !== null ? (
                        <div><dt>Fatura toplamı (KDV hariç), son faturaların medyanına göre</dt><dd className="num"><Money value={a.effect.baseline} /> → <Money value={a.taxExclusive} /> <strong>{signedPct(a.totalChangePct)}</strong></dd></div>
                      ) : null}
                      {a.effect && Number(a.effect.price) ? (
                        <div><dt>Fiyat farkının bu faturadaki etkisi</dt><dd className="num"><Money value={a.effect.price} sign />{Number(a.effect.quantity) ? <span className="muted"> · miktar etkisi <Money value={a.effect.quantity} sign /></span> : null}</dd></div>
                      ) : null}
                    </dl>
                  </li>
                ))}
                {d.data.alerts.cards.map((a) => (
                  <li key={`${a.cardId}-${a.period}`}>
                    <div className="dj-dayend-head">
                      <span className="dj-dayend-name"><Link href={`/hareketler/${a.journalId}`}>{a.name}</Link> <span className="muted">({monthName(a.period)}, {where(a.businessId, a.branchId)})</span></span>
                      <StatusBadge tone="warning">Tahminden {signedPct(a.variancePct)}</StatusBadge>
                    </div>
                    <p className="dj-dayend-note">Beklenen {a.expected ? <Money value={a.expected} /> : '—'} · Gerçekleşen <Money value={a.recorded} /></p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : null}
      {planFor ? <PaymentPlanDialog journalId={planFor} onClose={() => setPlanFor(null)} onDone={() => { setPlanFor(null); void d.reload(); }} /> : null}
    </>
  );
}
