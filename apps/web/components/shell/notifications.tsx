'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '@/lib/api';
import { useApi, useSubmit } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Button, Dialog, EmptyState, ErrorState, Loading, StatusBadge } from '@/components/ui';

export interface NotificationItem {
  id: string;
  kind: 'DUE_REMINDER' | 'OVERDUE' | 'ESCALATION' | 'EXPECTED_INVOICE' | 'DIGEST' | 'TEST';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  href: string | null;
  createdAt: string;
  read: boolean;
  resolved: boolean;
}
const KIND: Record<NotificationItem['kind'], string> = {
  DUE_REMINDER: 'Vade hatırlatması',
  OVERDUE: 'Gecikme',
  ESCALATION: 'Yöneticiye bildirim',
  EXPECTED_INVOICE: 'Beklenen fatura',
  DIGEST: 'Yönetici özeti',
  TEST: 'Deneme',
};
const TONE = { info: 'info', warning: 'warning', critical: 'critical' } as const;
const POLL_MS = 120_000;

/** Bildirim sayacı ve listesi. Liste yalnız açıldığında yüklenir; sayaç sayfa görünürken iki dakikada bir yenilenir. */
export function NotificationBell({ variant = 'nav' }: { variant?: 'nav' | 'top' }) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api<{ unread: number }>('/bildirimler/sayac').then((r) => alive && setUnread(r.unread), () => undefined);
    };
    load();
    const t = window.setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', load);
    };
  }, [open]);
  const label = unread ? `Bildirimler, ${unread} okunmamış` : 'Bildirimler';
  return (
    <>
      <button type="button" className="dj-bell" data-variant={variant} aria-label={label} title={label} onClick={() => setOpen(true)}>
        <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
        {variant === 'nav' ? <span className="dj-bell-text">Bildirimler</span> : null}
        {unread ? <span className="dj-bell-count" aria-hidden>{unread > 99 ? '99+' : unread}</span> : null}
      </button>
      {/* Pencere yan menünün dışına (body) taşınır; menü renkleri pencereye karışmaz */}
      {open ? createPortal(<NotificationDialog onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

function NotificationDialog({ onClose }: { onClose: () => void }) {
  const [all, setAll] = useState(false);
  const d = useApi<{ unread: number; items: NotificationItem[] }>(`/bildirimler${all ? '?durum=tumu' : ''}`);
  const mark = useSubmit(async (id: string) => {
    await api(`/bildirimler/${id}/okundu`, { method: 'POST' });
    await d.reload();
  });
  const markAll = useSubmit(async () => {
    await api('/bildirimler/tumunu-oku', { method: 'POST' });
    await d.reload();
  });
  const go = (n: NotificationItem) => {
    if (!n.read) void api(`/bildirimler/${n.id}/okundu`, { method: 'POST' }).catch(() => undefined);
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title="Bildirimler">
      <div className="dj-notif-bar">
        <label className="dj-notif-toggle"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Kapananları da göster</label>
        {d.data?.unread ? <Button size="sm" onClick={() => void markAll.run()} busy={markAll.busy}>Tümünü okundu say</Button> : null}
        <Link href="/bildirimler" onClick={onClose}>Tercihler ve geçmiş</Link>
      </div>
      {d.error ? <ErrorState error={d.error} onRetry={d.reload} /> : !d.data ? <Loading /> : !d.data.items.length ? (
        <EmptyState title="Bildirim yok" reason="Vadesi yaklaşan veya geçen ödeme, gelmeyen fatura ya da yönetici özeti olduğunda burada görünür." />
      ) : (
        <ul className="dj-notif-list">
          {d.data.items.map((n) => (
            <li key={n.id} data-unread={!n.read || undefined} data-resolved={n.resolved || undefined}>
              <div className="dj-notif-head">
                <StatusBadge tone={n.resolved ? 'neutral' : TONE[n.severity]}>{n.resolved ? 'Kapandı' : KIND[n.kind]}</StatusBadge>
                <span className="muted" style={{ fontSize: 12 }}>{dateTime(n.createdAt)}</span>
              </div>
              <strong className="dj-notif-title">{n.title}</strong>
              <p>{n.body}</p>
              <div className="dj-notif-actions">
                {n.href ? <Link className="dj-btn" data-size="sm" href={n.href} onClick={() => go(n)}>Aç</Link> : null}
                {!n.read ? <Button size="sm" variant="ghost" onClick={() => void mark.run(n.id)} disabled={mark.busy}>Okundu</Button> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
