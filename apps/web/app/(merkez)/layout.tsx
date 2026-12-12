'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, type Me } from '@/lib/hooks';
import { ROLE_LABEL } from '@/lib/format';
import { Button, ErrorState, Loading } from '@/components/ui';
import { Meta, MetaContext, MetaReloadContext } from '@/components/shell/meta';

const NAV = [
  { href: '/panel', label: 'Grup Finans Paneli' },
  { href: '/kurulum', label: 'Kurulum rehberi' },
  { href: '/hareketler', label: 'Gelir ve gider' },
  { href: '/hesaplar', label: 'Banka ve kasa' },
  { href: '/transferler', label: 'Para transferleri' },
  { href: '/aktarim', label: 'Veri aktarımı' },
  { href: '/karsilastirma', label: 'Aylık karşılaştırma' },
  { href: '/mutabakat', label: 'Kontrol ve mutabakat' },
  { href: '/isletmeler', label: 'İşletme ve şubeler' },
  { href: '/ozet', label: 'Patron Özeti önizleme', adminOnly: true },
];

export default function CenterLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const me = useApi<Me>('/auth/ben');
  const meta = useApi<Meta>(me.data && me.data.user.role !== 'OWNER' ? '/meta' : null);
  useEffect(() => {
    if (me.data?.user.role === 'OWNER') window.location.replace('/ozet');
  }, [me.data]);
  if (me.error) return <main className="main"><ErrorState error={me.error} onRetry={me.reload} /></main>;
  if (!me.data || me.data.user.role === 'OWNER' || (!meta.data && !meta.error)) return <Loading />;
  if (meta.error) return <main className="main"><ErrorState error={meta.error} onRetry={meta.reload} /></main>;
  const logout = async () => {
    await api('/auth/cikis', { method: 'POST' });
    window.location.replace('/giris');
  };
  return (
    <MetaContext.Provider value={meta.data}>
      <MetaReloadContext.Provider value={() => void meta.reload()}>
      <div className="topbar">
        <strong>Dijitai Finans</strong>
        <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="ana-menu">{open ? 'Menüyü kapat' : 'Menü'}</Button>
      </div>
      <div className="shell">
        <nav className="nav" id="ana-menu" data-open={open} aria-label="Ana menü">
          <div className="brand">Dijitai Finans<small>{meta.data!.group?.name ?? 'Kontrol Merkezi'}</small></div>
          {NAV.filter((n) => !n.adminOnly || me.data!.user.role === 'CENTER_ADMIN').map((n) => (
            <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={path === n.href || path.startsWith(`${n.href}/`) ? 'page' : undefined}>{n.label}</Link>
          ))}
          <div className="spacer" />
          <div className="who">
            {me.data.user.name}
            <br />
            <span>{ROLE_LABEL[me.data.user.role]}</span>
            <div style={{ marginTop: 8 }}><button className="dj-btn" data-size="sm" onClick={logout}>Çıkış yap</button></div>
          </div>
        </nav>
        <main className="main" id="icerik">{children}</main>
      </div>
      </MetaReloadContext.Provider>
    </MetaContext.Provider>
  );
}
