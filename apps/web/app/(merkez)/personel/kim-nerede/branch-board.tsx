'use client';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Loading, StatusBadge, type Tone } from '@/components/ui';
import { AlertList, BreakList, NeedsNow, TeamCounters, type Overview } from '../../../sube/team-center';

/**
 * Paket 09.32 §8: Merkez şube takibi. Tüm şubelerde planlanan ve gerçekleşen personel, eksik personel, açık kritik
 * sorumluluklar, tamamlanmamış görevler, bekleyen izinler ve vardiya hazırlığı tek tabloda. Satır ayrıntıyı açar.
 * Maaş, SGK ve banka bilgisi yoktur.
 */
interface BoardRow { branchId: string; branchName: string; planned: number; actual: number; working: number; late: number; absent: number; onLeave: number; missingNow: number; plannedShortages: number; openResponsibilities: number; openTasks: number; pendingLeave: number; weekStatus: string; tomorrow: string; alerts: number; highAlerts: number; onBreak: number; visiting: number; away: number; needsDefined: boolean; needNow: number; actualNow: number; criticalOpen: string[] }
interface Board { date: string; today: string; time: string | null; branches: BoardRow[] }

const WEEK_LABEL: Record<string, { label: string; tone: Tone }> = { PUBLISHED: { label: 'Yayımlandı', tone: 'good' }, DRAFT: { label: 'Taslak', tone: 'warning' }, NONE: { label: 'Hazır değil', tone: 'critical' } };
const TOMORROW_LABEL: Record<string, { label: string; tone: Tone }> = { PUBLISHED: { label: 'Yarın hazır', tone: 'good' }, DRAFT: { label: 'Yarın taslak', tone: 'warning' }, NONE: { label: 'Yarın hazır değil', tone: 'critical' } };
const tag = (m: Record<string, { label: string; tone: Tone }>, k: string) => m[k] ?? { label: k, tone: 'neutral' as Tone };
/** Tek rozet: önce bu haftanın, sonra yarının hazırlığı */
function Readiness({ b }: { b: BoardRow }) {
  if (b.weekStatus !== 'PUBLISHED') return <StatusBadge tone={tag(WEEK_LABEL, b.weekStatus).tone}>Bu hafta {tag(WEEK_LABEL, b.weekStatus).label.toLocaleLowerCase('tr-TR')}</StatusBadge>;
  if (b.tomorrow !== 'PUBLISHED') return <StatusBadge tone={tag(TOMORROW_LABEL, b.tomorrow).tone}>{tag(TOMORROW_LABEL, b.tomorrow).label}</StatusBadge>;
  return <StatusBadge tone="good">Hazır</StatusBadge>;
}
function AlertBadge({ b }: { b: BoardRow }) {
  return b.highAlerts ? <StatusBadge tone="critical">{b.alerts} uyarı</StatusBadge> : b.alerts ? <StatusBadge tone="warning">{b.alerts} uyarı</StatusBadge> : <StatusBadge tone="good">Uyarı yok</StatusBadge>;
}

type SortKey = 'name' | 'alerts' | 'missing' | 'fill' | 'leave';
const SORTS: { value: SortKey; label: string }[] = [{ value: 'alerts', label: 'Önce kritik uyarı' }, { value: 'missing', label: 'Önce eksik personel' }, { value: 'fill', label: 'Doluluk oranı (düşükten)' }, { value: 'leave', label: 'Önce bekleyen izin' }, { value: 'name', label: 'Şube adı' }];
const fill = (b: BoardRow) => (b.planned ? b.actual / b.planned : 1);
const sorter: Record<SortKey, (a: BoardRow, b: BoardRow) => number> = {
  name: (a, b) => a.branchName.localeCompare(b.branchName, 'tr'),
  alerts: (a, b) => b.highAlerts - a.highAlerts || b.alerts - a.alerts || a.branchName.localeCompare(b.branchName, 'tr'),
  missing: (a, b) => b.missingNow - a.missingNow || b.plannedShortages - a.plannedShortages || a.branchName.localeCompare(b.branchName, 'tr'),
  fill: (a, b) => fill(a) - fill(b) || a.branchName.localeCompare(b.branchName, 'tr'),
  leave: (a, b) => b.pendingLeave - a.pendingLeave || a.branchName.localeCompare(b.branchName, 'tr'),
};

