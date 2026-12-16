'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { EmptyState, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, Card } from '@/components/ui';

interface Row { branchId: string; name: string; shifts: number; lateOpen: number; lateClose: number; dayEnds: number; countDiffs: number; diffSum: string; handovers: number; disputed: number; expenses: number; expenseSum: string; autoApproved: number; pending: number; rejected: number; avgApprovalMin: number | null; docs: number; missingDocs: number; onTimeOpenPct: number | null }
interface View { month: string; branches: Row[] }
const thisMonth = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }).slice(0, 7);
const n = (v: number) => v.toLocaleString('tr-TR');
const minutes = (m: number | null) => (m === null ? '—' : m < 60 ? `${m} dk` : `${(m / 60).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sa`);

/** Şube operasyon performansı: vardiya düzeni, kasa farkları, devir anlaşmazlıkları, masraf ve belge disiplini (yalnız sayılar) */
export default function BranchPerformancePage() {
  const [month, setMonth] = useState(thisMonth());
  const { data, error, loading, reload } = useApi<View>(`/sube-performansi?month=${month}`);
  return (
    <>
      <PageHeader title="Şube performansı" description="Şubelerin günlük işleyişi: zamanında açılış, gün sonu, kasa farkları, devir anlaşmazlıkları, masraf onayları ve eksik belgeler." />
      <ProcedureNote>
        <ul>
          <li>Zamanında açılış oranı yalnız vardiya varsa hesaplanır; çalışma saati tanımlı değilse geç açılış sayılmaz.</li>
          <li>Kasa farkı toplamı gün sonu sayımlarındaki farkların toplamıdır (eksi = kasa eksik). Ayrıntı Gün sonu ve Kasa defteri ekranlarındadır.</li>
          <li>Ortalama onay süresi yalnız merkezin karar verdiği masraflar için hesaplanır (limit içi otomatik onaylar hariç).</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => <input id={id} type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <Card title="Şubeler" subtitle={data.month}>
          {!data.branches.length ? <EmptyState title="Şube yok" reason="Kapsamınızda etkin şube bulunmuyor." /> : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead>
                  <tr>
                    <th>Şube</th><th className="num">Vardiya</th><th className="num">Zamanında açılış</th><th className="num">Geç gün sonu</th><th className="num">Sayım farkı</th>
                    <th className="num">Devir (farklı)</th><th className="num">Masraf (bekleyen)</th><th className="num">Onaylanan</th><th className="num">Ort. onay</th><th className="num">Eksik belge</th>
                  </tr>
                </thead>
                <tbody>
                  {data.branches.map((r) => (
                    <tr key={r.branchId}>
                      <td style={{ whiteSpace: 'nowrap' }}>{r.name}</td>
                      <td className="num">{n(r.shifts)}</td>
                      <td className="num">{r.onTimeOpenPct === null ? '—' : `%${r.onTimeOpenPct}`}</td>
                      <td className="num">{n(r.lateClose)}</td>
                      <td className="num">{r.countDiffs ? <>{n(r.countDiffs)} gün · <Money value={r.diffSum} /></> : '0'}</td>
                      <td className="num">{n(r.handovers)}{r.disputed ? ` (${n(r.disputed)})` : ''}</td>
                      <td className="num">{n(r.expenses)}{r.pending ? ` (${n(r.pending)})` : ''}{r.rejected ? <span className="dj-small muted"> · {n(r.rejected)} red</span> : null}</td>
                      <td className="num"><Money value={r.expenseSum} /></td>
                      <td className="num">{minutes(r.avgApprovalMin)}</td>
                      <td className="num">{n(r.missingDocs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </>
  );
}
