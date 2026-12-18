'use client';
import { useApi } from '@/lib/hooks';
import { Card, EmptyState, ErrorState, Loading, StatusBadge } from '@/components/ui';
import { StaffPage } from '../mobile';

interface Resp { name: string; responsibilities: { id: string; name: string; kindLabel: string; branchName: string }[]; custody: { id: string; name: string }[] }

/** 09.27 Sorumluluklarım ve Zimmetlerim (yalnız okuma; değişiklik yöneticiden veya merkezden) */
export default function ResponsibilitiesPage() {
  const r = useApi<Resp>('/benim/sorumluluklar');
  return (
    <StaffPage title="Sorumluluklarım" description="Size verilen sorumluluklar ve zimmetinizdeki eşyalar">
      <ErrorState error={r.error} onRetry={r.reload} />
      {r.loading && !r.data ? <Loading /> : null}
      {r.data ? (
        <>
          <Card title="Sorumluluklarım">
            {r.data.responsibilities.length ? (
              <ul className="dj-task-list">{r.data.responsibilities.map((x) => <li key={x.id}><span>{x.name}<br /><span className="dj-small muted">{x.branchName}</span></span><StatusBadge tone="info">{x.kindLabel}</StatusBadge></li>)}</ul>
            ) : <EmptyState title="Tanımlı sorumluluğunuz yok" reason="Şube yöneticiniz veya merkez sorumluluk verdiğinde burada görünür." />}
          </Card>
          <Card title="Zimmetlerim" subtitle="Size teslim edilen eşyaların adları">
            {r.data.custody.length ? <ul className="dj-task-list">{r.data.custody.map((x) => <li key={x.id}>{x.name}</li>)}</ul> : <EmptyState title="Zimmet kaydı yok" reason="Size eşya teslim edildiğinde yöneticiniz buraya ekler. Eksik veya yanlışsa yöneticinize bildirin." />}
          </Card>
        </>
      ) : null}
    </StaffPage>
  );
}
