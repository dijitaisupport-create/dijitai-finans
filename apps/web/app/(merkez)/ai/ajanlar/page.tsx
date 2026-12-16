'use client';
import Link from 'next/link';
import { useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Card, ErrorState, Loading, PageHeader, StatusBadge } from '@/components/ui';

interface AgentRow {
  agent: string; name: string; does: string; needsPayroll?: boolean; available: boolean; open: number;
  lastRun: { at: string; status: 'OK' | 'FAILED'; durationMs: number | null; notes: string[]; error: string | null } | null;
}

/** Dijitai AI › Akıllı ajanlar: her denetçinin ne yaptığı, son çalışması, açık bulgusu ve veri notları */
export default function AgentsPage() {
  const { data, error, loading, reload } = useApi<{ agents: AgentRow[] }>('/ai/ajanlar');
  return (
    <>
      <PageHeader title="Akıllı ajanlar" description="Her denetçi belirli kuralları her sabah kendiliğinden kontrol eder. Bulgular yalnız öneridir; hiçbir kayıt, ödeme veya yetki değişikliği yapmaz." />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <Card>
          <ul className="dj-int-list">
            {data.agents.map((a) => (
              <li key={a.agent} className="dj-int-item">
                <div className="dj-int-head">
                  <h3 className="dj-int-name">{a.name}</h3>
                  {!a.available ? <StatusBadge tone="neutral">Bordro izni gerekir</StatusBadge> : !a.lastRun ? <StatusBadge tone="neutral">Henüz çalışmadı</StatusBadge> : a.lastRun.status === 'OK' ? <StatusBadge tone="good">Çalıştı</StatusBadge> : <StatusBadge tone="critical">Çalışamadı</StatusBadge>}
                </div>
                <p className="dj-small" style={{ margin: 0 }}>{a.does}</p>
                <p className="dj-small muted" style={{ margin: 0 }}>
                  {a.lastRun ? `Son çalışma ${dateTime(a.lastRun.at)}` : 'Son çalışma yok'}
                  {a.available ? <> · <Link href={`/ai/bulgular?ajan=${a.agent}`}>{a.open} açık bulgu</Link></> : null}
                </p>
                {a.lastRun?.error ? <p className="dj-small" style={{ margin: 0 }}>Hata: {a.lastRun.error}</p> : null}
                {a.available && a.lastRun?.notes.length ? (
                  <ul className="dj-small muted" style={{ margin: 0, paddingLeft: 18 }}>{a.lastRun.notes.slice(0, 5).map((n, i) => <li key={i}>{n}</li>)}</ul>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