export function BranchBoard({ tarih }: { tarih: string }) {
  const r = useApi<Board>(`/personel/sube-takip${tarih ? `?tarih=${tarih}` : ''}`);
  const [open, setOpen] = useState<BoardRow | null>(null);
  const [sort, setSort] = useState<SortKey>('alerts');
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading label="Şube takibi yükleniyor…" />;
  const d = { ...r.data, branches: [...r.data.branches].sort(sorter[sort]) };
  const tot = d.branches.reduce((a, b) => ({ planned: a.planned + b.planned, actual: a.actual + b.actual, working: a.working + b.working, onBreak: a.onBreak + b.onBreak, late: a.late + b.late, missing: a.missing + b.missingNow, leave: a.leave + b.pendingLeave, temp: a.temp + b.visiting }), { planned: 0, actual: 0, working: 0, onBreak: 0, late: 0, missing: 0, leave: 0, temp: 0 });
  return (
    <Card title="Şube takip" subtitle={`${date(d.date)}${d.time ? ` · saat ${d.time}` : ''} · Planlanan ve gerçekleşen ayrı. Şubeye tıklayınca ayrıntı açılır.`}>
      {!d.branches.length ? <EmptyState title="Kapsamınızda personeli olan şube yok" reason="Personel kartlarında ana şube tanımlandığında burada görünür." /> : (
        <>
          <p className="dj-small" style={{ margin: 0 }} data-testid="sube-takip-toplam">
            Tüm şubeler: <b>{tot.planned}</b> planlanan · <b>{tot.actual}</b> gerçekleşen · <b>{tot.working}</b> aktif (<b>{tot.onBreak}</b> molada) · <b>{tot.late}</b> geç · <b>{tot.missing}</b> eksik · <b>{tot.leave}</b> izin talebi · <b>{tot.temp}</b> geçici görevli
          </p>
          <label className="dj-inline-field">
            <span className="dj-small">Karşılaştırma sırası</span>{' '}
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Şubeleri sırala">{SORTS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
          </label>
          <ul className="dj-board-cards" aria-label="Şube takip özetleri">
            {d.branches.map((b) => (
              <li key={b.branchId}>
                <button type="button" className="dj-board-card" onClick={() => setOpen(b)} aria-label={`${b.branchName} ayrıntısını aç`}>
                  <span className="dj-kn-title"><strong>{b.branchName}</strong><AlertBadge b={b} /></span>
                  <span className="dj-kn-stats">
                    <span><b>{b.planned}</b> çalışması gereken</span>
                    <span><b>{b.actual}</b> gerçekleşen</span>
                    <span><b>{b.working}</b> aktif · <b>{b.onBreak}</b> molada</span>
                    <span><b>{b.missingNow}</b> eksik (şu an)</span>
                    <span><b>{b.openResponsibilities}</b> açık sorumluluk</span>
                    <span><b>{b.openTasks}</b> açık görev</span>
                    <span><b>{b.pendingLeave}</b> izin talebi</span>
                    {b.visiting || b.away ? <span><b>{b.visiting}</b> gelen · <b>{b.away}</b> giden geçici</span> : null}
                  </span>
                  <span><Readiness b={b} /></span>
                </button>
              </li>
            ))}
          </ul>
          <div className="dj-table-wrap dj-board-table">
            <table className="dj-table dj-table-compact">
              <caption className="sr-only">Şube takip tablosu</caption>
              <thead><tr><th>Şube</th><th className="num">Çalışması gereken</th><th className="num">Gerçekleşen</th><th className="num">Aktif / molada</th><th className="num">Geç / gelmedi</th><th className="num">İzinli</th><th className="num">İhtiyaç (şu an)</th><th className="num">Eksik (şu an)</th><th className="num">Kritik sorumlu eksik</th><th className="num">Açık görev</th><th className="num">İzin talebi</th><th className="num">Geçici gelen / giden</th><th>Vardiya</th></tr></thead>
              <tbody>
                {d.branches.map((b) => (
                  <tr key={b.branchId}>
                    <th scope="row"><button type="button" className="dj-linklike" onClick={() => setOpen(b)}><strong>{b.branchName}</strong></button><div><AlertBadge b={b} /></div></th>
                    <td className="num">{b.planned}</td>
                    <td className="num">{b.actual}</td>
                    <td className="num">{b.working} / {b.onBreak}</td>
                    <td className="num">{b.late} / {b.absent}</td>
                    <td className="num">{b.onLeave}</td>
                    <td className="num">{b.needsDefined ? `${b.actualNow}/${b.needNow}` : <span className="dj-small muted">Tanımsız</span>}</td>
                    <td className="num">{b.missingNow ? <strong>{b.missingNow}</strong> : 0}{b.plannedShortages ? <div className="dj-small muted">{b.plannedShortages} planda eksik</div> : null}</td>
                    <td className="num">{b.openResponsibilities}</td>
                    <td className="num">{b.openTasks}</td>
                    <td className="num">{b.pendingLeave}</td>
                    <td className="num">{b.visiting} / {b.away}</td>
                    <td><Readiness b={b} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <BranchDetail row={open} tarih={tarih} onClose={() => setOpen(null)} />
    </Card>
  );
}

function BranchDetail({ row, tarih, onClose }: { row: BoardRow | null; tarih: string; onClose: () => void }) {
  const r = useApi<Overview>(row ? `/personel/sube-takip/${row.branchId}${tarih ? `?tarih=${tarih}` : ''}` : null);
  const o = r.data && row && r.data.branchName === row.branchName ? r.data : null;
  return (
    <Dialog open={!!row} onClose={onClose} title={row ? `${row.branchName} · operasyon` : 'Şube'}>
      <ErrorState error={r.error} onRetry={r.reload} />
      {!o && !r.error ? <Loading /> : null}
      {o ? (
        <div className="stack">
          <TeamCounters c={o.counters} />
          <NeedsNow o={o} />
          <section aria-label="Molada olanlar"><h3 className="dj-h3">Şu an molada</h3><BreakList o={o} /></section>
          <section aria-label="Dikkat edilmesi gerekenler"><h3 className="dj-h3">Dikkat edilmesi gerekenler</h3><AlertList alerts={o.alerts} limit={8} /></section>
          <section aria-label="Sorumluluk dağılımı">
            <h3 className="dj-h3">Sorumluluk dağılımı</h3>
            {o.criticalOpen.length ? <p className="dj-small" style={{ margin: 0 }}><StatusBadge tone="critical">Sorumlu yok</StatusBadge> {o.criticalOpen.join(', ')}</p> : null}
            {o.responsibilities.length ? <ul className="dj-task-list">{o.responsibilities.map((x) => <li key={x.id}><span>{x.name}{x.shiftGroupLabel ? <span className="dj-small muted"> · {x.shiftGroupLabel}</span> : null}</span><span>{x.employeeName}</span></li>)}</ul> : <p className="dj-small muted" style={{ margin: 0 }}>Atanmış sorumluluk yok.</p>}
          </section>
          <section aria-label="Vardiya grupları">
            <h3 className="dj-h3">Vardiya grupları</h3>
            {o.groups.length ? (
              <ul className="dj-task-list">
                {o.groups.map((g) => <li key={g.group}><span><strong>{g.label}</strong> <span className="dj-small muted">{g.shifts.join(' · ')}</span></span><span className="dj-small">{g.people.map((p) => `${p.name} (${p.statusLabel})`).join(', ')}</span></li>)}
              </ul>
            ) : <p className="dj-small muted" style={{ margin: 0 }}>Bu gün çalışma vardiyası yok.</p>}
          </section>
          <p className="dj-small muted" style={{ margin: 0 }}>Görevler {o.tasks.enabled ? `${o.tasks.done}/${o.tasks.total} tamamlandı` : 'bu şubede kapalı'} · {o.pending.leaveRequests} izin talebi · {o.pending.corrections} mesai düzeltme talebi · {o.pending.deliveries} teslimat bekliyor</p>
        </div>
      ) : null}
    </Dialog>
  );
}

interface LeaveRow { id: string; employeeName: string; branchName: string; kindLabel: string; from: string; to: string; hours: string | null; note: string | null; noteHidden?: boolean; hasAttachment?: boolean; attachmentVisible?: boolean; status: string; statusLabel: string; canDecide: boolean }
interface Conflict { records: { date: string }[]; shifts: { id: string; date: string; start: string | null; end: string | null; branchName: string; branchId?: string }[] }
interface ReportRow { id: string; branchName: string; date: string; target: string; count: number; start: string | null; end: string | null; note: string | null; status: string }

/** Merkez kuyrukları: şubelerden gelen izin talepleri ve eksik personel bildirimleri. Karar mevcut onay kuralıyla verilir. */
export function CenterQueues() {
  const leaves = useApi<{ items: LeaveRow[] }>('/personel/izin-talepleri?durum=OPEN');
  const reports = useApi<{ items: ReportRow[] }>('/personel/eksik-personel?durum=OPEN');
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg({ tone: 'good', text: ok });
      void leaves.reload();
      void reports.reload();
    } catch (e) {
      setMsg({ tone: 'critical', text: e instanceof ApiError ? e.message : 'İşlem tamamlanamadı. Tekrar deneyin.' });
    }
  };
  const [conflict, setConflict] = useState<{ leave: LeaveRow; data: Conflict } | null>(null);
  const approve = async (x: LeaveRow, resolve?: 'REPLACE_SHIFTS') => {
    try {
      await api(`/personel/izin-talepleri/${x.id}/karar`, { method: 'POST', json: { approve: true, ...(resolve ? { resolve } : {}) } });
      setConflict(null);
      setMsg({ tone: 'good', text: `${x.employeeName}: izin onaylandı` });
      void leaves.reload();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'LEAVE_SHIFT_CONFLICT') {
        try {
          setConflict({ leave: x, data: await api<Conflict>(`/personel/izin-talepleri/${x.id}/cakisma`) });
        } catch (e2) {
          setMsg({ tone: 'critical', text: e2 instanceof ApiError ? e2.message : 'İşlem tamamlanamadı. Tekrar deneyin.' });
        }
      } else setMsg({ tone: 'critical', text: e instanceof ApiError ? e.message : 'İşlem tamamlanamadı. Tekrar deneyin.' });
    }
  };
  const l = leaves.data?.items ?? [];
  const rp = reports.data?.items ?? [];
  if (!l.length && !rp.length && !msg) return null;
  return (
    <div className="dj-team-pair">
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title={`Karar bekleyen izin talepleri (${l.length})`} subtitle="Onaylanan izin vardiya programına işlenir; çakışan vardiya sessizce silinmez. Kendi talebinize karar veremezsiniz.">
        {l.length ? (
          <ul className="dj-task-list" data-testid="merkez-izin">
            {l.map((x) => (
              <li key={x.id}>
                <span>
                  <strong>{x.employeeName}</strong> · {x.kindLabel} <StatusBadge tone={x.status === 'IN_REVIEW' ? 'info' : 'warning'}>{x.statusLabel}</StatusBadge>
                  <br />
                  <span className="dj-small muted">{x.branchName} · {date(x.from)}{x.to !== x.from ? ` – ${date(x.to)}` : ''}{x.hours ? ` · ${x.hours}` : ''}{x.note ? ` · ${x.note}` : ''}{x.noteHidden ? ' · Açıklama gizli' : ''}</span>
                  {x.attachmentVisible ? <><br /><a className="dj-small" href={`/api/personel/izin-talepleri/${x.id}/belge`} target="_blank" rel="noopener noreferrer">Belgeyi aç</a></> : x.hasAttachment ? <><br /><span className="dj-small muted">Belge var (yalnız yetkili görür)</span></> : null}
                </span>
                {x.canDecide ? (
                  <span className="dj-mgr-act">
                    <Button size="sm" variant="primary" onClick={() => void approve(x)}>İzni onayla</Button>
                    <Button size="sm" onClick={() => void run(() => api(`/personel/izin-talepleri/${x.id}/karar`, { method: 'POST', json: { approve: false } }), `${x.employeeName}: izin reddedildi`)}>Reddet</Button>
                    {x.status === 'PENDING' ? <Button size="sm" variant="ghost" onClick={() => void run(() => api(`/personel/izin-talepleri/${x.id}/incele`, { method: 'POST' }), `${x.employeeName}: talep incelemeye alındı`)}>İncelemeye al</Button> : null}
                  </span>
                ) : <StatusBadge tone="neutral">Karar yetkisi yok</StatusBadge>}
              </li>
            ))}
          </ul>
        ) : <p className="dj-small muted" style={{ margin: 0 }}>Karar bekleyen izin talebi yok.</p>}
      </Card>
      <Card title={`Eksik personel bildirimleri (${rp.length})`} subtitle="Şube yöneticisinin bildirdiği eksikler. Kapatmak vardiya veya maaş kaydı oluşturmaz.">
        {rp.length ? (
          <ul className="dj-task-list">
            {rp.map((x) => (
              <li key={x.id}>
                <span><strong>{x.branchName}</strong> · {x.target} · {x.count} kişi<br /><span className="dj-small muted">{date(x.date)}{x.start ? ` · ${x.start}–${x.end ?? ''}` : ''}{x.note ? ` · ${x.note}` : ''}</span></span>
                <Button size="sm" onClick={() => void run(() => api(`/personel/eksik-personel/${x.id}/kapat`, { method: 'POST', json: {} }), 'Bildirim çözüldü olarak kapatıldı')}>Çözüldü olarak kapat</Button>
              </li>
            ))}
          </ul>
        ) : <p className="dj-small muted" style={{ margin: 0 }}>Açık bildirim yok.</p>}
      </Card>
      <Dialog open={!!conflict} onClose={() => setConflict(null)} title="İzin ile vardiya çakışıyor">
        {conflict ? (
          <div className="stack">
            <p style={{ margin: 0 }}>{conflict.leave.employeeName} için izin günlerinde çalışma vardiyası var:</p>
            <ul className="dj-task-list">{conflict.data.shifts.map((s) => <li key={s.id}><span>{date(s.date)}</span><span className="dj-small">{s.start}–{s.end} · {s.branchName}</span></li>)}</ul>
            <p className="dj-small muted" style={{ margin: 0 }}>Onaylarsanız bu vardiyalar izin satırına çevrilir ve kişiye tek bildirim gider. O güne mesai kaydı varsa onay verilemez.</p>
            <div className="row">
              <Button variant="primary" onClick={() => void approve(conflict.leave, 'REPLACE_SHIFTS')} disabled={conflict.data.records.length > 0}>Vardiyaları izne çevir ve onayla</Button>
              <Button onClick={() => setConflict(null)}>Vazgeç</Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
