'use client';
import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Segmented, SelectOptions, StatusBadge, type Tone } from '@/components/ui';
import type { StaffView } from './staff';

/**
 * Paket 09.32: Şube yöneticisi ekip merkezi. Ana ekranda yalnız sayılar, dikkat isteyenler ve hızlı işlemler; ayrıntı
 * ihtiyaç hâlinde açılır. Maaş, SGK, banka ve iletişim bilgisi gösterilmez. Unvan ve sorumluluk sistem yetkisi vermez.
 */

type Presence = 'NOT_PLANNED' | 'WEEKLY_OFF' | 'ON_LEAVE' | 'SICK' | 'NOT_STARTED' | 'LATE' | 'WORKING' | 'ON_BREAK' | 'DONE' | 'ABSENT' | 'UNPLANNED_WORKING' | 'AWAY';
interface PersonRow { id: string; name: string; title: string; jobRole: string | null; department: string | null; plannedStart: string | null; plannedEnd: string | null; actualStart: string | null; actualEnd: string | null; status: Presence; statusLabel: string; tone: string; late: boolean; lateMinutes: number | null; visitingFrom: string | null; awayAt?: string | null; group?: string | null }
interface Group { group: string; label: string; shifts: string[]; people: PersonRow[] }
interface TeamAlert { key: string; kind: string; severity: 'high' | 'medium'; title: string; detail: string; action: 'SCHEDULE' | 'RESPONSIBILITY' | 'TASKS' | 'DELIVERIES' | 'RECORDS' | 'NEEDS' | null }
interface NeedNow { targetKey: string; label: string; target: string; start: string; end: string; need: number; planned: number; actual: number; plannedGap: number; actualGap: number }
interface Assignment { id: string; employeeId: string; employeeName: string; name: string; kind: string; kindLabel: string; templateId: string | null; temporary: boolean; forDate: string | null; shiftGroup: string | null; shiftGroupLabel: string | null; critical: boolean }
export interface Overview {
  branchName?: string;
  date: string;
  today: string;
  time: string | null;
  graceMinutes: number;
  weekStatus: string;
  counters: { headcount: number; plannedToday: number; working: number; onBreak: number; late: number; absent: number; onLeave: number; sick: number; notStarted: number; done: number; away: number; visiting: number; unplannedWorking: number };
  groups: Group[];
  people: PersonRow[];
  needs: { defined: boolean; now: NeedNow[]; shortages: { targetKey: string; label: string; start: string; end: string; gap: number }[] };
  responsibilities: Assignment[];
  criticalOpen: string[];
  tasks: { enabled: boolean; total: number; done: number; open: number; problem: number };
  tomorrow: { date: string; ready: boolean; status: string };
  pending: { leaveRequests: number; corrections: number; deliveries: number; expenses: number; staffingReports: number };
  alerts: TeamAlert[];
}
export type TeamView = 'groups' | 'resp' | 'leaves';

const TONE: Record<string, Tone> = { success: 'good', warning: 'warning', danger: 'critical', info: 'info', neutral: 'neutral' };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'İşlem tamamlanamadı. Tekrar deneyin.');

/** Sayaç: sayı + metin (renk tek başına anlam taşımaz) */
function Count({ n, label, tone = 'neutral' }: { n: number; label: string; tone?: Tone }) {
  return (
    <li className="dj-count" data-tone={n ? tone : 'neutral'}>
      <strong>{n}</strong>
      <span>{label}</span>
    </li>
  );
}

export function TeamCounters({ c }: { c: Overview['counters'] }) {
  return (
    <>
      <p className="dj-small muted" style={{ margin: 0 }}>
        Toplam {c.headcount} personel · Bugün planlı {c.plannedToday} kişi
      </p>
      <ul className="dj-counts" aria-label="Bugünkü ekip durumu">
        <Count n={c.working} label="Mesaide" tone="good" />
        <Count n={c.onBreak} label="Molada (plana göre)" tone="info" />
        <Count n={c.late} label="Geç kalan" tone="warning" />
        <Count n={c.absent} label="Gelmedi" tone="critical" />
        <Count n={c.notStarted} label="Henüz başlamadı" />
        <Count n={c.done} label="Tamamladı" />
        <Count n={c.onLeave} label="İzinli" tone="info" />
        <Count n={c.sick} label="Raporlu" tone="info" />
        <Count n={c.away} label="Başka şubede" tone="info" />
        <Count n={c.visiting} label="Geçici gelen" tone="info" />
      </ul>
    </>
  );
}

