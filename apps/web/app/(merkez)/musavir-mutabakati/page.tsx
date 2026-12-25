'use client';
import { FormEvent, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { monthName } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, Money, normalizeAmount, PageHeader, ProcedureNote, SelectOptions, StatusBadge, type Tone } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Line { metric: string; label: string; measure: 'period_total' | 'point_balance'; system: string | null; official: string | null; difference: string | null; offBook: string | null; status: 'NO_SOURCE' | 'MISSING_OFFICIAL' | 'MATCH' | 'EXPLAINED' | 'UNEXPLAINED'; statusLabel: string; note: string | null }
interface Recon { businessId: string; business: string; month: string; partial: boolean; lines: Line[]; complete: boolean; notes: string[] }

const TONE: Record<Line['status'], Tone> = { NO_SOURCE: 'neutral', MISSING_OFFICIAL: 'warning', MATCH: 'good', EXPLAINED: 'info', UNEXPLAINED: 'critical' };
const prevMonth = () => {
  const [y, m] = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }).split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};
const trInput = (v: string | null) => (v == null ? '' : Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** F9: aylık mali müşavir mutabakatı — sistem (faturalı) değeri ile Luca'daki resmî değer yan yana, fark ve açıklama. */
export default function AccountantReconPage() {
  const meta = useMeta();
  const [businessId, setBusiness] = useState('');
  const [month, setMonth] = useState(prevMonth());
  const biz = businessId || meta.businesses[0]?.id || '';
  const qs = new URLSearchParams({ businessId: biz, month }).toString();
  const r = useApi<Recon>(biz ? `/musavir-mutabakati?${qs}` : null);
  const canEdit = meta.permissions.includes('approve');
  const [edit, setEdit] = useState<Record<string, { official: string; note: string }>>({});
  // Yeni veri geldiğinde form alanları sunucudaki değerlerle yeniden doldurulur
  const [loaded, setLoaded] = useState<Recon | null>(null);
  if (r.data && r.data !== loaded) {
    setLoaded(r.data);
    setEdit(Object.fromEntries(r.data.lines.map((l) => [l.metric, { official: trInput(l.official), note: l.note ?? '' }])));
  }
  const save = useSubmit(async () => {
    const lines = r.data!.lines.filter((l) => l.system != null).map((l) => ({ metric: l.metric, officialValue: edit[l.metric]?.official.trim() ? normalizeAmount(edit[l.metric].official) : null, note: edit[l.metric]?.note.trim() || null }));
    await api('/musavir-mutabakati', { method: 'PUT', json: { businessId: biz, month, lines } });
    await r.reload();
  });
  return (
    <>
      <PageHeader title="Müşavir mutabakatı" description="Aylık sistem değerlerini mali müşavirin Luca kayıtlarıyla karşılaştırın. Fark varsa açıklamasını yazın." actions={biz ? <a className="dj-btn" href={`/api/musavir-mutabakati/csv?${qs}`} download={`musavir-mutabakati-${month}.csv`}>CSV olarak indir</a> : null} />
      <ProcedureNote>
        <ul>
          <li>Sistem değeri defterden hesaplanır; faturasız kayıtlar ve belgesiz kasalar resmî kayıtta yer almadığı için karşılaştırmaya girmez, ayrıca gösterilir.</li>
          <li>Luca mizanındaki tutarı “Resmî kayıt” alanına girin. Fark sıfır değilse açıklama yazın; açıklanmamış fark kırmızı görünür.</li>
          <li>Bu yönetimsel bir karşılaştırmadır, resmî beyan değildir. Stok değeri HolyCup Master bağlanınca gelecek.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="İşletme">{(id) => <select id={id} value={biz} onChange={(e) => setBusiness(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} /></select>}</Field>
        <Field label="Ay">{(id) => <input id={id} type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}</Field>
      </form>
      {!biz ? <EmptyState title="İşletme yok" reason="Mutabakat için önce işletme tanımlayın." /> : r.loading && !r.data ? <Loading /> : r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : r.data ? (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); void save.run(); }}>
          <Card title={`${r.data.business} · ${monthName(r.data.month)}`} subtitle={r.data.partial ? 'Ay henüz bitmedi; değerler geçicidir.' : r.data.complete ? 'Tüm ölçüler mutabık veya açıklandı.' : 'Resmî değeri girilmemiş veya açıklanmamış fark var.'}>
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Ölçü</th><th className="num">Sistem (faturalı)</th><th className="num">Resmî kayıt (Luca)</th><th className="num">Fark</th><th>Durum</th><th>Açıklama</th></tr></thead>
                <tbody>
                  {r.data.lines.map((l) => (
                    <tr key={l.metric}>
                      <td>{l.label}<div className="muted" style={{ fontSize: 'var(--dj-text-xs)' }}>{l.measure === 'period_total' ? 'Ay toplamı' : 'Ay sonu bakiyesi'}{l.offBook ? <> · faturasız/belgesiz ayrıca <Money value={l.offBook} /></> : null}</div></td>
                      <td className="num">{l.system == null ? <span className="muted">Kaynak yok</span> : <Money value={l.system} />}</td>
                      <td className="num">{l.system == null ? <span className="muted">—</span> : canEdit
                        ? <input aria-label={`${l.label} resmî değeri`} inputMode="decimal" value={edit[l.metric]?.official ?? ''} onChange={(e) => setEdit({ ...edit, [l.metric]: { ...edit[l.metric], official: e.target.value } })} style={{ textAlign: 'right', width: 150 }} />
                        : l.official == null ? <span className="muted">Girilmedi</span> : <Money value={l.official} />}</td>
                      <td className="num">{l.difference == null ? <span className="muted">—</span> : <Money value={l.difference} />}</td>
                      <td><StatusBadge tone={TONE[l.status]}>{l.statusLabel}</StatusBadge></td>
                      <td>{l.system == null ? null : canEdit
                        ? <input aria-label={`${l.label} açıklaması`} value={edit[l.metric]?.note ?? ''} maxLength={500} onChange={(e) => setEdit({ ...edit, [l.metric]: { ...edit[l.metric], note: e.target.value } })} style={{ width: '100%', minWidth: 160 }} />
                        : l.note ?? <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {save.error ? <Alert tone="critical" title="Kaydedilemedi">{save.error.message}</Alert> : null}
            {canEdit ? <div className="row" style={{ marginTop: 12 }}><Button variant="primary" type="submit" busy={save.busy}>Mutabakatı kaydet</Button></div> : <p className="muted">Resmî değer girmek “Onay” izni ister.</p>}
          </Card>
        </form>
      ) : null}
    </>
  );
}
