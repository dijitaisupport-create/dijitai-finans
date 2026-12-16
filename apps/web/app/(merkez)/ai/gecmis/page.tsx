'use client';
import { useApi } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Card, EmptyState, ErrorState, Loading, PageHeader, StatusBadge } from '@/components/ui';
import { AGENT_NAME } from '../_parts';

interface History {
  runs: { id: string; agent: string; trigger: 'MANUAL' | 'SCHEDULE' | 'TEST'; status: 'OK' | 'FAILED'; startedAt: string; durationMs: number | null; detected: number; created: number; cleared: number; error: string | null; user: string | null }[];
  questions: { id: string; question: string; intent: string; answered: boolean; usedExternal: boolean; at: string; user: string | null }[];
}
const TRIGGER = { MANUAL: 'Elle', SCHEDULE: 'Sabah analizi', TEST: 'Deneme' } as const;

/** Dijitai AI › Analiz geçmişi: denetçi çalışmaları ve asistana sorulan sorular */
export default function AiHistoryPage() {
  const { data, error, loading, reload } = useApi<History>('/ai/gecmis');
  return (
    <>
      <PageHeader title="Analiz geçmişi" description="Denetçilerin ne zaman çalıştığı, kaç bulgu bulduğu ve asistana sorulan sorular. Yönetici bütün soruları, diğer kullanıcılar yalnız kendi sorularını görür." />
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          <Card title="Denetçi çalışmaları" subtitle="Son 100 çalışma">
            {!data.runs.length ? <EmptyState title="Henüz çalışma yok" reason="Denetçiler her sabah kendiliğinden çalışır; Günlük yönetici özetinden elle de çalıştırabilirsiniz." /> : (
              <div className="dj-table-wrap"><table className="dj-table">
                <thead><tr><th scope="col">Zaman</th><th scope="col">Denetçi</th><th scope="col">Başlatan</th><th scope="col">Sonuç</th><th scope="col" className="num">Bulunan</th><th scope="col" className="num">Yeni</th><th scope="col" className="num">Kapanan</th><th scope="col" className="num">Süre</th></tr></thead>
                <tbody>
                  {data.runs.map((r) => (
                    <tr key={r.id}>
                      <td>{dateTime(r.startedAt)}</td>
                      <td>{AGENT_NAME[r.agent] ?? r.agent}</td>
                      <td>{r.user ?? TRIGGER[r.trigger]}</td>
                      <td>{r.status === 'OK' ? <StatusBadge tone="good">Tamam</StatusBadge> : <span title={r.error ?? undefined}><StatusBadge tone="critical">Hata</StatusBadge></span>}</td>
                      <td className="num">{r.detected}</td>
                      <td className="num">{r.created}</td>
                      <td className="num">{r.cleared}</td>
                      <td className="num">{r.durationMs === null ? '—' : `${(r.durationMs / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} sn`}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Card>
          <Card title="Asistana sorulanlar" subtitle="Son 100 soru">
            {!data.questions.length ? <EmptyState title="Henüz soru sorulmadı" reason="Finans asistanı sekmesinden soru sorabilirsiniz." /> : (
              <div className="dj-table-wrap"><table className="dj-table">
                <thead><tr><th scope="col">Zaman</th><th scope="col">Kim</th><th scope="col">Soru</th><th scope="col">Sonuç</th></tr></thead>
                <tbody>
                  {data.questions.map((q) => (
                    <tr key={q.id}>
                      <td>{dateTime(q.at)}</td>
                      <td>{q.user ?? '—'}</td>
                      <td style={{ minWidth: 200 }}>{q.question}</td>
                      <td>{q.answered ? <StatusBadge tone="good">Yanıtlandı</StatusBadge> : <StatusBadge tone="neutral">Yanıtlanamadı</StatusBadge>}{q.usedExternal ? <span className="dj-small muted"> · yorumlu</span> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Card>
        </div>
      ) : null}
    </>
  );
}