export function NeedsNow({ o }: { o: Overview }) {
  if (!o.needs.defined) return <p className="dj-small muted" style={{ margin: 0 }}>Bu gün için departman veya görev ihtiyacı tanımlanmadı; eksik personel uyarısı üretilmez.</p>;
  if (!o.needs.now.length) return null;
  return (
    <div className="dj-table-wrap">
      <table className="dj-table dj-table-compact">
        <caption className="dj-sr">Şu anki personel ihtiyacı</caption>
        <thead>
          <tr><th scope="col">Bölüm (şu an)</th><th scope="col" className="num">Gereken</th><th scope="col" className="num">Planlanan</th><th scope="col" className="num">Gerçekleşen</th></tr>
        </thead>
        <tbody>
          {o.needs.now.map((n) => (
            <tr key={n.targetKey}>
              <th scope="row">{n.label}<br /><span className="dj-small muted">{n.target} · {n.start}–{n.end}</span></th>
              <td className="num">{n.need}</td>
              <td className="num">{n.planned}{n.plannedGap ? <span className="dj-small"> ({n.plannedGap} eksik)</span> : null}</td>
              <td className="num">{n.actual}{n.actualGap ? <span className="dj-small"> ({n.actualGap} eksik)</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ACTION_LABEL: Record<NonNullable<TeamAlert['action']>, string> = { SCHEDULE: 'Vardiyayı aç', RESPONSIBILITY: 'Sorumluluk ata', TASKS: 'Görevleri aç', DELIVERIES: 'Teslimatlar', RECORDS: 'Çalışmayı aç', NEEDS: 'İhtiyacı aç' };

export function AlertList({ alerts, onAction, onAck, limit = 4 }: { alerts: TeamAlert[]; onAction?: (a: TeamAlert) => void; onAck?: (a: TeamAlert) => void; limit?: number }) {
  const [all, setAll] = useState(false);
  if (!alerts.length) return <p className="dj-small muted" style={{ margin: 0 }}>Şu an dikkat isteyen bir durum yok.</p>;
  const list = all ? alerts : alerts.slice(0, limit);
  return (
    <>
      <ul className="dj-alert-list">
        {list.map((a) => (
          <li key={a.key} data-severity={a.severity}>
            <span>
              <StatusBadge tone={a.severity === 'high' ? 'critical' : 'warning'}>{a.severity === 'high' ? 'Önemli' : 'Dikkat'}</StatusBadge> <strong>{a.title}</strong>
              <br />
              <span className="dj-small muted">{a.detail}</span>
            </span>
            <span className="dj-mgr-act">
              {a.action && onAction ? <Button size="sm" onClick={() => onAction(a)}>{ACTION_LABEL[a.action]}</Button> : null}
              {onAck ? <Button size="sm" variant="ghost" onClick={() => onAck(a)} aria-label={`${a.title}: gördüm, bugün gizle`}>Gördüm</Button> : null}
            </span>
          </li>
        ))}
      </ul>
      {alerts.length > limit ? <button className="dj-linklike" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Daha az göster' : `Tümünü göster (${alerts.length})`}</button> : null}
    </>
  );
}

/** Şube yöneticisi ana ekranı: bugünkü ekip, dikkat edilmesi gerekenler, sorumluluklar, görevler, bekleyenler, hızlı işlemler */
export function TeamHome({ onOpen, onTeam, onDayEnd }: { onOpen: (v: StaffView) => void; onTeam: (v: TeamView) => void; onDayEnd?: () => void }) {
  const router = useRouter();
  const r = useApi<Overview>('/sube/ekip-merkezi');
  const sum = useApi<{ pending: { expenses: number; dayEnds: number; corrections: number }; missingDocs: number; dayEnd: { status: string; label: string }; work?: { requests: number } }>('/sube/yonetici-ozet');
  const [shortOpen, setShortOpen] = useState(false);
  const [note, setNote] = useState<{ tone: Tone; text: string } | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading label="Ekip durumu yükleniyor…" />;
  const o = r.data;
  const act = (a: TeamAlert) => {
    if (a.action === 'SCHEDULE' || a.action === 'NEEDS') onOpen('schedule');
    else if (a.action === 'RESPONSIBILITY') onTeam('resp');
    else if (a.action === 'TASKS') onOpen('tasks');
    else if (a.action === 'RECORDS') onOpen('records');
    else if (a.action === 'DELIVERIES') router.push('/sube/teslimat');
  };
  const ack = async (a: TeamAlert) => {
    try {
      await api('/sube/ekip-merkezi/uyari/gordum', { method: 'POST', json: { key: a.key, date: o.date } });
      r.reload();
    } catch (e) {
      setNote({ tone: 'critical', text: errText(e) });
    }
  };
  const s = sum.data;
  const fixedResp = o.responsibilities.filter((x) => x.critical || x.temporary).slice(0, 6);
  return (
    <div className="stack" id="ekip-merkezi">
      <Card title="Ekip merkezi" subtitle={`Bugünkü ekip · ${o.time ? `saat ${o.time}` : date(o.date)} · Planlanan ve gerçekleşen ayrı gösterilir`} actions={<Button size="sm" onClick={() => onTeam('groups')}>Vardiya grupları</Button>}>
        <TeamCounters c={o.counters} />
        <NeedsNow o={o} />
      </Card>
      {note ? <Alert tone={note.tone} title={note.text} action={<button className="dj-linklike" onClick={() => setNote(null)}>Kapat</button>} /> : null}
      <Card title="Dikkat edilmesi gerekenler">
        <AlertList alerts={o.alerts} onAction={act} onAck={(a) => void ack(a)} />
      </Card>
      <Card title="Sorumluluk dağılımı" subtitle="Bugün geçerli kritik ve günlük sorumluluklar. Sorumluluk sistem yetkisi vermez." actions={<Button size="sm" onClick={() => onTeam('resp')}>Sorumluluk ata</Button>}>
        {o.criticalOpen.length ? <p className="dj-small" style={{ margin: 0 }}><StatusBadge tone="critical">Sorumlu yok</StatusBadge> {o.criticalOpen.join(', ')}</p> : null}
        {fixedResp.length ? (
          <ul className="dj-task-list">
            {fixedResp.map((x) => <li key={x.id}><span>{x.name}{x.shiftGroupLabel ? <span className="dj-small muted"> · {x.shiftGroupLabel}</span> : null}</span><span>{x.employeeName} {x.temporary ? <StatusBadge tone="info">Bugün</StatusBadge> : null}</span></li>)}
          </ul>
        ) : !o.criticalOpen.length ? <p className="dj-small muted" style={{ margin: 0 }}>Bugün için atanmış sorumluluk yok.</p> : null}
      </Card>
      <div className="dj-team-pair">
        <Card title="Günlük görevler">
          {o.tasks.enabled ? (
            <p style={{ margin: 0 }}>{o.tasks.done}/{o.tasks.total} tamamlandı{o.tasks.problem ? <> · <StatusBadge tone="critical">{o.tasks.problem} sorun</StatusBadge></> : null}</p>
          ) : <p className="dj-small muted" style={{ margin: 0 }}>Günlük görevler bu şubede kapalı. Merkez açabilir.</p>}
          {o.tasks.enabled ? <Button size="sm" onClick={() => onOpen('tasks')}>Görevleri aç</Button> : null}
        </Card>
        <Card title="Bekleyen işlemler">
          <ul className="dj-pending">
            <li><button className="dj-linklike" onClick={() => onTeam('leaves')}>İzin talepleri</button> <StatusBadge tone={o.pending.leaveRequests ? 'warning' : 'neutral'}>{o.pending.leaveRequests}</StatusBadge></li>
            <li><button className="dj-linklike" onClick={() => onOpen('requests')}>Mesai düzeltme talepleri</button> <StatusBadge tone={o.pending.corrections ? 'warning' : 'neutral'}>{o.pending.corrections}</StatusBadge></li>
            <li><Link href="/sube/teslimat">Teslimatlar</Link> <StatusBadge tone={o.pending.deliveries ? 'warning' : 'neutral'}>{o.pending.deliveries}</StatusBadge></li>
            <li><span>Masraf (merkez kararı)</span> <StatusBadge tone="neutral">{s?.pending.expenses ?? o.pending.expenses}</StatusBadge></li>
            {s ? <li><span>Eksik belge</span> <StatusBadge tone={s.missingDocs ? 'warning' : 'neutral'}>{s.missingDocs}</StatusBadge></li> : null}
            {s ? <li><span>Bugünün gün sonu</span> {s.dayEnd.status === 'NONE' && onDayEnd ? <Button size="sm" onClick={onDayEnd}>Gün sonu gir</Button> : <StatusBadge tone={s.dayEnd.status === 'CORRECTION' ? 'critical' : s.dayEnd.status === 'NONE' ? 'neutral' : 'good'}>{s.dayEnd.label}</StatusBadge>}</li> : null}
            {o.pending.staffingReports ? <li><span>Merkeze bildirilen eksik personel</span> <StatusBadge tone="info">{o.pending.staffingReports}</StatusBadge></li> : null}
          </ul>
        </Card>
      </div>
      <Card title="Hızlı işlemler">
        <div className="dj-quick-grid">
          <Button onClick={() => onOpen('schedule')}>Vardiya değiştir</Button>
          <Button onClick={() => onOpen('schedule')} title="Haftalık vardiyada “Çalışacağı şube” ile başka şubeye görevlendirin">Personel görevlendir</Button>
          <Button onClick={() => onTeam('resp')}>Sorumluluk ata</Button>
          <Button onClick={() => onOpen('tasks')}>Görev oluştur</Button>
          <Button onClick={() => onTeam('leaves')}>İzin talebini değerlendir</Button>
          <Button onClick={() => onOpen('requests')}>Mesai düzeltme talebi oluştur</Button>
          <Button onClick={() => setShortOpen(true)}>Eksik personel bildir</Button>
          <Button onClick={() => onOpen('team')}>Zimmetleri düzenle</Button>
          <Link className="dj-btn" href="/sube/teslimat">Teslimatları kontrol et</Link>
          {onDayEnd ? <Button onClick={onDayEnd}>Gün sonu kontrolü</Button> : null}
        </div>
      </Card>
      <ShortageDialog open={shortOpen} today={o.today} onClose={() => setShortOpen(false)} onDone={() => { setShortOpen(false); setNote({ tone: 'good', text: 'Eksik personel merkeze bildirildi' }); r.reload(); }} />
    </div>
  );
}

function ShortageDialog({ open, today, onClose, onDone }: { open: boolean; today: string; onClose: () => void; onDone: () => void }) {
  const deps = useApi<{ items: { id: string; name: string; active: boolean }[] }>(open ? '/sube/ekip-merkezi/departmanlar' : null);
  const [f, setF] = useState({ date: today, departmentId: '', count: '1', start: '', end: '', note: '' });
  const sub = useSubmit(async () => api('/sube/ekip-merkezi/eksik-personel', { method: 'POST', json: { date: f.date, departmentId: f.departmentId || null, count: Number(f.count), start: f.start || null, end: f.end || null, note: f.note || null } }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if ((await sub.run()) !== undefined) onDone();
  };
  return (
    <Dialog open={open} onClose={onClose} title="Eksik personel bildir">
      <form className="stack" onSubmit={submit}>
        <p className="dj-small muted" style={{ margin: 0 }}>Bildirim merkeze gider. Vardiya, maaş veya finans kaydı oluşturmaz.</p>
        <Field label="Gün" required>{(id) => <input id={id} type="date" min={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required />}</Field>
        <Field label="Departman" optional>{(id) => <select id={id} value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><SelectOptions items={(deps.data?.items ?? []).filter((d) => d.active)} placeholder="Genel" /></select>}</Field>
        <Field label="Eksik kişi sayısı" required>{(id) => <input id={id} type="number" inputMode="numeric" min={1} max={20} value={f.count} onChange={(e) => setF({ ...f, count: e.target.value })} required />}</Field>
        <div className="dj-form-row">
          <Field label="Başlangıç" optional>{(id) => <input id={id} type="time" step={900} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />}</Field>
          <Field label="Bitiş" optional>{(id) => <input id={id} type="time" step={900} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />}</Field>
        </div>
        <Field label="Açıklama" optional>{(id) => <textarea id={id} maxLength={300} rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
        <ErrorState error={sub.error} />
        <div className="row"><Button type="submit" variant="primary" busy={sub.busy}>Bildirimi gönder</Button><Button type="button" onClick={onClose}>Vazgeç</Button></div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ Vardiya grupları (bugün / yarın / hafta / tarih)

export function GroupsView({ base = '/sube/ekip-merkezi', readOnly = false }: { base?: string; readOnly?: boolean }) {
  const [mode, setMode] = useState<'today' | 'tomorrow' | 'week' | 'date'>('today');
  const [picked, setPicked] = useState('');
  const head = useApi<Overview>(base);
  const today = head.data?.today ?? '';
  const day = mode === 'today' ? today : mode === 'tomorrow' ? (today ? addDays(today, 1) : '') : picked || today;
  const dayData = useApi<Overview>(mode !== 'week' && day && day !== today ? `${base}?tarih=${day}` : null);
  const week = useApi<{ weekStart: string; status: string; days: { date: string; groups: { group: string; label: string; people: { id: string; name: string; jobRole: string | null; start: string | null; end: string | null; visiting: boolean }[] }[] }[] }>(mode === 'week' && !readOnly ? `/sube/ekip-merkezi/hafta${picked ? `?tarih=${picked}` : ''}` : null);
  const [person, setPerson] = useState<string | null>(null);
  const o = mode === 'week' ? null : day === today ? head.data : dayData.data;
  return (
    <div className="stack">
      <Card title="Vardiya grupları" subtitle="Sabah, ara, akşam, gece ve özel vardiyalar. Grup adları ve saatleri şubenin vardiya şablonlarından gelir.">
        <div className="dj-seg-scroll">
          <Segmented label="Görünüm" value={mode} onChange={setMode} options={[{ value: 'today', label: 'Bugün' }, { value: 'tomorrow', label: 'Yarın' }, ...(readOnly ? [] : [{ value: 'week' as const, label: 'Haftalık' }]), { value: 'date', label: 'Tarih seç' }]} />
        </div>
        {mode === 'date' || mode === 'week' ? <Field label={mode === 'week' ? 'Haftanın bir günü' : 'Tarih'}>{(id) => <input id={id} type="date" value={picked} onChange={(e) => setPicked(e.target.value)} />}</Field> : null}
      </Card>
      <ErrorState error={head.error ?? dayData.error ?? week.error} />
      {mode === 'week' ? (
        week.data ? (
          <Card title={`Hafta ${date(week.data.weekStart)}`} subtitle={week.data.status === 'PUBLISHED' ? 'Yayımlandı' : week.data.status === 'DRAFT' ? 'Taslak' : 'Hazırlanmadı'}>
            {week.data.days.every((d) => !d.groups.length) ? <EmptyState title="Bu hafta vardiya yok" reason="Haftalık vardiyada program hazırlayıp yayımlayın." /> : (
              <ul className="dj-week-groups">
                {week.data.days.map((d) => (
                  <li key={d.date}>
                    <strong>{date(d.date)}</strong>
                    {d.groups.length ? d.groups.map((g) => <div key={g.group} className="dj-small"><span className="muted">{g.label} ({g.people.length}):</span> {g.people.map((p) => `${p.name} ${p.start}–${p.end}${p.visiting ? ' (geçici)' : ''}`).join(', ')}</div>) : <div className="dj-small muted">Vardiya yok</div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : <Loading />
      ) : o ? (
        <>
          <Card title={`${date(o.date)}${o.time ? ` · saat ${o.time}` : ''}`}>
            <TeamCounters c={o.counters} />
          </Card>
          {o.groups.length ? o.groups.map((g) => (
            <Card key={g.group} title={`${g.label} (${g.people.length})`} subtitle={g.shifts.join(' · ')}>
              <ul className="dj-people">
                {g.people.map((p) => (
                  <li key={p.id}>
                    <span>
                      {readOnly ? <strong>{p.name}</strong> : <button className="dj-linklike" onClick={() => setPerson(p.id)}><strong>{p.name}</strong></button>}
                      <br />
                      <span className="dj-small muted">{[p.jobRole ?? p.title, p.department].filter(Boolean).join(' · ')}{p.visitingFrom ? ` · ${p.visitingFrom} şubesinden geçici` : ''}</span>
                    </span>
                    <span className="dj-people-times">
                      <span className="dj-small">Plan {p.plannedStart ?? '—'}–{p.plannedEnd ?? '—'}</span>
                      <span className="dj-small">Giriş {p.actualStart ?? '—'}{p.actualEnd ? ` · Çıkış ${p.actualEnd}` : ''}</span>
                      <StatusBadge tone={TONE[p.tone] ?? 'neutral'}>{p.statusLabel}{p.late && p.status !== 'LATE' ? ' · geç' : ''}</StatusBadge>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )) : <EmptyState title="Bu gün çalışma vardiyası yok" reason="Haftalık vardiyadan program hazırlayın. İzinli ve raporlu personel aşağıda görünür." />}
          <OffList people={o.people} onOpen={readOnly ? undefined : setPerson} />
        </>
      ) : <Loading />}
      {!readOnly ? <PersonDialog id={person} date={day} onClose={() => setPerson(null)} /> : null}
    </div>
  );
}

function OffList({ people, onOpen }: { people: PersonRow[]; onOpen?: (id: string) => void }) {
  const off = people.filter((p) => ['ON_LEAVE', 'SICK', 'WEEKLY_OFF', 'AWAY', 'NOT_PLANNED'].includes(p.status));
  if (!off.length) return null;
  return (
    <Card title={`Çalışmayanlar ve başka şubedekiler (${off.length})`}>
      <ul className="dj-task-list">
        {off.map((p) => <li key={p.id}><span>{onOpen ? <button className="dj-linklike" onClick={() => onOpen(p.id)}>{p.name}</button> : p.name}</span><StatusBadge tone={TONE[p.tone] ?? 'neutral'}>{p.statusLabel}{p.awayAt ? ` · ${p.awayAt}` : ''}</StatusBadge></li>)}
      </ul>
    </Card>
  );
}

// ------------------------------------------------------------------ Personel detayı

interface PersonDetail { id: string; name: string; title: string; jobRole: string | null; department: string | null; homeBranch: string; visiting: boolean; weekStart: string; schedule: { date: string; shifts: { kind: string; kindLabel: string; start: string | null; end: string | null; branchName: string; elsewhere: boolean }[] }[]; records: { date: string; statusLabel: string; start: string | null; end: string | null; branchName: string }[]; leaveDays: { date: string; kindLabel: string }[]; leaveRequests: { id: string; kindLabel: string; from: string; to: string; statusLabel: string }[]; responsibilities: { id: string; name: string; kindLabel: string; forDate: string | null; shiftGroup: string | null }[]; tasks: { id: string; title: string; date: string; done: boolean }[]; tasksDone: number; custody: { id: string; name: string }[] }

export function PersonDialog({ id, date: day, onClose }: { id: string | null; date?: string; onClose: () => void }) {
  const r = useApi<PersonDetail>(id ? `/sube/ekip-merkezi/kisi/${id}${day ? `?tarih=${day}` : ''}` : null);
  const p = r.data && r.data.id === id ? r.data : null;
  return (
    <Dialog open={!!id} onClose={onClose} title={p ? p.name : 'Personel'}>
      <ErrorState error={r.error} onRetry={r.reload} />
      {!p ? <Loading /> : (
        <div className="stack">
          <p style={{ margin: 0 }}>{p.title}{p.jobRole && p.jobRole !== p.title ? ` · ${p.jobRole}` : ''}{p.department ? ` · ${p.department}` : ''}<br /><span className="dj-small muted">Ana şube: {p.homeBranch}{p.visiting ? ' (bu şubede geçici)' : ''}. Unvan ve sorumluluk sistem yetkisi vermez.</span></p>
          <section aria-label="Haftalık çalışma programı">
            <h3 className="dj-h3">Haftalık program</h3>
            <ul className="dj-task-list">
              {p.schedule.map((d) => <li key={d.date}><span>{date(d.date)}</span><span className="dj-small">{d.shifts.length ? d.shifts.map((s) => (s.kind === 'WORK' ? `${s.start}–${s.end}${s.elsewhere ? ` · ${s.branchName}` : ''}` : s.kindLabel)).join(', ') : '—'}</span></li>)}
            </ul>
          </section>
          <section aria-label="Gerçekleşen mesai">
            <h3 className="dj-h3">Gerçekleşen mesai</h3>
            {p.records.length ? <ul className="dj-task-list">{p.records.map((x, i) => <li key={i}><span>{date(x.date)}</span><span className="dj-small">{x.statusLabel} {x.start ?? ''}{x.end ? `–${x.end}` : ''}</span></li>)}</ul> : <p className="dj-small muted">Bu hafta kayıt yok.</p>}
          </section>
          <section aria-label="İzinler">
            <h3 className="dj-h3">İzin günleri</h3>
            {p.leaveDays.length || p.leaveRequests.length ? (
              <ul className="dj-task-list">
                {p.leaveDays.map((x) => <li key={`d${x.date}`}><span>{date(x.date)}</span><StatusBadge tone="info">{x.kindLabel}</StatusBadge></li>)}
                {p.leaveRequests.filter((x) => x.statusLabel === 'Bekliyor').map((x) => <li key={x.id}><span>{date(x.from)}–{date(x.to)} talep</span><StatusBadge tone="warning">{x.kindLabel} · {x.statusLabel}</StatusBadge></li>)}
              </ul>
            ) : <p className="dj-small muted">Planlı izin yok.</p>}
          </section>
          <section aria-label="Sorumluluklar">
            <h3 className="dj-h3">Sorumluluklar</h3>
            {p.responsibilities.length ? <ul className="dj-task-list">{p.responsibilities.map((x) => <li key={x.id}><span>{x.name}</span><span className="dj-small muted">{x.forDate ? `${date(x.forDate)} (günlük)` : 'Kalıcı'}</span></li>)}</ul> : <p className="dj-small muted">Sorumluluk yok.</p>}
          </section>
          <section aria-label="Görevler">
            <h3 className="dj-h3">Görevler ({p.tasksDone}/{p.tasks.length} tamamlandı)</h3>
            {p.tasks.length ? <ul className="dj-task-list">{p.tasks.map((x) => <li key={x.id} data-status={x.done ? 'DONE' : undefined}><span className="dj-task-title">{x.title}</span><span className="dj-small">{date(x.date)} {x.done ? <StatusBadge tone="good">Tamamlandı</StatusBadge> : null}</span></li>)}</ul> : <p className="dj-small muted">Bu hafta görev yok.</p>}
          </section>
          <section aria-label="Zimmet">
            <h3 className="dj-h3">Zimmet</h3>
            {p.custody.length ? <ul className="dj-task-list">{p.custody.map((x) => <li key={x.id}>{x.name}</li>)}</ul> : <p className="dj-small muted">Zimmet kaydı yok. Düzenlemek için Ekibim › Sorumluluk ve zimmet.</p>}
          </section>
          <div className="row"><Button onClick={onClose}>Kapat</Button></div>
        </div>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------------ Sorumluluk dağılımı

export function ResponsibilityView() {
  const [day, setDay] = useState('');
  const r = useApi<{ date: string; assignments: Assignment[]; templates: { id: string; name: string; kind: string; kindLabel: string; critical: boolean }[]; people: { id: string; name: string }[] }>(`/sube/ekip-merkezi/sorumluluklar${day ? `?tarih=${day}` : ''}`);
  const [f, setF] = useState({ templateId: '', employeeId: '', scope: 'DAY' as 'DAY' | 'PERMANENT', group: '' });
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const sub = useSubmit(async () => api('/sube/ekip-merkezi/sorumluluklar', { method: 'POST', json: { employeeId: f.employeeId, templateId: f.templateId, forDate: f.scope === 'DAY' ? r.data!.date : null, shiftGroup: f.scope === 'DAY' && f.group ? f.group : null } }));
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if ((await sub.run()) !== undefined) {
      setMsg({ tone: 'good', text: 'Sorumluluk atandı' });
      setF({ ...f, employeeId: '' });
      r.reload();
    }
  };
  const end = async (a: Assignment) => {
    try {
      await api(`/sube/ekip-merkezi/sorumluluklar/${a.id}`, { method: 'DELETE' });
      setMsg({ tone: 'info', text: `${a.employeeName}: ${a.name} kaldırıldı` });
      r.reload();
    } catch (e) {
      setMsg({ tone: 'critical', text: errText(e) });
    }
  };
  return (
    <div className="stack">
      <Card title="Sorumluluk dağılımı" subtitle="Kalıcı sorumluluklar her gün geçerlidir; günlük sorumluluk yalnız seçilen gün (isteğe bağlı vardiya grubu) için. Sorumluluk sistem yetkisi vermez.">
        <Field label="Gün">{(id) => <input id={id} type="date" value={day || d.date} onChange={(e) => setDay(e.target.value)} />}</Field>
        {d.templates.filter((t) => t.critical).length ? (
          <ul className="dj-task-list" aria-label="Kritik sorumluluklar">
            {d.templates.filter((t) => t.critical).map((t) => {
              const holders = d.assignments.filter((a) => a.templateId === t.id || (a.kind === t.kind && a.name === t.name));
              return <li key={t.id}><span><strong>{t.name}</strong></span><span>{holders.length ? holders.map((h) => `${h.employeeName}${h.temporary ? ' (günlük)' : ''}`).join(', ') : <StatusBadge tone="critical">Sorumlu yok</StatusBadge>}</span></li>;
            })}
          </ul>
        ) : null}
      </Card>
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title="Sorumluluk ata">
        <form className="stack" onSubmit={submit}>
          <Field label="Sorumluluk" required>{(id) => <select id={id} value={f.templateId} onChange={(e) => setF({ ...f, templateId: e.target.value })} required><SelectOptions items={d.templates.map((t) => ({ id: t.id, name: `${t.name}${t.critical ? ' (kritik)' : ''}` }))} placeholder="Seçin" /></select>}</Field>
          <Field label="Personel" required>{(id) => <select id={id} value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })} required><SelectOptions items={d.people} placeholder="Seçin" /></select>}</Field>
          <div className="dj-seg-scroll"><Segmented label="Süre" value={f.scope} onChange={(v) => setF({ ...f, scope: v })} options={[{ value: 'DAY', label: `Yalnız ${date(d.date)}` }, { value: 'PERMANENT', label: 'Kalıcı' }]} /></div>
          {f.scope === 'DAY' ? <Field label="Vardiya grubu" optional>{(id) => <select id={id} value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })}><option value="">Tüm gün</option><option value="MORNING">Sabah ekibi</option><option value="MID">Ara ekip</option><option value="EVENING">Akşam ekibi</option><option value="NIGHT">Gece ekibi</option><option value="CUSTOM">Özel vardiyalar</option></select>}</Field> : null}
          <ErrorState error={sub.error} />
          <div className="row"><Button type="submit" variant="primary" busy={sub.busy}>Sorumluluğu ata</Button></div>
        </form>
      </Card>
      <Card title={`${date(d.date)} geçerli sorumluluklar (${d.assignments.length})`}>
        {d.assignments.length ? (
          <ul className="dj-task-list">
            {d.assignments.map((a) => (
              <li key={a.id}>
                <span>{a.name}<br /><span className="dj-small muted">{a.employeeName} · {a.temporary ? `Günlük${a.shiftGroupLabel ? ` · ${a.shiftGroupLabel}` : ''}` : 'Kalıcı'}</span></span>
                <Button size="sm" onClick={() => void end(a)} aria-label={`${a.employeeName}: ${a.name} sorumluluğunu kaldır`}>Kaldır</Button>
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Bu gün geçerli sorumluluk yok" reason="Yukarıdan kritik işler için sorumlu atayın." />}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ İzin talepleri

interface Leave { id: string; employeeId: string; employeeName: string; kindLabel: string; from: string; to: string; note: string | null; status: string; statusLabel: string; canDecide: boolean; decisionNote: string | null }

export function LeaveView() {
  const r = useApi<{ items: Leave[] }>('/sube/ekip-merkezi/izin-talepleri');
  const team = useApi<{ date: string; people: { id: string; name: string }[] }>('/sube/ekip-merkezi/sorumluluklar');
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const [f, setF] = useState({ employeeId: '', kind: 'ANNUAL_LEAVE', from: '', to: '', note: '' });
  const sub = useSubmit(async () => api('/sube/ekip-merkezi/izin-talepleri', { method: 'POST', json: { employeeId: f.employeeId, kind: f.kind, from: f.from, to: f.to || f.from, note: f.note || null } }));
  const decide = async (l: Leave, approve: boolean) => {
    try {
      await api(`/sube/ekip-merkezi/izin-talepleri/${l.id}/karar`, { method: 'POST', json: { approve } });
      setMsg({ tone: approve ? 'good' : 'info', text: approve ? `${l.employeeName}: izin onaylandı, vardiya programına işlendi` : `${l.employeeName}: izin reddedildi` });
      r.reload();
    } catch (e) {
      setMsg({ tone: 'critical', text: errText(e) });
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if ((await sub.run()) !== undefined) {
      setMsg({ tone: 'good', text: 'İzin talebi oluşturuldu. Kararı başka bir yetkili (merkez) verir.' });
      setF({ ...f, employeeId: '', from: '', to: '', note: '' });
      r.reload();
    }
  };
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const pending = r.data.items.filter((x) => x.status === 'PENDING');
  const past = r.data.items.filter((x) => x.status !== 'PENDING').slice(0, 10);
  return (
    <div className="stack">
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title={`Bekleyen izin talepleri (${pending.length})`} subtitle="Onaylanan izin, kişinin vardiya programına izin satırı olarak işlenir. Kendi talebinize veya kendi izninize karar veremezsiniz.">
        {pending.length ? (
          <ul className="dj-task-list">
            {pending.map((l) => (
              <li key={l.id}>
                <span><strong>{l.employeeName}</strong> · {l.kindLabel}<br /><span className="dj-small muted">{date(l.from)}{l.to !== l.from ? ` – ${date(l.to)}` : ''}{l.note ? ` · ${l.note}` : ''}</span></span>
                {l.canDecide ? <span className="dj-mgr-act"><Button size="sm" variant="primary" onClick={() => void decide(l, true)}>İzni onayla</Button><Button size="sm" onClick={() => void decide(l, false)}>Reddet</Button></span> : <StatusBadge tone="info">Merkez karar verecek</StatusBadge>}
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Bekleyen izin talebi yok" reason="Personel telefonundan izin talep ettiğinde veya siz adına açtığınızda burada görünür." />}
      </Card>
      <Card title="Personel adına izin talebi">
        <form className="stack" onSubmit={submit}>
          <Field label="Personel" required>{(id) => <select id={id} value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })} required><SelectOptions items={team.data?.people ?? []} placeholder="Seçin" /></select>}</Field>
          <Field label="İzin türü" required>{(id) => <select id={id} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="ANNUAL_LEAVE">Yıllık izin</option><option value="SICK_LEAVE">Raporlu</option><option value="OTHER_LEAVE">Diğer izin</option></select>}</Field>
          <div className="dj-form-row">
            <Field label="Başlangıç" required>{(id) => <input id={id} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} required />}</Field>
            <Field label="Bitiş" optional hint="Boşsa tek gün">{(id) => <input id={id} type="date" min={f.from} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />}</Field>
          </div>
          <Field label="Açıklama" optional>{(id) => <textarea id={id} rows={2} maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
          <ErrorState error={sub.error} />
          <div className="row"><Button type="submit" variant="primary" busy={sub.busy}>İzin talebi oluştur</Button></div>
        </form>
      </Card>
      {past.length ? (
        <Card title="Son kararlar">
          <ul className="dj-task-list">{past.map((l) => <li key={l.id}><span>{l.employeeName} · {l.kindLabel}<br /><span className="dj-small muted">{date(l.from)}{l.to !== l.from ? ` – ${date(l.to)}` : ''}</span></span><StatusBadge tone={l.status === 'APPROVED' ? 'good' : 'neutral'}>{l.statusLabel}</StatusBadge></li>)}</ul>
        </Card>
      ) : null}
    </div>
  );
}
