'use client';
import { useState } from 'react';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Card, EmptyState, ErrorState, Field, Loading, PageHeader, SelectOptions, StatusBadge, type Tone } from '@/components/ui';
import { useMeta } from '@/components/shell/meta';

type Status = 'PLANNED_NOW' | 'PLANNED_LATER' | 'PLANNED_DONE' | 'NOT_PLANNED' | 'LEAVE';
interface PersonRow { id: string; name: string; jobRole: string | null; department: string | null; homeBranchId: string | null; homeBranch: string | null; workBranch: string | null; temporary: boolean; status: Status; statusLabel: string; shifts: { start: string; end: string; branch: string }[]; confirmation: string | null; confirmationLabel: string | null; week: { minutes: number; target: number | null; overTarget: number | null; leaveDays: number } }
interface BranchRow { branchId: string; branch: string; headcount: number; plannedToday: number; plannedNow: number | null; confirmed: number; unconfirmed: number; onLeave: number; notPlanned: number; fromOtherBranches: number; atOtherBranches: number; weekStatus: 'PUBLISHED' | 'DRAFT' | 'NONE'; weekStatusLabel: string; understaffed: boolean; openNow: boolean | null }
interface Resp { date: string; time: string | null; weekStart: string; people: PersonRow[]; byBranch: BranchRow[]; totals: { people: number; plannedNow: number; unconfirmed: number; onLeave: number; temporary: number; notPrepared: number } }
interface Roles { items: { id: string; name: string; active: boolean }[]; departments: string[] }

const STATUS_TONE: Record<Status, Tone> = { PLANNED_NOW: 'info', PLANNED_LATER: 'neutral', PLANNED_DONE: 'neutral', NOT_PLANNED: 'warning', LEAVE: 'neutral' };
const dur = (m: number | null) => (m == null ? '—' : `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`);

