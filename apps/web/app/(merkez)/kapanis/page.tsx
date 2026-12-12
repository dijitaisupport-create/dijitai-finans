'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime, monthName } from '@/lib/format';
import { Alert, Button, Card, ErrorState, Field, Loading, Money, PageHeader, ProcedureNote, StatusBadge, useConfirm } from '@/components/ui';
import { bizName, useMeta } from '@/components/shell/meta';

interface CheckRow { key: string; label: string; count: number; amount?: string | null; href: string; detail?: string[] }
interface Biz { businessId: string; locked: { at: string; by: string | null } | null; openTotal: number; checks: CheckRow[] }
interface Closing { month: string; ended: boolean; canLock: boolean; businesses: Biz[] }

const openChecks = (b: Biz) => b.checks.filter((c) => c.count > 0).length;
const shiftMonth = (m: string, d: number) => {
  const [y, mm] = m.split('-').map(Number);
  const t = new Date(Date.UTC(y, mm - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
};

export default function ClosingPage() {
  const meta = useMeta();
  const [month, setMonth] = useState('');
  const { data, error, loading, reload } = useApi<Closing>(`/donemler/kapanis${month ? `?month=${month}` : ''}`);
  const m = data?.month ?? month;
  const [confirmEl, confirm] = useConfirm();
  const lock = useSubmit(async (businessId: string) => {
    await api('/donemler/kilitle', { method: 'POST', json: { businessId, month: m } });
    await reload();
  });
  const askLock = async (b: Biz) => {
    const ok = await confirm({
      title: 'Ayı kilitle',
      confirmLabel: 'Ayı kilitle',
      message: (
        <>
          <p style={{ margin: 0 }}><strong>{bizName(meta, b.businessId)}</strong> için <strong>{monthName(m)}</strong> dönemine artık yeni kayıt, düzeltme veya ters kayıt girilemez.</p>
          {openChecks(b) ? <p style={{ margin: '8px 0 0' }}>Bu işletmede <strong>{openChecks(b)}</strong> kontrolde açık iş görünüyor. Kilitlemeden önce kapatmanız önerilir.</p> : null}
          {!data?.ended ? <p style={{ margin: '8px 0 0' }}>Bu ay henüz bitmedi.</p> : null}
        </>
      ),
      undo: 'Kilit ekrandan açılamaz. Kilitli aya ait düzeltme, açık bir sonraki ayda gerekçeli kayıtla yapılır.',
    });
    if (ok) void lock.run(b.businessId);
  };
  return (
    <>
      <PageHeader title="Ay kapanışı" description="Ayı kilitlemeden önce her işletmede açık kalan işleri tek listede görün. Sayılar ilgili ekrana götürür." />
      <ProcedureNote>
        <ol>
          <li>Ay bittiğinde bütün banka ekstrelerini, kasa sayımlarını ve faturaları girin.</li>
          <li>Bu listede her satırı sıfıra indirin. Satıra tıklayınca ilgili ekran açılır.</li>
          <li>Rakamları banka ve Luca ile karşılaştırdıktan sonra ayı kilitleyin. Kilitli aya kayıt girilemez.</li>
        </ol>
      </ProcedureNote>
      <form className="dj-filters" onSubmit={(e) => e.preventDefault()}>
        <Field label="Ay">{(id) => (
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" type="button" aria-label="Önceki ay" onClick={() => m && setMonth(shiftMonth(m, -1))}>‹</Button>
            <input id={id} type="month" value={m} onChange={(e) => setMonth(e.target.value)} style={{ maxWidth: 180 }} />
            <Button size="sm" type="button" aria-label="Sonraki ay" onClick={() => m && setMonth(shiftMonth(m, 1))}>›</Button>
          </div>
        )}</Field>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorState error={error} onRetry={reload} /> : data ? (
        <div className="stack">
          {!data.ended ? <Alert tone="info" title={`${monthName(data.month)} henüz bitmedi`}>Sayılar bugüne kadarki durumu gösterir.</Alert> : null}
          {lock.error ? <Alert tone="critical" title="Ay kilitlenemedi">{lock.error.message}</Alert> : null}
          <div className="dj-closing-grid">
            {data.businesses.map((b) => (
              <Card
                key={b.businessId}
                title={bizName(meta, b.businessId)}
                subtitle={b.locked ? `Kilitlendi · ${dateTime(b.locked.at)}${b.locked.by ? ` · ${b.locked.by}` : ''}` : openChecks(b) ? `${openChecks(b)} kontrolde açık iş var` : 'Açık iş yok'}
                actions={b.locked ? <StatusBadge tone="good">Kilitli</StatusBadge> : data.canLock ? <Button size="sm" variant={b.openTotal ? 'secondary' : 'primary'} busy={lock.busy} onClick={() => void askLock(b)}>Ayı kilitle</Button> : <StatusBadge tone={b.openTotal ? 'warning' : 'good'}>{b.openTotal ? 'Açık iş var' : 'Hazır'}</StatusBadge>}
              >
                <ul className="dj-check-list">
                  {b.checks.map((c) => (
                    <li key={c.key} data-open={c.count > 0 || undefined}>
                      <span aria-hidden className="dj-check-icon">{c.count > 0 ? '!' : '✓'}</span>
                      <span className="dj-check-label">
                        {c.count > 0 ? <Link href={c.href}>{c.label}</Link> : c.label}
                        {c.detail?.length ? <span className="muted"> · {c.detail.join(', ')}</span> : null}
                      </span>
                      <span className="num">{c.amount ? <Money value={c.amount} /> : c.count > 0 ? c.count.toLocaleString('tr-TR') : <span className="sr-only">Tamam</span>}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </div>
      ) : null}
      {confirmEl}
    </>
  );
}
