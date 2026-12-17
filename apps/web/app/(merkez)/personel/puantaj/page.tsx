'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, EmptyState, ErrorState, Field, Loading, PageHeader, ProcedureNote, Segmented, SelectOptions, StatusBadge } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

interface Row { employeeId: string; name: string; plannedMinutes: number; workedMinutes: number; unconfirmed: number; lateCount: number; lateMinutes: number; earlyCount: number; absentDays: number; leaveDays: number; target: number | null; overTarget: number | null }
interface Resp { period: 'hafta' | 'ay'; from: string; to: string; weeks: number; pendingCheck: number; rows: Row[] }
const dur = (m: number | null) => (m == null ? '—' : `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`);

/** Paket 09.12: haftalık/aylık puantaj. Bordro hareketi ve yasal fazla mesai hesabı yok. */
export default function TimesheetPage() {
  const meta = useMeta();
  const [donem, setDonem] = useState<'hafta' | 'ay'>('hafta');
  const [tarih, setTarih] = useState('');
  const [businessId, setBiz] = useState('');
  const [branchId, setBranch] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const qs = new URLSearchParams({ donem, ...(tarih ? { tarih } : {}), ...(businessId ? { businessId } : {}), ...(branchId ? { branchId } : {}) });
  const r = useApi<Resp>(`/personel/puantaj?${qs}`);
  const check = useSubmit(async () => {
    const x = await api<{ checked: number }>('/personel/puantaj/kontrol', { method: 'POST', json: { from: r.data!.from, to: r.data!.to, ...(branchId ? { branchId } : {}) } });
    setDone(`${x.checked} çalışma kaydı kontrol edildi olarak işaretlendi`);
    await r.reload();
  });
  const d = r.data;
  return (
    <>
      <PageHeader title="Puantaj" description="Planlanan ve gerçekleşen çalışma süreleri, geç kalma, erken çıkış, devamsızlık ve izinler. Şube yöneticisinin bildirdiği kayıtları burada kontrol edersiniz." actions={d && d.pendingCheck ? <Button variant="primary" busy={check.busy} onClick={() => check.run()}>Bildirilenleri kontrol edildi işaretle</Button> : undefined} />
      <ProcedureNote>
        <ul>
          <li>Kayıtlar şube yöneticisinin girdiği gerçekleşen çalışmadır. Kasa vardiyası çalışma kaydı sayılmaz.</li>
          <li>Süre farkları maaşa, bordroya veya kesintiye otomatik yansımaz. Yasal fazla mesai kuralları doğrulanmadığı için hesaplanmaz; “hedef üstü” yalnız kartta girilen haftalık hedefe göre bilgidir.</li>
          <li>Kontrol edildi işaretlenen kaydı şube değiştiremez; düzeltme gerekirse merkeze bildirir.</li>
        </ul>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <div className="row" style={{ alignSelf: 'flex-end' }}><Segmented label="Dönem" value={donem} onChange={setDonem} options={[{ value: 'hafta', label: 'Haftalık' }, { value: 'ay', label: 'Aylık' }]} /></div>
        <Field label={donem === 'hafta' ? 'Haftadan bir gün' : 'Aydan bir gün'}>{(id) => <input id={id} type="date" value={tarih} onChange={(e) => setTarih(e.target.value)} />}</Field>
        <Field label="Şirket">{(id) => <select id={id} value={businessId} onChange={(e) => setBiz(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tümü" /></select>}</Field>
        <Field label="Şube">{(id) => <select id={id} value={branchId} onChange={(e) => setBranch(e.target.value)}><SelectOptions items={meta.branches.filter((b) => !businessId || b.businessId === businessId)} placeholder="Tümü" /></select>}</Field>
      </form>
      <ErrorState error={r.error ?? check.error} onRetry={r.reload} />
      {done ? <Alert tone="good" title={done} action={<button className="dj-linklike" onClick={() => setDone(null)}>Kapat</button>} /> : null}
      {!d && !r.error ? <Loading /> : null}
      {d ? (
        <Card title={`${date(d.from)} – ${date(d.to)}`} subtitle={d.pendingCheck ? `${d.pendingCheck} kayıt merkez kontrolü bekliyor` : 'Tüm kayıtlar kontrol edildi'}>
          {!d.rows.length ? <EmptyState title="Bu dönemde vardiya veya çalışma kaydı yok" reason="Şube yöneticileri haftalık vardiyayı hazırlayıp gerçekleşen çalışmayı girdiğinde burada görünür." /> : (
            <div className="dj-table-wrap">
              <table className="dj-table">
                <thead><tr><th>Personel</th><th className="num">Planlanan</th><th className="num">Gerçekleşen (net)</th><th className="num">Teyit edilmedi</th><th className="num">Geç kalma</th><th className="num">Erken çıkış</th><th className="num">Devamsızlık</th><th className="num">İzin</th><th className="num">Hedef</th><th className="num">Hedef üstü</th></tr></thead>
                <tbody>
                  {d.rows.map((x) => (
                    <tr key={x.employeeId}>
                      <th scope="row"><strong>{x.name}</strong></th>
                      <td className="num">{dur(x.plannedMinutes)}</td>
                      <td className="num">{dur(x.workedMinutes)}</td>
                      <td className="num">{x.unconfirmed ? <StatusBadge tone="warning">{x.unconfirmed} gün</StatusBadge> : '0'}</td>
                      <td className="num">{x.lateCount ? `${x.lateCount} kez · ${x.lateMinutes} dk` : '0'}</td>
                      <td className="num">{x.earlyCount || '0'}</td>
                      <td className="num">{x.absentDays ? <StatusBadge tone="critical">{x.absentDays} gün</StatusBadge> : '0'}</td>
                      <td className="num">{x.leaveDays}</td>
                      <td className="num">{dur(x.target)}</td>
                      <td className="num">{x.overTarget ? dur(x.overTarget) : '—'}</td>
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
