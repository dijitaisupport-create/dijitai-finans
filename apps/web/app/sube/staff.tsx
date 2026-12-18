'use client';
import { FormEvent, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { date } from '@/lib/format';
import { ResponsibilityEditor } from '@/components/responsibilities';
import { Alert, Button, Card, Dialog, EmptyState, ErrorState, Field, Loading, Segmented, SelectOptions, StatusBadge, type Tone, useConfirm } from '@/components/ui';

/** Paket 09.10–09.13: Vardiyam, şube yöneticisi özeti, ekip, haftalık vardiya ve gerçekleşen çalışma. Maaş bilgisi yok. */

type Kind = 'WORK' | 'WEEKLY_OFF' | 'ANNUAL_LEAVE' | 'OTHER_LEAVE';
interface ShiftRow { id: string; employeeId: string; employeeName: string; branchId: string; branchName: string; temporary: boolean; workDate: string; kind: Kind; kindLabel: string; startsAt: string | null; endsAt: string | null; breakMinutes: number; breakStart?: string | null; netMinutes: number | null; jobRoleId: string | null; jobRole: string | null; note: string | null; editable: boolean }
interface Person { id: string; name: string; jobRole: string | null; jobRoleId: string | null; guest: boolean; homeBranch: string | null; targetMinutes: number | null; offDayPrefs: number[]; week: { minutes: number; days: number; leaveDays: number; target: number | null; overTarget: number | null } }
interface Template { id: string; name: string; kind: Kind; kindLabel: string; startTime: string | null; endTime: string | null; breakMinutes: number; netMinutes: number | null }
interface Program { branch: { id: string; name: string }; today: string; weekStart: string; dates: string[]; status: 'DRAFT' | 'PUBLISHED'; statusLabel: string; publishedAt: string | null; people: Person[]; shifts: ShiftRow[]; unplanned: string[]; templates: Template[]; jobRoles: { id: string; name: string }[]; branches: { id: string; name: string; own: boolean }[]; coverage?: Coverage }
interface CovRange { jobRoleId: string; jobRole: string; start: string; end: string; need: number; planned: number; gap: number; status: 'SHORT' | 'UNPLANNED' | 'OVER' | 'OK'; breakCaused: boolean }
interface CovDay { date: string; scope: string | null; ranges: CovRange[]; shortages: CovRange[]; overstaffed: CovRange[]; unplanned: CovRange[]; estimatedBreaks: number; missingTotal: number }
interface Coverage { defined: boolean; days: CovDay[] }
interface Need { id: string; scope: 'WEEKDAY' | 'WEEKEND' | 'DOW' | 'DATE'; weekday: number | null; date: string | null; label: string | null; jobRoleId: string; jobRole: string; start: string; end: string; count: number }
interface MySchedule { linked: boolean; today: string; employeeName?: string; shifts: Omit<ShiftRow, 'editable'>[]; unread: number }
interface Summary { today: string; team: { headcount: number; planned: number; confirmed: number; unconfirmed: number; absent: number; onLeave: number; notPlanned: number }; weeks: { weekStart: string; status: string; label: string; shifts: number }[]; pending: { expenses: number; dayEnds: number; corrections: number }; missingDocs: number; work?: { tasksEnabled: boolean; taskAttention: number; requests: number }; dayEnd: { status: string; label: string } }
interface DayRecords { date: string; today: string; rows: { shift: ShiftRow & { published: boolean }; record: WorkRec | null }[]; unplanned: { employeeId: string; employeeName: string; record: WorkRec | null }[]; team: { id: string; name: string }[] }
interface WorkRec { id: string; status: 'STARTED' | 'WORKED' | 'ABSENT' | 'LEAVE'; statusLabel: string; actualStart: string | null; actualEnd: string | null; breakMinutes: number; note: string | null; confirmed: boolean; centerChecked: boolean; netMinutes: number | null; lateMinutes: number | null; earlyLeaveMinutes: number | null }
export type StaffView = 'team' | 'schedule' | 'records' | 'tasks' | 'requests';

const DAY = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
const DAY_LONG = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const hm = (iso: string | null) => (iso ? iso.slice(11, 16) : '');
const dur = (m: number | null | undefined) => (m == null ? '—' : `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayMonth = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const span = (s: { startsAt: string | null; endsAt: string | null }) => `${hm(s.startsAt)}–${hm(s.endsAt)}`;
/** Sabah / ara / akşam grubu (mobil gün görünümü): başlangıç saatine göre */
const bucket = (s: ShiftRow) => {
  const h = Number(hm(s.startsAt).slice(0, 2));
  return h < 11 ? 'Sabah' : h < 15 ? 'Ara' : 'Akşam';
};

// ------------------------------------------------------------------ Vardiyam (her personel)

export function MyShiftCard() {
  const r = useApi<MySchedule>('/sube/vardiyam');
  const [all, setAll] = useState(false);
  if (r.error) return null;
  if (!r.data) return null;
  const d = r.data;
  if (!d.linked) return <Card title="Vardiyam"><p className="dj-small muted" style={{ margin: 0 }}>Hesabınız bir personel kartına bağlı değil. Vardiyanızı şube yöneticinize sorun; bağlantıyı merkez yapar.</p></Card>;
  const upcoming = d.shifts.filter((s) => s.workDate >= d.today);
  const todays = upcoming.filter((s) => s.workDate === d.today);
  const next = upcoming.find((s) => s.workDate > d.today);
  const line = (s: (typeof upcoming)[number]) => (s.kind === 'WORK' ? `${span(s)}${s.temporary ? ` · ${s.branchName}` : ''}${s.jobRole ? ` · ${s.jobRole}` : ''}` : s.kindLabel);
  return (
    <Card title="Vardiyam" actions={d.unread ? <StatusBadge tone="info">Program güncellendi</StatusBadge> : undefined}>
      <div className="dj-myshift" id="vardiyam">
        <p style={{ margin: 0 }}><strong>Bugün:</strong> {todays.length ? todays.map(line).join(' ve ') : 'Planlı vardiyanız yok'}</p>
        {next ? <p className="dj-small muted" style={{ margin: 0 }}>Sonraki: {DAY_LONG[(new Date(`${next.workDate}T12:00:00Z`).getUTCDay() + 6) % 7]} {dayMonth(next.workDate)} · {line(next)}</p> : null}
        {upcoming.length > 1 ? <button className="dj-linklike" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Listeyi gizle' : 'İki haftalık programı göster'}</button> : null}
        {all ? (
          <ul className="dj-branch-list">
            {upcoming.map((s) => <li key={s.id}><span className="dj-sched-date">{DAY[(new Date(`${s.workDate}T12:00:00Z`).getUTCDay() + 6) % 7]} {dayMonth(s.workDate)}</span> {s.kind === 'WORK' ? line(s) : <StatusBadge tone="neutral">{s.kindLabel}</StatusBadge>}</li>)}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ Şube yöneticisi özeti

export function ManagerSummary({ onOpen, onDayEnd }: { onOpen: (v: StaffView) => void; onDayEnd?: () => void }) {
  const r = useApi<Summary>('/sube/yonetici-ozet');
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading label="Şube özeti yükleniyor…" />;
  const s = r.data;
  const [thisWeek, nextWeek] = s.weeks;
  const weekTone = (st: string): Tone => (st === 'PUBLISHED' ? 'good' : st === 'DRAFT' ? 'warning' : 'critical');
  return (
    <Card title="Şube yönetimi" subtitle="Bugünün ekibi, vardiya programı ve merkez kararı bekleyenler">
      <ul className="dj-mgr-list">
        <li>
          <span><strong>Bugünün ekibi</strong><br /><span className="dj-small muted">{s.team.planned} planlı · {s.team.confirmed} işe başladı · {s.team.onLeave} izinli{s.team.notPlanned ? ` · ${s.team.notPlanned} planlanmadı` : ''}</span></span>
          <span className="dj-mgr-act">{s.team.unconfirmed ? <StatusBadge tone="warning">{s.team.unconfirmed} teyit bekliyor</StatusBadge> : null}<Button size="sm" onClick={() => onOpen('records')}>Çalışmayı gir</Button></span>
        </li>
        <li>
          <span><strong>Haftalık vardiya</strong><br /><span className="dj-small muted">Bu hafta: {thisWeek.label} · Gelecek hafta: {nextWeek.label}</span></span>
          <span className="dj-mgr-act"><StatusBadge tone={weekTone(nextWeek.status)}>{nextWeek.status === 'PUBLISHED' ? 'Hazır' : 'Gelecek hafta eksik'}</StatusBadge><Button size="sm" onClick={() => onOpen('schedule')}>Programı aç</Button></span>
        </li>
        <li>
          <span><strong>Personel durumları</strong><br /><span className="dj-small muted">{s.team.headcount} kişilik ekip, görev ve bugünkü durum</span></span>
          <span className="dj-mgr-act"><Button size="sm" onClick={() => onOpen('team')}>Ekibim</Button></span>
        </li>
        {s.work && (s.work.tasksEnabled || s.work.requests) ? (
          <li>
            <span><strong>Görevler ve mesai talepleri</strong><br /><span className="dj-small muted">{s.work.tasksEnabled ? `${s.work.taskAttention} görev dikkat istiyor · ` : ''}{s.work.requests} mesai talebi bekliyor</span></span>
            <span className="dj-mgr-act">
              {s.work.tasksEnabled ? <Button size="sm" onClick={() => onOpen('tasks')}>Görevler</Button> : null}
              <Button size="sm" variant={s.work.requests ? 'primary' : undefined} onClick={() => onOpen('requests')}>Mesai talepleri</Button>
            </span>
          </li>
        ) : null}
        <li>
          <span><strong>Bekleyen işlemler</strong><br /><span className="dj-small muted">{s.pending.expenses} masraf · {s.pending.dayEnds} gün sonu merkezde{s.pending.corrections ? ` · ${s.pending.corrections} düzeltme istendi` : ''}</span></span>
          {s.pending.corrections ? <StatusBadge tone="critical">Düzeltme var</StatusBadge> : null}
        </li>
        <li>
          <span><strong>Eksik belgeler</strong><br /><span className="dj-small muted">Son 30 günde belgesi eklenmemiş masraf</span></span>
          <StatusBadge tone={s.missingDocs ? 'warning' : 'good'}>{s.missingDocs ? `${s.missingDocs} masraf` : 'Eksik yok'}</StatusBadge>
        </li>
        <li>
          <span><strong>Gün sonu kontrolü</strong><br /><span className="dj-small muted">Bugün: {s.dayEnd.label}</span></span>
          {s.dayEnd.status === 'NONE' && onDayEnd ? <Button size="sm" onClick={onDayEnd}>Gün sonu gir</Button> : <StatusBadge tone={s.dayEnd.status === 'CORRECTION' ? 'critical' : s.dayEnd.status === 'NONE' ? 'neutral' : 'good'}>{s.dayEnd.label}</StatusBadge>}
        </li>
      </ul>
    </Card>
  );
}

// ------------------------------------------------------------------ Ekibim

export function TeamView() {
  const r = useApi<{ today: string; people: { id: string; name: string; jobRole: string | null; extraRoles: string[]; department: string | null; weeklyTargetMinutes: number | null; hasAccess: boolean; card: { cardNo: string; state: string; stateLabel: string } | null; today: { kind: Kind; kindLabel: string; start: string | null; end: string | null; branch: string; status: string | null }[] }[] }>('/sube/ekip');
  const [confirmEl, confirm] = useConfirm();
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  const [resp, setResp] = useState<{ id: string; name: string } | null>(null);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  // Paket 09.23: şube yöneticisi kayıp kartı bildirir (yalnız erişimi kapatır; yeni kartı merkez üretir)
  const lost = async (p: { id: string; name: string; card: { cardNo: string } | null }) => {
    if (!p.card) return;
    if (!(await confirm({ title: 'Kart kayıp bildirilsin mi?', message: `${p.name} (${p.card.cardNo}) kartıyla artık giriş yapılamaz.`, undo: 'Geri alınmaz. Yeni kartı merkez yöneticisi üretir.', confirmLabel: 'Kayıp bildir', danger: true }))) return;
    try { await api(`/sube/ekip/${p.id}/kart-kayip`, { method: 'POST', json: {} }); setMsg({ tone: 'good', text: `${p.name} kartı kayıp bildirildi. Merkeze yeni kart için haber verin.` }); r.reload(); }
    catch (e) { setMsg({ tone: 'critical', text: e instanceof ApiError ? e.message : 'Bildirilemedi' }); }
  };
  return (
    <Card title="Ekibim" subtitle={`Bugün ${date(r.data.today)}. Maaş ve özlük bilgileri burada yer almaz.`}>
      {confirmEl}
      {msg ? <Alert tone={msg.tone} title={msg.tone === 'good' ? 'Tamam' : 'Yapılamadı'}>{msg.text}</Alert> : null}
      {!r.data.people.length ? <EmptyState title="Şubede kayıtlı personel yok" reason="Personel kartlarını merkez açar. Kart açıldığında burada görünür." /> : (
        <ul className="dj-draft-list">
          {r.data.people.map((p) => (
            <li key={p.id}>
              <span><strong>{p.name}</strong>{p.jobRole ? ` · ${p.jobRole}` : ''}{p.extraRoles.length ? <span className="dj-small muted"> (+{p.extraRoles.join(', ')})</span> : null}<br />
                <span className="dj-small muted">{p.today.length ? p.today.map((t) => (t.kind === 'WORK' ? `${t.start}–${t.end}${t.status ? ` · ${t.status}` : ''}` : t.kindLabel)).join(' / ') : 'Bugün planlanmadı'}{p.weeklyTargetMinutes ? ` · haftalık hedef ${dur(p.weeklyTargetMinutes)}` : ''}</span><br />
                <span className="dj-small muted">Giriş kartı: {p.card ? `${p.card.stateLabel} · ${p.card.cardNo}` : 'yok'}</span>
              </span>
              <span className="dj-row-actions">
                {p.today.some((t) => t.kind !== 'WORK') ? <StatusBadge tone="neutral">İzinli</StatusBadge> : p.today.length ? <StatusBadge tone={p.today.some((t) => t.status === 'İşe başladı' || t.status === 'Çalıştı') ? 'good' : 'warning'}>{p.today.find((t) => t.status)?.status ?? 'Teyit edilmedi'}</StatusBadge> : <StatusBadge tone="neutral">Planlanmadı</StatusBadge>}
                <Button size="sm" onClick={() => setResp({ id: p.id, name: p.name })}>Sorumluluk ve zimmet</Button>
                {p.card ? <Button size="sm" variant="ghost" onClick={() => lost(p)}>Kartı kayıp bildir</Button> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!resp} onClose={() => setResp(null)} title={resp ? `${resp.name}: sorumluluk ve zimmet` : ''}>
        {resp ? <ResponsibilityEditor base={`/sube/ekip/${resp.id}`} /> : null}
      </Dialog>
    </Card>
  );
}

// ------------------------------------------------------------------ Haftalık vardiya

interface AssignPreset { employeeIds: string[]; dates: string[] }

export function ScheduleView() {
  const [week, setWeek] = useState<string | null>(null);
  const r = useApi<Program>(`/sube/program${week ? `?hafta=${week}` : ''}`);
  const [day, setDay] = useState<number>(-1);
  const [assign, setAssign] = useState<AssignPreset | null>(null);
  const [edit, setEdit] = useState<ShiftRow | null>(null);
  const [msg, setMsg] = useState<{ tone: Tone; title: string; text?: string } | null>(null);
  const [needsOpen, setNeedsOpen] = useState(false);
  const [confirmEl, confirm] = useConfirm();
  const copy = useSubmit(async () => {
    const x = await api<{ copied: number; skipped: { employeeId: string; date: string; reason: string }[] }>('/sube/program/kopyala', { method: 'POST', json: { weekStart: r.data!.weekStart } });
    setMsg({ tone: x.copied ? 'good' : 'info', title: x.copied ? `Geçen haftadan ${x.copied} satır kopyalandı` : 'Kopyalanacak satır yok', text: x.skipped.length ? `${x.skipped.length} satır atlandı (o gün zaten vardiya var veya çakışıyor).` : undefined });
    await r.reload();
  });
  const publish = useSubmit(async () => {
    const x = await api<{ notified: number; republished: boolean }>('/sube/program/yayimla', { method: 'POST', json: { weekStart: r.data!.weekStart } });
    setMsg({ tone: 'good', title: x.republished ? 'Program güncellenerek yeniden yayımlandı' : 'Program yayımlandı', text: x.notified ? `${x.notified} personele uygulama içinde bildirildi.` : 'Hesabı personel kartına bağlı kişi olmadığı için bildirim gönderilmedi.' });
    await r.reload();
  });
  if (r.error && !r.data) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading label="Program yükleniyor…" />;
  const p = r.data;
  const todayIdx = p.dates.indexOf(p.today);
  const curDay = day >= 0 ? day : Math.max(0, todayIdx);
  const cell = (pid: string, d: string) => p.shifts.filter((s) => s.employeeId === pid && s.workDate === d);
  const hasShifts = p.shifts.some((s) => s.editable);
  const doPublish = async () => {
    if (!(await confirm({ title: p.status === 'PUBLISHED' ? 'Değişiklikler yayımlansın mı?' : 'Program yayımlansın mı?', message: 'Personel kendi vardiyasını “Vardiyam” bölümünde görür; hesabı bağlı olanlara bildirim gider.', undo: 'Yayımladıktan sonra da değiştirip yeniden yayımlayabilirsiniz.', confirmLabel: 'Programı yayımla' }))) return;
    await publish.run();
  };
  const unplannedOn = (d: string) => p.people.filter((x) => !x.guest && !cell(x.id, d).length);
  const dayRows = (d: string) => p.shifts.filter((s) => s.workDate === d);
  return (
    <div className="stack">
      <Card title={`Haftalık vardiya · ${p.branch.name}`} subtitle={`${date(p.dates[0])} – ${date(p.dates[6])}`} actions={<StatusBadge tone={p.status === 'PUBLISHED' ? 'good' : 'warning'}>{p.statusLabel}</StatusBadge>}>
        <div className="dj-sched-bar dj-noprint">
          <span className="row" style={{ gap: 6 }}>
            <Button size="sm" onClick={() => { setWeek(addDays(p.weekStart, -7)); setDay(-1); }} aria-label="Önceki hafta">‹ Önceki</Button>
            {p.weekStart !== p.dates[0] || todayIdx < 0 ? <Button size="sm" onClick={() => { setWeek(null); setDay(-1); }}>Bu hafta</Button> : null}
            <Button size="sm" onClick={() => { setWeek(addDays(p.weekStart, 7)); setDay(-1); }} aria-label="Sonraki hafta">Sonraki ›</Button>
          </span>
          <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Button size="sm" variant="primary" onClick={() => setAssign({ employeeIds: [], dates: [] })}>Vardiya ata</Button>
            <Button size="sm" busy={copy.busy} onClick={() => copy.run()}>Geçen haftayı kopyala</Button>
            <Button size="sm" busy={publish.busy} disabled={!hasShifts} onClick={doPublish}>{p.status === 'PUBLISHED' ? 'Yeniden yayımla' : 'Programı yayımla'}</Button>
            <Button size="sm" variant="ghost" onClick={() => setNeedsOpen(true)}>Personel ihtiyacı</Button>
            <Button size="sm" variant="ghost" onClick={() => window.print()} disabled={!hasShifts}>Yazdır / PDF</Button>
          </span>
        </div>
        {copy.error || publish.error ? <Alert tone="critical" title="İşlem yapılamadı">{(copy.error ?? publish.error)!.message}</Alert> : null}
        {msg ? <Alert tone={msg.tone} title={msg.title} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>}>{msg.text}</Alert> : null}
        {!p.people.length ? <EmptyState title="Şubede personel kartı yok" reason="Vardiya için önce merkezin personel kartı açması gerekir." /> : (
          <>
            {/* Masaüstü ve yazdırma: kişiler × günler */}
            <div className="dj-table-wrap dj-sched-grid">
              <table className="dj-table dj-sched-table">
                <thead><tr><th>Personel</th>{p.dates.map((d, i) => <th key={d} data-today={d === p.today || undefined}>{DAY[i]} {dayMonth(d)}<CovBadge day={p.coverage?.days.find((c) => c.date === d)} /></th>)}<th className="num">Toplam</th></tr></thead>
                <tbody>
                  {p.people.map((x) => (
                    <tr key={x.id}>
                      <th scope="row"><strong>{x.name}</strong><div className="dj-small muted">{x.guest ? `Geçici · ${x.homeBranch ?? 'başka şube'}` : (x.jobRole ?? 'Görev yok')}</div></th>
                      {p.dates.map((d) => {
                        const rows = cell(x.id, d);
                        return (
                          <td key={d} className="dj-sched-cell" data-today={d === p.today || undefined}>
                            {rows.map((s) => <ShiftChip key={s.id} s={s} onClick={s.editable ? () => setEdit(s) : undefined} />)}
                            {!x.guest ? <button className="dj-sched-add dj-noprint" onClick={() => setAssign({ employeeIds: [x.id], dates: [d] })} aria-label={`${x.name}, ${DAY_LONG[p.dates.indexOf(d)]} için vardiya ata`}>+</button> : null}
                          </td>
                        );
                      })}
                      <td className="num"><strong>{dur(x.week.minutes)}</strong>{x.week.target ? <div className="dj-small muted">hedef {dur(x.week.target)}{x.week.overTarget ? (x.week.overTarget > 0 ? ` · ${dur(x.week.overTarget)} fazla` : ` · ${dur(-x.week.overTarget)} eksik`) : ''}</div> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="dj-sched-cov">
                <div className="dj-seg-scroll"><Segmented label="Karşılama günü" value={String(curDay)} onChange={(v) => setDay(Number(v))} options={p.dates.map((d, i) => ({ value: String(i), label: `${DAY[i]} ${d.slice(8, 10)}` }))} /></div>
                <CoverageDetail day={p.coverage?.days[curDay]} defined={!!p.coverage?.defined} onEdit={() => setNeedsOpen(true)} />
              </div>
            </div>
            {/* Mobil: günler üstte, seçilen günün sabah / ara / akşam, izinli ve planlanmamış personeli */}
            <div className="dj-sched-day dj-noprint">
              <div className="dj-seg-scroll"><Segmented label="Gün" value={String(curDay)} onChange={(v) => setDay(Number(v))} options={p.dates.map((d, i) => ({ value: String(i), label: `${DAY[i]} ${d.slice(8, 10)}` }))} /></div>
              <CoverageDetail day={p.coverage?.days[curDay]} defined={!!p.coverage?.defined} onEdit={() => setNeedsOpen(true)} />
              {(['Sabah', 'Ara', 'Akşam'] as const).map((g) => {
                const rows = dayRows(p.dates[curDay]).filter((s) => s.kind === 'WORK' && bucket(s) === g);
                return (
                  <section key={g} className="dj-sched-group" aria-label={g}>
                    <h3>{g} <span className="muted">({rows.length})</span></h3>
                    {rows.length ? <ul className="dj-draft-list">{rows.map((s) => <li key={s.id}><span><strong>{s.employeeName}</strong> · {span(s)}{s.temporary ? ` · ${s.branchName}` : ''}{(s.jobRole ?? p.people.find((x) => x.id === s.employeeId)?.jobRole) ? <span className="dj-small muted"> · {s.jobRole ?? p.people.find((x) => x.id === s.employeeId)?.jobRole}</span> : null}</span>{s.editable ? <Button size="sm" onClick={() => setEdit(s)}>Değiştir</Button> : <StatusBadge tone="info">Geçici</StatusBadge>}</li>)}</ul> : <p className="dj-small muted" style={{ margin: 0 }}>Kimse yok</p>}
                  </section>
                );
              })}
              <section className="dj-sched-group" aria-label="İzinli">
                <h3>İzinli</h3>
                {dayRows(p.dates[curDay]).filter((s) => s.kind !== 'WORK').map((s) => <p key={s.id} style={{ margin: 0 }}>{s.employeeName} <StatusBadge tone="neutral">{s.kindLabel}</StatusBadge> {s.editable ? <button className="dj-linklike" onClick={() => setEdit(s)}>Değiştir</button> : null}</p>)}
                {!dayRows(p.dates[curDay]).some((s) => s.kind !== 'WORK') ? <p className="dj-small muted" style={{ margin: 0 }}>İzinli yok</p> : null}
              </section>
              <section className="dj-sched-group" aria-label="Planlanmadı">
                <h3>Henüz planlanmadı</h3>
                {unplannedOn(p.dates[curDay]).length ? (
                  <>
                    <p style={{ margin: 0 }}>{unplannedOn(p.dates[curDay]).map((x) => x.name).join(', ')}</p>
                    <Button size="sm" variant="primary" onClick={() => setAssign({ employeeIds: unplannedOn(p.dates[curDay]).map((x) => x.id), dates: [p.dates[curDay]] })}>Bu güne vardiya ata</Button>
                  </>
                ) : <p className="dj-small muted" style={{ margin: 0 }}>Herkes planlandı</p>}
              </section>
            </div>
          </>
        )}
      </Card>
      <Dialog open={!!assign} onClose={() => setAssign(null)} title="Vardiya ata">
        {assign ? <AssignForm p={p} preset={assign} onDone={async (t) => { setAssign(null); setMsg({ tone: 'good', title: t }); await r.reload(); }} /> : null}
      </Dialog>
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit ? `${edit.employeeName} · ${DAY_LONG[p.dates.indexOf(edit.workDate)] ?? ''} ${dayMonth(edit.workDate)}` : ''}>
        {edit ? <EditShift s={edit} p={p} onDone={async (t) => { setEdit(null); setMsg({ tone: 'good', title: t }); await r.reload(); }} /> : null}
      </Dialog>
      <Dialog open={needsOpen} onClose={() => setNeedsOpen(false)} title="Personel ihtiyacı">
        {needsOpen ? <NeedsEditor onChanged={r.reload} /> : null}
      </Dialog>
      {confirmEl}
    </div>
  );
}

const RANGE_TONE: Record<CovRange['status'], Tone> = { SHORT: 'critical', UNPLANNED: 'critical', OVER: 'info', OK: 'good' };
const RANGE_LABEL: Record<CovRange['status'], string> = { SHORT: 'Eksik', UNPLANNED: 'Kimse planlanmadı', OVER: 'Fazla', OK: 'Karşılandı' };

/** Gün başlığında karşılama özeti: ihtiyaç tanımı yoksa hiçbir şey gösterilmez (rastgele uyarı yok) */
function CovBadge({ day }: { day?: CovDay }) {
  if (!day?.scope) return null;
  const short = day.shortages.length + day.unplanned.length;
  return <div className="dj-small">{short ? <StatusBadge tone="critical">{day.missingTotal} kişi eksik</StatusBadge> : <StatusBadge tone="good">İhtiyaç karşılandı</StatusBadge>}</div>;
}

/** Seçilen günün görev × saat karşılaması: eksik, plansız ve fazla aralıklar; mola kaynaklı eksikler ayrıca belirtilir */
function CoverageDetail({ day, defined, onEdit }: { day?: CovDay; defined: boolean; onEdit: () => void }) {
  if (!defined) return <section className="dj-sched-group" aria-label="Personel ihtiyacı"><h3>Personel ihtiyacı</h3><p className="dj-small muted" style={{ margin: 0 }}>Bu şube için görev ve saat bazında asgari personel tanımlanmadı; eksik personel uyarısı üretilmez. <button className="dj-linklike" onClick={onEdit}>İhtiyaç tanımla</button></p></section>;
  if (!day) return null;
  if (!day.scope) return <section className="dj-sched-group" aria-label="Personel ihtiyacı"><h3>Personel ihtiyacı</h3><p className="dj-small muted" style={{ margin: 0 }}>Bu gün için ihtiyaç tanımı yok.</p></section>;
  const issues = day.ranges.filter((x) => x.status !== 'OK');
  return (
    <section className="dj-sched-group" aria-label="Personel ihtiyacı">
      <h3>Personel ihtiyacı <span className="muted">({day.missingTotal ? `${day.missingTotal} kişi eksik` : 'karşılandı'})</span></h3>
      {issues.length ? (
        <ul className="dj-draft-list">
          {issues.map((x, i) => (
            <li key={`${x.jobRoleId}${x.start}${i}`}>
              <span><strong>{x.jobRole}</strong> · {x.start}–{x.end} · gereken {x.need}, planlanan {x.planned}{x.breakCaused ? <span className="dj-small muted"> · mola nedeniyle</span> : null}</span>
              <StatusBadge tone={x.breakCaused ? 'warning' : RANGE_TONE[x.status]}>{x.status === 'OVER' ? `${-x.gap} fazla` : x.status === 'SHORT' ? `${x.gap} eksik` : RANGE_LABEL[x.status]}</StatusBadge>
            </li>
          ))}
        </ul>
      ) : <p className="dj-small muted" style={{ margin: 0 }}>Tüm görev ve saat aralıklarında ihtiyaç karşılandı.</p>}
      {day.estimatedBreaks ? <p className="dj-small muted" style={{ margin: 0 }}>{day.estimatedBreaks} vardiyada mola saati girilmediği için mola vardiyanın ortasına yerleştirilerek hesaplandı.</p> : null}
    </section>
  );
}

const SCOPE_LABEL: Record<Need['scope'], string> = { WEEKDAY: 'Hafta içi', WEEKEND: 'Hafta sonu', DOW: 'Belirli gün', DATE: 'Özel gün / tarih' };
function needWhen(n: Need) { return n.scope === 'DOW' ? DAY_LONG[(n.weekday ?? 1) - 1] : n.scope === 'DATE' ? `${date(n.date)}${n.label ? ` · ${n.label}` : ''}` : SCOPE_LABEL[n.scope]; }

/** Şube yöneticisi: görev × saat asgari personel tanımları. Özel tarih > belirli gün > hafta içi/sonu (gün bazında) */
function NeedsEditor({ onChanged }: { onChanged: () => void }) {
  const r = useApi<{ items: Need[]; jobRoles: { id: string; name: string }[] }>('/sube/program/ihtiyac');
  const [scope, setScope] = useState<Need['scope']>('WEEKDAY');
  const [weekday, setWeekday] = useState('6');
  const [day, setDay] = useState('');
  const [label, setLabel] = useState('');
  const [role, setRole] = useState('');
  const [start, setStart] = useState('16:00');
  const [end, setEnd] = useState('00:00');
  const [count, setCount] = useState('1');
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api('/sube/program/ihtiyac', { method: 'POST', json: { scope, weekday: scope === 'DOW' ? Number(weekday) : null, date: scope === 'DATE' ? day : null, label: scope === 'DATE' && label.trim() ? label.trim() : null, jobRoleId: role, start, end, count: Number(count) } });
    await r.reload(); onChanged();
  });
  const del = useSubmit(async (n: Need) => {
    if (!(await confirm({ title: 'İhtiyaç kaldırılsın mı?', message: `${needWhen(n)} ${n.start}–${n.end} ${n.jobRole} (${n.count} kişi) kaldırılır.`, undo: 'Gerekirse yeniden tanımlayabilirsiniz.', confirmLabel: 'İhtiyacı kaldır' }))) return;
    await api(`/sube/program/ihtiyac/${n.id}`, { method: 'DELETE' });
    await r.reload(); onChanged();
  });
  if (r.error && !r.data) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  return (
    <div className="stack">
      <p className="dj-small muted" style={{ margin: 0 }}>Belirli saat aralığında her görevde en az kaç kişi çalışması gerektiğini girin. Mola saatleri çalışmıyor sayılır; bir kişi aynı anda tek görevi karşılar. Özel tarih tanımı, o gün için diğer tanımların yerine geçer.</p>
      {r.data.items.length ? (
        <div className="dj-table-wrap"><table className="dj-table"><thead><tr><th>Ne zaman</th><th>Saat</th><th>Görev</th><th className="num">Kişi</th><th></th></tr></thead>
          <tbody>{r.data.items.map((n) => <tr key={n.id}><td>{needWhen(n)}</td><td>{n.start}–{n.end === '00:00' ? '24:00' : n.end}</td><td>{n.jobRole}</td><td className="num">{n.count}</td><td><Button size="sm" variant="ghost" busy={del.busy} onClick={() => del.run(n)}>Kaldır</Button></td></tr>)}</tbody></table></div>
      ) : <EmptyState title="İhtiyaç tanımı yok" reason="Tanım girilene kadar vardiya ekranında eksik personel uyarısı gösterilmez." />}
      <form className="stack" onSubmit={save.run}>
        <h3 style={{ margin: 0, fontSize: 'var(--dj-text-md)' }}>Yeni ihtiyaç</h3>
        <Field label="Ne zaman">{(id) => <select id={id} value={scope} onChange={(e) => setScope(e.target.value as Need['scope'])}>{(Object.keys(SCOPE_LABEL) as Need['scope'][]).map((k) => <option key={k} value={k}>{SCOPE_LABEL[k]}</option>)}</select>}</Field>
        {scope === 'DOW' ? <Field label="Gün">{(id) => <select id={id} value={weekday} onChange={(e) => setWeekday(e.target.value)}>{DAY_LONG.map((d, i) => <option key={d} value={String(i + 1)}>{d}</option>)}</select>}</Field> : null}
        {scope === 'DATE' ? (
          <div className="dj-form-row">
            <Field label="Tarih" required>{(id) => <input id={id} type="date" required value={day} onChange={(e) => setDay(e.target.value)} />}</Field>
            <Field label="Açıklama" optional hint="Örn. Yılbaşı">{(id) => <input id={id} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />}</Field>
          </div>
        ) : null}
        <Field label="Görev" required>{(id) => <select id={id} required value={role} onChange={(e) => setRole(e.target.value)}><SelectOptions items={r.data!.jobRoles} placeholder="Görev seçin" /></select>}</Field>
        <div className="dj-form-row">
          <Field label="Başlangıç" required>{(id) => <input id={id} type="time" step={900} required value={start} onChange={(e) => setStart(e.target.value)} />}</Field>
          <Field label="Bitiş" required hint="00.00 gece yarısı demektir">{(id) => <input id={id} type="time" step={900} required value={end} onChange={(e) => setEnd(e.target.value)} />}</Field>
          <Field label="Kişi sayısı" required>{(id) => <input id={id} inputMode="numeric" required value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, '').slice(0, 2))} />}</Field>
        </div>
        {save.error || del.error ? <Alert tone="critical" title="Kaydedilemedi">{(save.error ?? del.error)!.message}</Alert> : null}
        <Button type="submit" variant="primary" busy={save.busy} disabled={!role || !count || (scope === 'DATE' && !day)}>İhtiyacı kaydet</Button>
      </form>
      {confirmEl}
    </div>
  );
}

function ShiftChip({ s, onClick }: { s: ShiftRow; onClick?: () => void }) {
  const text = s.kind === 'WORK' ? `${span(s)}` : s.kindLabel;
  const sub = s.kind === 'WORK' ? [s.temporary ? s.branchName : null, s.jobRole].filter(Boolean).join(' · ') : '';
  const body = <><span>{text}</span>{sub ? <span className="dj-small">{sub}</span> : null}</>;
  return onClick ? <button className="dj-chip" data-kind={s.kind} data-temp={s.temporary || undefined} onClick={onClick} aria-label={`${s.employeeName} ${text}${sub ? ` ${sub}` : ''}, değiştir`}>{body}</button> : <span className="dj-chip" data-kind={s.kind} data-temp={s.temporary || undefined}>{body}</span>;
}

function AssignForm({ p, preset, onDone }: { p: Program; preset: AssignPreset; onDone: (title: string) => Promise<void> }) {
  const own = p.people.filter((x) => !x.guest);
  const [emps, setEmps] = useState<string[]>(preset.employeeIds);
  const [days, setDays] = useState<string[]>(preset.dates);
  const [tpl, setTpl] = useState<string>(p.templates.find((t) => t.kind === 'WORK')?.id ?? 'custom');
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [brk, setBrk] = useState('');
  const [brkAt, setBrkAt] = useState('');
  const [role, setRole] = useState('');
  const [where, setWhere] = useState('');
  const [split, setSplit] = useState(false);
  const [note, setNote] = useState('');
  const [confirmEl, confirm] = useConfirm();
  const t = p.templates.find((x) => x.id === tpl);
  const isWork = tpl === 'custom' || t?.kind === 'WORK';
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const body = (replaceLeave?: boolean) => ({
    weekStart: p.weekStart,
    employeeIds: emps,
    dates: [...days].sort(),
    ...(tpl === 'custom' ? { start, end } : { templateId: tpl }),
    ...(isWork && brk !== '' ? { breakMinutes: Number(brk) } : {}),
    ...(isWork && brkAt ? { breakStart: brkAt } : {}),
    ...(isWork && role ? { jobRoleId: role } : {}),
    ...(isWork && where ? { workBranchId: where } : {}),
    ...(isWork && split ? { addSegment: true } : {}),
    ...(note.trim() ? { note: note.trim() } : {}),
    ...(replaceLeave ? { replaceLeave: true } : {}),
  });
  const s = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/sube/program/ata', { method: 'POST', json: body() });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SHIFT_ON_LEAVE' && isWork && !split) {
        if (!(await confirm({ title: 'İzinli güne vardiya', message: `${err.message} İzni kaldırıp vardiya verilsin mi?`, undo: 'Gerekirse vardiyayı kaldırıp izni yeniden girebilirsiniz.', confirmLabel: 'İzni kaldır, vardiya ver' }))) return;
        await api('/sube/program/ata', { method: 'POST', json: body(true) });
      } else throw err;
    }
    await onDone(`${emps.length} kişi × ${days.length} gün için ${t ? t.name.toLocaleLowerCase('tr-TR') : 'özel çalışma'} kaydedildi (taslak)`);
  });
  const ready = emps.length > 0 && days.length > 0 && (tpl !== 'custom' || (start && end));
  return (
    <form className="stack" onSubmit={s.run}>
      <fieldset className="dj-checks">
        <legend>Personel <span className="muted">({emps.length} seçili)</span></legend>
        <label className="dj-check-inline"><input type="checkbox" checked={emps.length === own.length && own.length > 0} onChange={(e) => setEmps(e.target.checked ? own.map((x) => x.id) : [])} /> Tümü</label>
        {own.map((x) => <label key={x.id} className="dj-check-inline"><input type="checkbox" checked={emps.includes(x.id)} onChange={() => toggle(emps, setEmps, x.id)} /> {x.name}</label>)}
      </fieldset>
      <fieldset className="dj-checks">
        <legend>Günler</legend>
        {p.dates.map((d, i) => <label key={d} className="dj-check-inline"><input type="checkbox" checked={days.includes(d)} onChange={() => toggle(days, setDays, d)} /> {DAY[i]} {dayMonth(d)}</label>)}
      </fieldset>
      <Field label="Vardiya">{(id) => (
        <select id={id} value={tpl} onChange={(e) => setTpl(e.target.value)}>
          {p.templates.map((x) => <option key={x.id} value={x.id}>{x.name}{x.startTime ? ` (${x.startTime}–${x.endTime})` : ''}</option>)}
          <option value="custom">Özel saat</option>
        </select>
      )}</Field>
      {tpl === 'custom' ? (
        <div className="dj-form-row">
          <Field label="Başlangıç" required>{(id) => <input id={id} type="time" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
          <Field label="Bitiş" required hint="Gece yarısını geçebilir (örn. 22.00–06.00)">{(id) => <input id={id} type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />}</Field>
        </div>
      ) : null}
      {isWork ? (
        <details className="dj-more">
          <summary>Mola, görev, şube ve bölünmüş vardiya</summary>
          <div className="stack">
            <Field label="Mola (dakika)" optional hint={t ? `Şablonda ${t.breakMinutes} dk` : undefined}>{(id) => <input id={id} inputMode="numeric" value={brk} onChange={(e) => setBrk(e.target.value.replace(/\D/g, '').slice(0, 3))} placeholder={t ? String(t.breakMinutes) : '0'} />}</Field>
            <Field label="Mola başlangıcı" optional hint="Boşsa personel ihtiyacı hesabında mola vardiyanın ortasında sayılır">{(id) => <input id={id} type="time" step={900} value={brkAt} onChange={(e) => setBrkAt(e.target.value)} />}</Field>
            <Field label="Vardiya görevi" optional hint="Personelin kartındaki görevden farklıysa">{(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value)}><SelectOptions items={p.jobRoles} placeholder="Kartındaki görev" /></select>}</Field>
            <Field label="Çalışacağı şube" optional hint="Başka şube seçilirse geçici görevlendirme olur; işveren değişmez">{(id) => <select id={id} value={where} onChange={(e) => setWhere(e.target.value)}><SelectOptions items={p.branches.filter((b) => !b.own)} placeholder={`${p.branch.name} (kendi şubesi)`} /></select>}</Field>
            <label className="dj-check-inline"><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} /> Bölünmüş vardiya: o günkü vardiyaya ikinci parça olarak ekle</label>
          </div>
        </details>
      ) : null}
      <Field label="Not" optional>{(id) => <input id={id} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
      {s.error ? <Alert tone="critical" title="Vardiya kaydedilemedi">{s.error.message}</Alert> : null}
      <Button type="submit" variant="primary" busy={s.busy} disabled={!ready}>Vardiyayı kaydet</Button>
      {confirmEl}
    </form>
  );
}

function EditShift({ s, p, onDone }: { s: ShiftRow; p: Program; onDone: (title: string) => Promise<void> }) {
  const [start, setStart] = useState(hm(s.startsAt));
  const [end, setEnd] = useState(hm(s.endsAt));
  const [brk, setBrk] = useState(String(s.breakMinutes));
  const [brkAt, setBrkAt] = useState(s.breakStart ?? '');
  const [role, setRole] = useState(s.jobRoleId ?? '');
  const [note, setNote] = useState(s.note ?? '');
  const [confirmEl, confirm] = useConfirm();
  const save = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api(`/sube/program/satir/${s.id}`, { method: 'PUT', json: s.kind === 'WORK' ? { start, end, breakMinutes: Number(brk || 0), breakStart: brkAt || null, jobRoleId: role || null, note: note.trim() || null } : { note: note.trim() || null } });
    await onDone('Vardiya değiştirildi');
  });
  const del = useSubmit(async () => {
    if (!(await confirm({ title: 'Satır kaldırılsın mı?', message: `${s.employeeName} için ${s.kind === 'WORK' ? span(s) : s.kindLabel.toLocaleLowerCase('tr-TR')} programdan kaldırılır.`, undo: 'Gerekirse yeniden atayabilirsiniz.', confirmLabel: 'Satırı kaldır' }))) return;
    await api(`/sube/program/satir/${s.id}`, { method: 'DELETE' });
    await onDone('Satır programdan kaldırıldı');
  });
  return (
    <form className="stack" onSubmit={save.run}>
      {s.temporary ? <Alert tone="info" title="Geçici görevlendirme">{s.branchName} şubesinde çalışacak. İşveren ve ana şube değişmez.</Alert> : null}
      {s.kind === 'WORK' ? (
        <>
          <div className="dj-form-row">
            <Field label="Başlangıç" required>{(id) => <input id={id} type="time" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
            <Field label="Bitiş" required>{(id) => <input id={id} type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />}</Field>
          </div>
          <div className="dj-form-row">
            <Field label="Mola (dakika)">{(id) => <input id={id} inputMode="numeric" value={brk} onChange={(e) => setBrk(e.target.value.replace(/\D/g, '').slice(0, 3))} />}</Field>
            <Field label="Mola başlangıcı" optional>{(id) => <input id={id} type="time" step={900} value={brkAt} onChange={(e) => setBrkAt(e.target.value)} />}</Field>
          </div>
          <Field label="Vardiya görevi" optional>{(id) => <select id={id} value={role} onChange={(e) => setRole(e.target.value)}><SelectOptions items={p.jobRoles} placeholder="Kartındaki görev" /></select>}</Field>
        </>
      ) : <p style={{ margin: 0 }}><StatusBadge tone="neutral">{s.kindLabel}</StatusBadge> İzni çalışmaya çevirmek için satırı kaldırıp vardiya atayın.</p>}
      <Field label="Not" optional>{(id) => <input id={id} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
      {save.error || del.error ? <Alert tone="critical" title="Kaydedilemedi">{(save.error ?? del.error)!.message}</Alert> : null}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Button type="submit" variant="primary" busy={save.busy}>Değişikliği kaydet</Button>
        <Button type="button" variant="ghost" busy={del.busy} onClick={() => del.run()}>Satırı kaldır</Button>
      </div>
      {confirmEl}
    </form>
  );
}

// ------------------------------------------------------------------ Gerçekleşen çalışma

export function RecordsView() {
  const [day, setDay] = useState<string | null>(null);
  const r = useApi<DayRecords>(`/sube/calisma${day ? `?tarih=${day}` : ''}`);
  const [open, setOpen] = useState<{ shift: ShiftRow | null; employeeId?: string; record: WorkRec | null } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (r.error && !r.data) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const work = d.rows.filter((x) => x.shift.kind === 'WORK');
  const leave = d.rows.filter((x) => x.shift.kind !== 'WORK');
  return (
    <Card title="Gerçekleşen çalışma" subtitle="Vardiya saatinin başlaması çalışıldığı anlamına gelmez. Kim geldi, kaçta başladı ve bitirdi buradan teyit edilir. Kasa vardiyası çalışma kaydı sayılmaz; maaşa otomatik yansımaz.">
      <div className="dj-sched-bar">
        <span className="row" style={{ gap: 6 }}>
          <Button size="sm" onClick={() => setDay(addDays(d.date, -1))}>‹ Önceki gün</Button>
          {d.date !== d.today ? <Button size="sm" onClick={() => setDay(addDays(d.date, 1))}>Sonraki gün ›</Button> : null}
        </span>
        <strong>{date(d.date)}{d.date === d.today ? ' · bugün' : ''}</strong>
      </div>
      {msg ? <Alert tone="good" title={msg} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      {!work.length && !d.unplanned.length ? <EmptyState title="Bu gün için planlı çalışma yok" reason="Önce haftalık vardiyayı hazırlayın. Plansız gelen olduysa aşağıdan ekleyin." /> : (
        <ul className="dj-draft-list">
          {work.map((x) => (
            <li key={x.shift.id}>
              <span><strong>{x.shift.employeeName}</strong> · plan {span(x.shift)}{x.shift.temporary ? ` · ${x.shift.branchName}` : ''}<br />
                <span className="dj-small muted">{x.record ? `${x.record.statusLabel}${x.record.actualStart ? ` ${hm(x.record.actualStart)}` : ''}${x.record.actualEnd ? `–${hm(x.record.actualEnd)}` : ''}${x.record.lateMinutes ? ` · ${x.record.lateMinutes} dk geç` : ''}${x.record.earlyLeaveMinutes ? ` · ${x.record.earlyLeaveMinutes} dk erken çıkış` : ''}${x.record.netMinutes != null ? ` · net ${dur(x.record.netMinutes)}` : ''}` : 'Henüz teyit edilmedi'}{x.record?.centerChecked ? ' · merkez kontrol etti' : ''}</span>
              </span>
              <span className="row" style={{ gap: 6 }}>
                <StatusBadge tone={!x.record ? 'warning' : x.record.status === 'ABSENT' ? 'critical' : 'good'}>{x.record?.statusLabel ?? 'Teyit edilmedi'}</StatusBadge>
                {!x.record?.centerChecked ? <Button size="sm" onClick={() => setOpen({ shift: x.shift, record: x.record })}>{x.record ? 'Düzelt' : 'Gir'}</Button> : null}
              </span>
            </li>
          ))}
          {d.unplanned.map((x) => <li key={x.employeeId}><span><strong>{x.employeeName}</strong> · plansız<br /><span className="dj-small muted">{x.record?.statusLabel}</span></span></li>)}
        </ul>
      )}
      {leave.length ? <p className="dj-small muted" style={{ margin: 0 }}>İzinli: {leave.map((x) => `${x.shift.employeeName} (${x.shift.kindLabel.toLocaleLowerCase('tr-TR')})`).join(', ')}</p> : null}
      <Button size="sm" onClick={() => setOpen({ shift: null, record: null })}>Plansız çalışma ekle</Button>
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.shift ? `${open.shift.employeeName} · ${span(open.shift)}` : 'Plansız çalışma'}>
        {open ? <RecordForm date={d.date} shift={open.shift} record={open.record} team={d.team} onDone={async (t) => { setOpen(null); setMsg(t); await r.reload(); }} /> : null}
      </Dialog>
    </Card>
  );
}

function RecordForm({ date: day, shift, record, team, onDone }: { date: string; shift: ShiftRow | null; record: WorkRec | null; team: { id: string; name: string }[]; onDone: (t: string) => Promise<void> }) {
  const [status, setStatus] = useState<WorkRec['status']>(record?.status ?? 'WORKED');
  const [emp, setEmp] = useState('');
  const [start, setStart] = useState(hm(record?.actualStart ?? shift?.startsAt ?? null));
  const [end, setEnd] = useState(hm(record?.actualEnd ?? shift?.endsAt ?? null));
  const [brk, setBrk] = useState(String(record?.breakMinutes ?? shift?.breakMinutes ?? 0));
  const [note, setNote] = useState(record?.note ?? '');
  const timed = status === 'STARTED' || status === 'WORKED';
  const s = useSubmit(async (e: FormEvent) => {
    e.preventDefault();
    await api('/sube/calisma', { method: 'POST', json: { ...(shift ? { shiftId: shift.id } : { employeeId: emp, date: day }), status, ...(timed ? { start, ...(status === 'WORKED' ? { end } : {}), breakMinutes: Number(brk || 0) } : {}), note: note.trim() || null } });
    await onDone('Çalışma kaydedildi ve teyit edildi');
  });
  const opts = useMemo(() => [{ value: 'STARTED', label: 'İşe başladı' }, { value: 'WORKED', label: 'Çalıştı' }, { value: 'ABSENT', label: 'Gelmedi' }, { value: 'LEAVE', label: 'İzinli' }] as { value: WorkRec['status']; label: string }[], []);
  return (
    <form className="stack" onSubmit={s.run}>
      {!shift ? <Field label="Personel" required>{(id) => <select id={id} value={emp} onChange={(e) => setEmp(e.target.value)} required><SelectOptions items={team} placeholder="Seçin" /></select>}</Field> : null}
      <div className="dj-seg-scroll"><Segmented label="Durum" value={status} onChange={setStatus} options={opts} /></div>
      {timed ? (
        <div className="dj-form-row">
          <Field label="Gerçek başlangıç" required>{(id) => <input id={id} type="time" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
          {status === 'WORKED' ? <Field label="Gerçek bitiş" required>{(id) => <input id={id} type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />}</Field> : null}
          <Field label="Mola (dk)">{(id) => <input id={id} inputMode="numeric" value={brk} onChange={(e) => setBrk(e.target.value.replace(/\D/g, '').slice(0, 3))} />}</Field>
        </div>
      ) : null}
      <Field label="Açıklama" optional>{(id) => <input id={id} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
      {s.error ? <Alert tone="critical" title="Kaydedilemedi">{s.error.message}</Alert> : null}
      <Button type="submit" variant="primary" busy={s.busy} disabled={!shift && !emp}>Çalışmayı kaydet</Button>
    </form>
  );
}

// ------------------------------------------------------------------ Ara paket 09.25 / 09.28: görevler ve mesai talepleri

interface BoardTask { id: string; title: string; status: 'OPEN' | 'DONE' | 'PROBLEM' | 'CANCELLED'; date: string; note: string | null; employeeId: string | null; employeeName: string | null; linked: { type: string; id: string } | null; recurring: boolean; late: boolean; ownerless: boolean; assigneeState: string | null }
interface Board { enabled: boolean; businessDate?: string; team?: { id: string; name: string }[]; date?: string; attention?: BoardTask[]; today?: BoardTask[]; progress?: { done: number; total: number; problem: number }; rules?: { id: string; title: string; employeeName: string | null; date: string | null; weekdays: number[] }[] }
const TASK_STATUS: Record<BoardTask['status'], { tone: Tone; label: string }> = { OPEN: { tone: 'neutral', label: 'Açık' }, DONE: { tone: 'good', label: 'Tamamlandı' }, PROBLEM: { tone: 'warning', label: 'Sorun bildirildi' }, CANCELLED: { tone: 'neutral', label: 'İptal' } };
const why = (t: BoardTask) => [t.status === 'PROBLEM' ? 'Sorun bildirildi' : null, t.late ? 'Gecikti' : null, t.ownerless ? 'Sorumlusu yok' : null, t.assigneeState ? `Sorumlu bugün: ${t.assigneeState}` : null].filter(Boolean).join(' · ');

/** 09.28 Görevler: önce dikkat isteyenler (sorun, geciken, sorumlusuz, sorumlusu izinli), sonra bugünün listesi */
export function TasksView() {
  const r = useApi<Board>('/sube/gorevler');
  const [add, setAdd] = useState(false);
  const [moving, setMoving] = useState<BoardTask | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmEl, confirm] = useConfirm();
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const b = r.data;
  if (!b.enabled) return <Card title="Görevler"><EmptyState title="Görevler bu şubede kapalı" reason="Günlük görevleri merkez yöneticisi şube ayarlarından açar." /></Card>;
  const row = (t: BoardTask, attention: boolean) => (
    <li key={t.id}>
      <span><strong>{t.title}</strong>{t.recurring ? <span className="dj-small muted"> · tekrarlı</span> : null}<br />
        <span className="dj-small muted">{t.employeeName ?? 'Sorumlu yok'}{attention ? ` · ${date(t.date)}` : ''}{t.note ? ` · Not: ${t.note}` : ''}</span>
        {attention ? <><br /><span className="dj-small">{why(t)}</span></> : null}
      </span>
      <span className="dj-task-act">
        <StatusBadge tone={TASK_STATUS[t.status].tone}>{TASK_STATUS[t.status].label}</StatusBadge>
        {t.status !== 'DONE' && !t.linked ? <Button size="sm" onClick={() => setMoving(t)}>Sorumluyu değiştir</Button> : null}
      </span>
    </li>
  );
  return (
    <div className="stack">
      {confirmEl}
      {msg ? <Alert tone="good" title={msg} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card id="dikkat-gorevler" title="Dikkat isteyen görevler" subtitle="Sorun bildirilen, geciken, sorumlusu olmayan veya sorumlusu bugün çalışmayan görevler. Görevler kendiliğinden başkasına aktarılmaz.">
        {b.attention!.length ? <ul className="dj-task-list">{b.attention!.map((t) => row(t, true))}</ul> : <p className="dj-small muted" style={{ margin: 0 }}>Dikkat isteyen görev yok.</p>}
      </Card>
      <Card id="bugun-gorevler" title={`Bugünün görevleri ${b.progress!.done}/${b.progress!.total}`} actions={<Button variant="primary" size="sm" onClick={() => setAdd(true)}>Görev ekle</Button>}>
        {b.today!.length ? <ul className="dj-task-list">{b.today!.map((t) => row(t, false))}</ul> : <EmptyState title="Bugün için görev yok" reason="“Görev ekle” ile tek seferlik veya haftanın belirli günlerinde tekrarlanan görev tanımlayın." action={<Button onClick={() => setAdd(true)}>Görev ekle</Button>} />}
      </Card>
      {b.rules!.length ? (
        <Card title="Planlı görevler" subtitle="Tek seferlik ve haftanın günlerinde tekrarlanan görevler. Durdurulan görev yeni gün için oluşmaz.">
          <ul className="dj-task-list">
            {b.rules!.map((x) => (
              <li key={x.id}><span>{x.title}<br /><span className="dj-small muted">{x.employeeName ?? 'Sorumlu yok'} · {x.date ? date(x.date) : x.weekdays.map((w) => DAY[w - 1]).join(', ')}</span></span>
                <Button size="sm" onClick={async () => { if (!(await confirm({ title: `“${x.title}” durdurulsun mu?`, message: 'Yarından itibaren yeni görev oluşmaz. Bugünkü görev ve geçmiş korunur.', undo: 'Gerekirse görevi yeniden ekleyebilirsiniz.', confirmLabel: 'Görevi durdur' }))) return; await api(`/sube/gorevler/kural/${x.id}/durdur`, { method: 'POST', json: {} }); setMsg('Görev durduruldu'); await r.reload(); }}>Durdur</Button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Dialog open={add} onClose={() => setAdd(false)} title="Görev ekle">
        {add ? <TaskForm team={b.team!} today={b.businessDate!} onDone={async () => { setAdd(false); setMsg('Görev eklendi'); await r.reload(); }} /> : null}
      </Dialog>
      <Dialog open={!!moving} onClose={() => setMoving(null)} title="Sorumluyu değiştir">
        {moving ? (
          <form className="stack" onSubmit={async (e) => { e.preventDefault(); const v = (new FormData(e.currentTarget).get('emp') as string) || null; await api(`/sube/gorevler/${moving.id}`, { method: 'PUT', json: { employeeId: v } }); setMoving(null); setMsg('Sorumlu değiştirildi'); await r.reload(); }}>
            <p style={{ margin: 0 }}><strong>{moving.title}</strong></p>
            <Field label="Yeni sorumlu">{(id) => <select id={id} name="emp" defaultValue={moving.employeeId ?? ''}><option value="">Sorumlu yok</option>{b.team!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
            <Button variant="primary" type="submit">Sorumluyu kaydet</Button>
          </form>
        ) : null}
      </Dialog>
    </div>
  );
}

function TaskForm({ team, today, onDone }: { team: { id: string; name: string }[]; today: string; onDone: () => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [emp, setEmp] = useState('');
  const [mode, setMode] = useState<'once' | 'weekly'>('once');
  const [day, setDay] = useState(today);
  const [days, setDays] = useState<number[]>([]);
  const s = useSubmit(async (f: () => Promise<void>) => f());
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void s.run(async () => { await api('/sube/gorevler', { method: 'POST', json: { title, employeeId: emp || null, date: mode === 'once' ? day : null, weekdays: mode === 'weekly' ? days : [] } }); await onDone(); }); }}>
      <Field label="Görev" required hint="Örnek: Bar dolabını kontrol et">{(id) => <input id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />}</Field>
      <Field label="Sorumlu" optional>{(id) => <select id={id} value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Sorumlu yok (sonra atanır)</option>{team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
      <Segmented label="Ne zaman?" value={mode} onChange={setMode} options={[{ value: 'once', label: 'Tek sefer' }, { value: 'weekly', label: 'Haftanın günleri' }]} />
      {mode === 'once' ? <Field label="Tarih" required>{(id) => <input id={id} type="date" min={today} value={day} onChange={(e) => setDay(e.target.value)} required />}</Field> : (
        <fieldset className="dj-checks">
          <legend className="dj-small" style={{ marginBottom: 6 }}>Günler</legend>
          {DAY.map((d, i) => <label key={d}><input type="checkbox" checked={days.includes(i + 1)} onChange={(e) => setDays(e.target.checked ? [...days, i + 1] : days.filter((x) => x !== i + 1))} /> {d}</label>)}
        </fieldset>
      )}
      {s.error ? <Alert tone="critical" title="Görev eklenemedi">{s.error.message}</Alert> : null}
      <Button variant="primary" type="submit" busy={s.busy} disabled={mode === 'weekly' && !days.length}>Görevi ekle</Button>
    </form>
  );
}

interface Corr { id: string; employeeId: string; employeeName: string; kindLabel: string; claimedStart: string | null; claimedEnd: string | null; prevStart: string | null; prevEnd: string | null; reason: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; statusLabel: string; requestedAt: string; canDecide: boolean; decisionNote: string | null }
const CORR_TONE: Record<Corr['status'], Tone> = { PENDING: 'warning', APPROVED: 'good', REJECTED: 'critical' };
const hmOr = (x: string | null) => (x ? `${date(x.slice(0, 10))} ${x.slice(11, 16)}` : '—');

/** 09.25 Mesai talepleri: ekipten gelen saat düzeltmeleri. Kendi talebine ve kendi açtığı talebe karar verilemez. */
export function RequestsView() {
  const r = useApi<{ items: Corr[]; team: { id: string; name: string }[] }>('/sube/mesai-talepleri');
  const [msg, setMsg] = useState<{ tone: Tone; text: string } | null>(null);
  const [forOther, setForOther] = useState(false);
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const decide = async (c: Corr, approve: boolean) => {
    try { await api(`/sube/mesai-talepleri/${c.id}/karar`, { method: 'POST', json: { approve } }); setMsg({ tone: 'good', text: approve ? `${c.employeeName} talebi onaylandı ve kayda işlendi` : `${c.employeeName} talebi reddedildi` }); await r.reload(); }
    catch (e) { setMsg({ tone: 'critical', text: e instanceof ApiError ? e.message : 'Karar kaydedilemedi' }); }
  };
  const pending = r.data.items.filter((c) => c.status === 'PENDING');
  const done = r.data.items.filter((c) => c.status !== 'PENDING');
  const line = (c: Corr) => (
    <span><strong>{c.employeeName}</strong> · {c.kindLabel}<br />
      <span className="dj-small">İstenen: {[c.claimedStart ? `başlangıç ${hmOr(c.claimedStart)}` : null, c.claimedEnd ? `bitiş ${hmOr(c.claimedEnd)}` : null].filter(Boolean).join(', ')}{c.prevStart || c.prevEnd ? ` · Kayıtta: ${hmOr(c.prevStart)}–${c.prevEnd ? c.prevEnd.slice(11, 16) : '—'}` : ''}</span><br />
      <span className="dj-small muted">Gerekçe: {c.reason}</span>
    </span>
  );
  return (
    <div className="stack">
      {msg ? <Alert tone={msg.tone} title={msg.text} action={<button className="dj-linklike" onClick={() => setMsg(null)}>Kapat</button>} /> : null}
      <Card title="Bekleyen mesai talepleri" subtitle="Talep onaylanınca çalışma kaydına işlenir. Kendi talebinize ve sizin açtığınız talebe merkez karar verir." actions={<Button size="sm" onClick={() => setForOther(true)}>Personel için talep aç</Button>}>
        {pending.length ? (
          <ul className="dj-task-list">
            {pending.map((c) => (
              <li key={c.id}>{line(c)}
                {c.canDecide ? <span className="dj-task-act"><Button size="sm" variant="primary" onClick={() => void decide(c, true)}>Onayla</Button><Button size="sm" onClick={() => void decide(c, false)}>Reddet</Button></span> : <StatusBadge tone="info">Merkez karar verecek</StatusBadge>}
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Bekleyen talep yok" reason="Ekipten saat düzeltme talebi gelince burada görünür." />}
      </Card>
      {done.length ? (
        <Card title="Son 14 gün">
          <ul className="dj-task-list">{done.map((c) => <li key={c.id}>{line(c)}<StatusBadge tone={CORR_TONE[c.status]}>{c.statusLabel}</StatusBadge></li>)}</ul>
        </Card>
      ) : null}
      <Dialog open={forOther} onClose={() => setForOther(false)} title="Personel için mesai talebi">
        {forOther ? <OnBehalfForm team={r.data.team} onDone={async () => { setForOther(false); setMsg({ tone: 'good', text: 'Talep merkeze gönderildi' }); await r.reload(); }} /> : null}
      </Dialog>
    </div>
  );
}

/** Telefonu olmayan veya konumu doğrulanamayan personel için: kayıt doğrudan açılmaz, merkez onayına gider */
function OnBehalfForm({ team, onDone }: { team: { id: string; name: string }[]; onDone: () => Promise<void> }) {
  const [v, setV] = useState({ employeeId: '', kind: 'BOTH' as 'START' | 'END' | 'BOTH', date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' }), start: '', end: '', reason: '' });
  const s = useSubmit(async (f: () => Promise<void>) => f());
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void s.run(async () => { await api('/sube/mesai-talepleri', { method: 'POST', json: { employeeId: v.employeeId, kind: v.kind, date: v.date, start: v.kind !== 'END' ? v.start || null : null, end: v.kind !== 'START' ? v.end || null : null, reason: v.reason } }); await onDone(); }); }}>
      <p className="dj-small muted" style={{ margin: 0 }}>Talep mesaiyi doğrudan açmaz; merkez onaylayınca kayda işlenir.</p>
      <Field label="Personel" required>{(id) => <select id={id} value={v.employeeId} onChange={(e) => setV({ ...v, employeeId: e.target.value })} required><SelectOptions items={team} placeholder="Personel seçin" /></select>}</Field>
      <Segmented label="Ne girilecek?" value={v.kind} onChange={(kind) => setV({ ...v, kind })} options={[{ value: 'START', label: 'Başlangıç' }, { value: 'END', label: 'Bitiş' }, { value: 'BOTH', label: 'İkisi de' }]} />
      <div className="dj-form-row">
        <Field label="Gün" required>{(id) => <input id={id} type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} required />}</Field>
        {v.kind !== 'END' ? <Field label="Başlangıç" required>{(id) => <input id={id} type="time" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} required />}</Field> : null}
        {v.kind !== 'START' ? <Field label="Bitiş" required>{(id) => <input id={id} type="time" value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} required />}</Field> : null}
      </div>
      <Field label="Gerekçe" required hint="Örnek: Telefonu yok, 09.00'da işe başladı.">{(id) => <textarea id={id} rows={2} maxLength={300} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} required />}</Field>
      {s.error ? <Alert tone="critical" title="Talep gönderilemedi">{s.error.message}</Alert> : null}
      <Button variant="primary" type="submit" busy={s.busy}>Talebi merkeze gönder</Button>
    </form>
  );
}
