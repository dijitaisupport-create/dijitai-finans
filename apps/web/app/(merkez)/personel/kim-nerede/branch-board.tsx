'use client';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Loading, StatusBadge, type Tone } from '@/components/ui';
import { AlertList, NeedsNow, TeamCounters, type Overview } from '../../../sube/team-center';

/**
 * Paket 09.32 §8: Merkez şube takibi. Tüm şubelerde planlanan ve gerçekleşen personel, eksik personel, açık kritik
 * sorumluluklar, tamamlanmamış görevler, bekleyen izinler ve vardiya hazırlığı tek tabloda. Satır ayrıntıyı açar.
 * Maaş, SGK ve banka bilgisi yoktur.
 */
interface BoardRow { branchId: string; branchName: string; planned: number; actual: number; working: number; late: number; absent: number; onLeave: number; missingNow: number; plannedShortages: number; openResponsibilities: number; openTasks: number; pendingLeave: number; weekStatus: string; tomorrow: string; alerts: number; highAlerts: number }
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

export function BranchBoard({ tarih }: { tarih: string }) {
  const r = useApi<Board>(`/personel/sube-takip${tarih ? `?tarih=${tarih}` : ''}`);
  const [open, setOpen] = useState<BoardRow | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading label="Şube takibi yükleniyor…" />;
  const d = r.data;
  return (
    <Card title="Şube takip" subtitle={`${date(d.date)}${d.time ? ` · saat ${d.time}` : ''} · Planlanan ve gerçekleşen ayrı. Şubeye tıklayınca ayrıntı açılır.`}>
      {!d.branches.length ? <EmptyState title="Kapsamınızda personeli olan şube yok" reason="Personel kartlarında ana şube tanımlandığında burada görünür." /> : (
        <>
          <ul className="dj-board-cards" aria-label="Şube takip özetleri">
            {d.branches.map((b) => (
              <li key={b.branchId}>
                <button type="button" className="dj-board-card" onClick={() => setOpen(b)} aria-label={`${b.branchName} ayrıntısını aç`}>
                  <span className="dj-kn-title"><strong>{b.branchName}</strong><AlertBadge b={b} /></span>
                  <span className="dj-kn-stats">
                    <span><b>{b.planned}</b> çalışması gereken</span>
                    <span><b>{b.actual}</b> gerçekleşen</span>
                    <span><b>{b.missingNow}</b> eksik (şu an)</span>
                    <span><b>{b.openResponsibilities}</b> açık sorumluluk</span>
                    <span><b>{b.openTasks}</b> açık görev</span>
                    <span><b>{b.pendingLeave}</b> izin talebi</span>
                  </span>
                  <span><Readiness b={b} /></span>
                </button>
              </li>
            ))}
          </ul>
          <div className="dj-table-wrap dj-board-table">
            <table className="dj-table dj-table-compact">
              <caption className="sr-only">Şube takip tablosu</caption>
              <thead><tr><th>Şube</th><th className="num">Çalışması gereken</th><th className="num">Gerçekleşen</th><th className="num">Geç / gelmedi</th><th className="num">İzinli</th><th className="num">Eksik (şu an)</th><th className="num">Açık sorumluluk</th><th className="num">Açık görev</th><th className="num">İzin talebi</th><th>Vardiya</th></tr></thead>
              <tbody>
                {d.branches.map((b) => (
                  <tr key={b.branchId}>
                    <th scope="row"><button type="button" className="dj-linklike" onClick={() => setOpen(b)}><strong>{b.branchName}</strong></button><div><AlertBadge b={b} /></div></th>
                    <td className="num">{b.planned}</td>
                    <td className="num">{b.actual}</td>
                    <td className="num">{b.late} / {b.absent}</td>
                    <td className="num">{b.onLeave}</td>
                    <td className="num">{b.missingNow ? <strong>{b.missingNow}</strong> : 0}{b.plannedShortages ? <div className="dj-small muted">{b.plannedShortages} planda eksik</div> : null}</td>
                    <td className="num">{b.openResponsibilities}</td>
                    <td className="num">{b.openTasks}</td>
                    <td className="num">{b.pendingLeave}</td>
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

interface LeaveRow { id: string; employeeName: string; branchName: string; kindLabel: string; from: string; to: string; note: string | null; status: string; statusLabel: string; canDecide: boolean }
interface ReportRow { id: string; branchName: string; date: string; target: string; count: number; start: string | null; end: string | null; note: string | null; status: string }

/** Merkez kuyrukları: şubelerden gelen izin talepleri ve eksik personel bildirimleri. Karar mevcut onay kuralıyla verilir. */
export function CenterQueues() {
  const leaves = useApi<{ items: LeaveRow[] }>('/personel/izin-talepleri?durum=PENDING');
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
  const l = leaves.data?.items ?? [];
  const rp = reports.data?.items ?? [];
  if (!l.length && !rp.length && !msg) return null;
  return (
    <div className="dj-team-pair">
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title={`Bekleyen izin talepleri (${l.length})`} subtitle="Onaylanan izin vardiya programına işlenir. Kendi talebinize karar veremezsiniz.">
        {l.length ? (
          <ul className="dj-task-list">
            {l.map((x) => (
              <li key={x.id}>
                <span><strong>{x.employeeName}</strong> · {x.kindLabel}<br /><span className="dj-small muted">{x.branchName} · {date(x.from)}{x.to !== x.from ? ` – ${date(x.to)}` : ''}</span></span>
                {x.canDecide ? <span className="dj-mgr-act"><Button size="sm" variant="primary" onClick={() => void run(() => api(`/personel/izin-talepleri/${x.id}/karar`, { method: 'POST', json: { approve: true } }), `${x.employeeName}: izin onaylandı`)}>İzni onayla</Button><Button size="sm" onClick={() => void run(() => api(`/personel/izin-talepleri/${x.id}/karar`, { method: 'POST', json: { approve: false } }), `${x.employeeName}: izin reddedildi`)}>Reddet</Button></span> : <StatusBadge tone="neutral">{x.statusLabel}</StatusBadge>}
              </li>
            ))}
          </ul>
        ) : <p className="dj-small muted" style={{ margin: 0 }}>Bekleyen izin talebi yok.</p>}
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
    </div>
  );
}
