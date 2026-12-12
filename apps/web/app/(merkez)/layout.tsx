'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, type Me } from '@/lib/hooks';
import { ROLE_LABEL } from '@/lib/format';
import { Button, ErrorState, Loading } from '@/components/ui';
import { Meta, MetaContext, MetaReloadContext } from '@/components/shell/meta';
import { Brandmark, ThemeSelect } from '@/components/brand';

const NAV: { group: string; items: { href: string; label: string; adminOnly?: boolean }[] }[] = [
  { group: 'Genel bakış', items: [{ href: '/gunluk-ozet', label: 'Günlük özet' }, 
    { href: '/panel', label: 'Grup Finans Paneli' },
    { href: '/karsilastirma', label: 'Aylık karşılaştırma' },
    { href: '/butce', label: 'Bütçe' },
    { href: '/sube-karliligi', label: 'Şube kârlılığı' },
    { href: '/ozet', label: 'Patron Özeti önizleme', adminOnly: true },
  ] },
  { group: 'İşlemler', items: [
    { href: '/hareketler', label: 'Gelir ve gider' },
    { href: '/hesaplar', label: 'Banka ve kasa' },
    { href: '/borc-alacak', label: 'Borç ve alacak' },
    { href: '/kiralar', label: 'Kiralar' },
    { href: '/masraf-kartlari', label: 'Masraf kartları' },
    { href: '/e-fatura', label: 'e-Fatura' },
    { href: '/nakit-tahmini', label: 'Nakit tahmini' },
    { href: '/krediler', label: 'Krediler' },
    { href: '/transferler', label: 'Para transferleri' },
    { href: '/aktarim', label: 'Veri aktarımı' },
  ] },
  { group: 'Kontrol', items: [{ href: '/mutabakat', label: 'Kontrol ve mutabakat' }, { href: '/gun-sonu', label: 'Gün sonu' }, { href: '/grup-ici', label: 'Grup içi işlemler' }, { href: '/belgeler', label: 'Eksik belgeler' }, { href: '/duzeltmeler', label: 'Düzeltme geçmişi' }, { href: '/kapanis', label: 'Ay kapanışı' }] },
  { group: 'Tanımlar', items: [
    { href: '/kurulum', label: 'Kurulum rehberi' },
    { href: '/isletmeler', label: 'İşletme ve şubeler' },
    { href: '/cariler', label: 'Cariler' },
    { href: '/personel', label: 'Personel' },
    { href: '/gider-kalemleri', label: 'Gider kalemleri' },
    { href: '/kullanicilar', label: 'Kullanıcılar', adminOnly: true },
  ] },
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
        <Brandmark width={88} />
        <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="ana-menu">{open ? 'Menüyü kapat' : 'Menü'}</Button>
      </div>
      <div className="shell">
        <nav className="nav" id="ana-menu" data-open={open} aria-label="Ana menü">
          <div className="brand">
            <Brandmark width={96} />
            <small>{meta.data!.group?.name ?? 'Grup tanımlanmadı'}</small>
          </div>
          {NAV.map((g) => {
            const items = g.items.filter((n) => !n.adminOnly || me.data!.user.role === 'CENTER_ADMIN');
            return items.length ? (
              <div key={g.group} role="group" aria-label={g.group}>
                <div className="nav-group" aria-hidden>{g.group}</div>
                {items.map((n) => (
                  <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={path === n.href || path.startsWith(`${n.href}/`) ? 'page' : undefined}>{n.label}</Link>
                ))}
              </div>
            ) : null;
          })}
          <div className="spacer" />
          <details className="who">
            <summary>
              <span className="who-avatar" aria-hidden>{me.data.user.name.trim().charAt(0).toLocaleUpperCase('tr-TR')}</span>
              <span className="who-name"><strong>{me.data.user.name}</strong><span>{ROLE_LABEL[me.data.user.role]}</span></span>
            </summary>
            <div className="who-menu">
              <ThemeSelect />
              <button className="dj-btn" data-size="sm" onClick={logout}>Çıkış yap</button>
            </div>
          </details>
        </nav>
        <main className="main" id="icerik">{children}</main>
      </div>
      </MetaReloadContext.Provider>
    </MetaContext.Provider>
  );
}