/** Paket 09.11: Merkez › Personel › Kim Nerede. Planlanan çalışma ile teyit edilen çalışma ayrı gösterilir. Maaş yok. */
export default function WhoIsWherePage() {
  const meta = useMeta();
  const roles = useApi<Roles>('/personel/gorevler');
  const [f, setF] = useState({ tarih: '', saat: '', businessId: '', branchId: '', jobRoleId: '', department: '', durum: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
  const r = useApi<Resp>(`/personel/kim-nerede${qs.size ? `?${qs}` : ''}`);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const d = r.data;
  return (
    <>
      <PageHeader title="Kim Nerede" description="Hangi şubede kim çalışıyor, kim izinli, kimin işe başladığı teyit edildi ve hangi şubenin vardiyası henüz hazır değil. Vardiya saatinin başlaması fiilen çalışıldığı anlamına gelmez." />
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Tarih">{(id) => <input id={id} type="date" value={f.tarih} onChange={(e) => set('tarih')(e.target.value)} />}</Field>
        <Field label="Saat" hint="Boşsa bugün için şu an">{(id) => <input id={id} type="time" value={f.saat} onChange={(e) => set('saat')(e.target.value)} />}</Field>
        <Field label="Şirket">{(id) => <select id={id} value={f.businessId} onChange={(e) => set('businessId')(e.target.value)}><SelectOptions items={meta.businesses.map((b) => ({ id: b.id, name: b.shortName }))} placeholder="Tümü" /></select>}</Field>
        <Field label="Şube">{(id) => <select id={id} value={f.branchId} onChange={(e) => set('branchId')(e.target.value)}><SelectOptions items={meta.branches.filter((b) => !f.businessId || b.businessId === f.businessId)} placeholder="Tümü" /></select>}</Field>
        <Field label="Görev">{(id) => <select id={id} value={f.jobRoleId} onChange={(e) => set('jobRoleId')(e.target.value)}><SelectOptions items={roles.data?.items ?? []} placeholder="Tümü" /></select>}</Field>
        <Field label="Departman">{(id) => <select id={id} value={f.department} onChange={(e) => set('department')(e.target.value)}><SelectOptions items={(roles.data?.departments ?? []).map((x) => ({ id: x, name: x }))} placeholder="Tümü" /></select>}</Field>
        <Field label="Çalışma durumu">{(id) => (
          <select id={id} value={f.durum} onChange={(e) => set('durum')(e.target.value)}>
            <option value="">Tümü</option>
            <option value="PLANNED_NOW">Şu an planlı</option>
            <option value="UNCONFIRMED">Teyit edilmedi</option>
            <option value="LEAVE">İzinli</option>
            <option value="NOT_PLANNED">Planlanmadı</option>
            <option value="TEMPORARY">Başka şubede görevli</option>
          </select>
        )}</Field>
      </form>
      <ErrorState error={r.error} onRetry={r.reload} />
      {!d && !r.error ? <Loading /> : null}
      {d ? (
        <div className="stack">
          <p className="muted" style={{ margin: 0 }}>{date(d.date)}{d.time ? ` · saat ${d.time}` : ' · tüm gün'} · {d.totals.people} personel · {d.totals.plannedNow} şu an planlı · {d.totals.unconfirmed} teyit edilmedi · {d.totals.onLeave} izinli · {d.totals.temporary} başka şubede</p>
          {d.totals.notPrepared ? <Alert tone="warning" title={`${d.totals.notPrepared} şubenin bu haftaki vardiyası yayımlanmadı`}>Şube yöneticisi programı hazırlayıp yayımlayana kadar personel vardiyasını göremez.</Alert> : null}
          <Card title="Şubelere göre">
            {!d.byBranch.length ? <EmptyState title="Kapsamınızda şube yok" reason="Şube kapsamını Kullanıcılar ekranından merkez yöneticisi verir." /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Şube</th><th className="num">Personel</th><th className="num">Bugün planlı</th>{d.time ? <th className="num">Şu an</th> : null}<th className="num">Teyit edildi / edilmedi</th><th className="num">İzinli</th><th className="num">Planlanmadı</th><th className="num">Gelen / giden geçici</th><th>Bu haftanın vardiyası</th><th>Durum</th></tr></thead>
                  <tbody>
                    {d.byBranch.map((b) => (
                      <tr key={b.branchId} data-clickable="true" onClick={() => set('branchId')(f.branchId === b.branchId ? '' : b.branchId)}>
                        <th scope="row" style={{ minWidth: 150 }}><strong>{b.branch}</strong></th>
                        <td className="num">{b.headcount}</td>
                        <td className="num">{b.plannedToday}</td>
                        {d.time ? <td className="num">{b.plannedNow}</td> : null}
                        <td className="num">{b.confirmed} / {b.unconfirmed ? <strong>{b.unconfirmed}</strong> : 0}</td>
                        <td className="num">{b.onLeave}</td>
                        <td className="num">{b.notPlanned}</td>
                        <td className="num">{b.fromOtherBranches} / {b.atOtherBranches}</td>
                        <td><StatusBadge tone={b.weekStatus === 'PUBLISHED' ? 'good' : b.weekStatus === 'DRAFT' ? 'warning' : 'critical'}>{b.weekStatusLabel}</StatusBadge></td>
                        <td>{b.understaffed ? <StatusBadge tone="critical">{b.openNow && !b.plannedNow ? 'Şu an kimse planlı değil' : 'Bugün planlı yok'}</StatusBadge> : <StatusBadge tone="good">Planlı</StatusBadge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="dj-small muted" style={{ margin: '8px 0 0' }}>Şube için asgari kadro tanımı yoktur; “eksik” yalnız hiç planlı personel olmadığında gösterilir. Satıra tıklayınca liste o şubeye süzülür.</p>
          </Card>
          <Card title="Personel">
            {!d.people.length ? <EmptyState title="Filtreye uyan personel yok" reason="Filtreleri değiştirin veya tarihi seçin." /> : (
              <div className="dj-table-wrap">
                <table className="dj-table">
                  <thead><tr><th>Personel</th><th>Ana şube</th><th>Çalıştığı yer</th><th>Plan</th><th>Planlanan durum</th><th>Gerçekleşen</th><th className="num">Bu hafta</th></tr></thead>
                  <tbody>
                    {d.people.map((p) => (
                      <tr key={p.id}>
                        <th scope="row" style={{ minWidth: 160 }}><strong>{p.name}</strong><div className="dj-small muted">{[p.jobRole, p.department].filter(Boolean).join(' · ') || '—'}</div></th>
                        <td>{p.homeBranch ?? 'Merkez'}</td>
                        <td>{p.workBranch ?? '—'}{p.temporary ? <> <StatusBadge tone="info">Geçici</StatusBadge></> : null}</td>
                        <td>{p.shifts.length ? p.shifts.map((s) => `${s.start}–${s.end}`).join(', ') : '—'}</td>
                        <td><StatusBadge tone={STATUS_TONE[p.status]}>{p.statusLabel}</StatusBadge></td>
                        <td>{p.confirmationLabel ? <StatusBadge tone={p.confirmation === 'UNCONFIRMED' ? 'warning' : p.confirmation === 'ABSENT' ? 'critical' : 'good'}>{p.confirmationLabel}</StatusBadge> : <span className="muted">—</span>}</td>
                        <td className="num">{dur(p.week.minutes)}{p.week.target ? <div className="dj-small muted">hedef {dur(p.week.target)}</div> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
