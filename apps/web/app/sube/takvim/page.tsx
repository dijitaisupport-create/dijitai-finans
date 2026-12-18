'use client';
import { useApi } from '@/lib/hooks';
import { date } from '@/lib/format';
import { Card, EmptyState, ErrorState, Loading, StatusBadge, type Tone } from '@/components/ui';
import { StaffPage } from '../mobile';

type DayState = 'WORK' | 'LEAVE' | 'OFF' | 'UNPLANNED' | 'WORKING';
interface Cal {
  weeks: { weekStart: string; published: boolean; days: { date: string; today: boolean; state: DayState; stateLabel: string; shifts: { kind: string; kindLabel: string; start: string | null; end: string | null; branchName: string; temporary: boolean }[] }[] }[];
  next: { date: string; start: string; end: string; branchName: string } | null;
  leaves: { date: string; kindLabel: string }[];
}
const DAY = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const TONE: Record<DayState, Tone> = { WORK: 'neutral', WORKING: 'good', LEAVE: 'info', OFF: 'neutral', UNPLANNED: 'warning' };

/** 09.24 Takvimim: yayımlanmış bu ve gelecek hafta. Konum istenmez; şube dışında da açılır. */
export default function CalendarPage() {
  const r = useApi<Cal>('/benim/takvim');
  return (
    <StaffPage title="Takvimim" description="Yayımlanmış vardiyalarınız, izin günleriniz ve geçici görevlendirmeleriniz">
      <ErrorState error={r.error} onRetry={r.reload} />
      {r.loading && !r.data ? <Loading /> : null}
      {r.data ? (
        <>
          <Card title="Sonraki vardiyam">
            {r.data.next ? <p style={{ margin: 0 }}><strong>{date(r.data.next.date)}</strong> · {r.data.next.start}–{r.data.next.end} · {r.data.next.branchName}</p> : <p className="muted" style={{ margin: 0 }}>Yayımlanmış yeni vardiyanız yok.</p>}
            {r.data.leaves.length ? <p className="dj-small muted" style={{ margin: 0 }}>İzin günleriniz: {r.data.leaves.map((l) => `${date(l.date)} (${l.kindLabel})`).join(', ')}</p> : null}
          </Card>
          {r.data.weeks.map((w, i) => (
            <Card key={w.weekStart} title={i === 0 ? 'Bu hafta' : 'Gelecek hafta'} subtitle={`${date(w.weekStart)} haftası`}>
              {w.published ? (
                <div>
                  {w.days.map((d, j) => (
                    <div className="dj-cal-day" key={d.date} data-today={d.today || undefined}>
                      <span><strong>{DAY[j]}</strong> <span className="dj-small muted">{date(d.date)}</span><br />
                        <span className="dj-small">{d.shifts.filter((s) => s.kind === 'WORK').map((s) => `${s.start}–${s.end}${s.temporary ? ` · ${s.branchName} (geçici)` : ''}`).join(' ve ')}</span>
                      </span>
                      <StatusBadge tone={TONE[d.state]}>{d.stateLabel}</StatusBadge>
                    </div>
                  ))}
                </div>
              ) : <EmptyState title="Program henüz yayımlanmadı" reason="Şube yöneticiniz haftalık programı yayımlayınca burada görünür." />}
            </Card>
          ))}
        </>
      ) : null}
    </StaffPage>
  );
}
