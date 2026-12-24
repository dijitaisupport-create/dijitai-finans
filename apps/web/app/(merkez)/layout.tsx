'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useApi, type Me } from '@/lib/hooks';
import { ROLE_LABEL } from '@/lib/format';
import { Button, ErrorState, Loading } from '@/components/ui';
import { Meta, MetaContext, MetaReloadContext } from '@/components/shell/meta';
import { Brandmark, ThemeSelect } from '@/components/brand';
import { NotificationBell } from '@/components/shell/notifications';
import { QuickActions } from '@/components/shell/quick-actions';

/**
 * Yan menü işe göre gruplanır. Aynı işin parçaları tek menü bağlantısında toplanır ve sayfanın üstünde sekme olarak
 * görünür (adresler değişmez, eski bağlantılar çalışır). Ayarlar grubu katlanır; açık bırakılması tarayıcıda hatırlanır.
 */
type Tab = { href: string; label: string; adminOnly?: boolean; perm?: string };
type NavItem = Tab & { tabs?: Tab[] };
const NAV: { group: string; collapsible?: boolean; items: NavItem[] }[] = [
  { group: 'Özet', items: [
    { href: '/gunluk-ozet', label: 'Günlük özet' },
    { href: '/ai', label: 'Dijitai AI', tabs: [
      { href: '/ai', label: 'Günlük yönetici özeti' },
      { href: '/ai/asistan', label: 'Finans asistanı' },
      { href: '/ai/bulgular', label: 'Finansal bulgular' },
      { href: '/ai/ajanlar', label: 'Akıllı ajanlar' },
      { href: '/ai/gecmis', label: 'Analiz geçmişi' },
      { href: '/ai/kontrol', label: 'AI kontrol merkezi', adminOnly: true },
    ] },
    { href: '/panel', label: 'Grup Finans Paneli' },
    { href: '/finansal-takvim', label: 'Finansal planlama', tabs: [
      { href: '/finansal-takvim', label: 'Finansal takvim' },
      { href: '/nakit-tahmini', label: 'Nakit tahmini' },
      { href: '/butce', label: 'Bütçe' },
      { href: '/basabas', label: 'Başa baş' },
      { href: '/senaryolar', label: 'Senaryolar' },
    ] },
    { href: '/karsilastirma', label: 'Raporlar', tabs: [
      { href: '/karsilastirma', label: 'Aylık karşılaştırma' },
      { href: '/karsilastirma/gelismis', label: 'Gelişmiş karşılaştırma' },
      { href: '/sube-karliligi', label: 'Şube kârlılığı' },
      { href: '/ozet', label: 'Patron Özeti önizleme', adminOnly: true },
    ] },
  ] },
  { group: 'Para', items: [
    { href: '/hesaplar', label: 'Banka ve kasa', tabs: [
      { href: '/hesaplar', label: 'Hesaplar' },
      { href: '/transferler', label: 'Para transferleri' },
    ] },
    { href: '/kasa-defteri', label: 'Kasa defteri', tabs: [
      { href: '/kasa-defteri', label: 'Kasa defteri' },
      { href: '/kasa-defteri/gunluk', label: 'Günlük kasa girişi' },
    ] },
    { href: '/hareketler', label: 'Gelir ve gider' },
    { href: '/cariler', label: 'Cari hesaplar' },
    { href: '/borc-alacak', label: 'Borç ve alacak' },
    { href: '/krediler', label: 'Krediler ve sermaye', tabs: [
      { href: '/krediler', label: 'Krediler' },
      { href: '/ortaklar', label: 'Ortaklar ve sermaye', perm: 'partners' },
    ] },
  ] },
  { group: 'Ödemeler ve faturalar', items: [
    { href: '/odenecekler', label: 'Faturalar ve masraflar', tabs: [
      { href: '/odenecekler', label: 'Ödenecekler' },
      { href: '/masraf-kartlari', label: 'Masraf kartları' },
      { href: '/gider-basliklari', label: 'Gider başlıkları' },
      { href: '/e-fatura', label: 'e-Fatura' },
      { href: '/mal-kabul', label: 'Mal kabulü' },
    ] },
    { href: '/kiralar', label: 'Kiralar' },
    { href: '/personel', label: 'Personel ve maaş', tabs: [
      { href: '/personel', label: 'Personel ve maaş' },
      { href: '/personel/kim-nerede', label: 'Kim Nerede' },
      { href: '/personel/puantaj', label: 'Puantaj' },
      { href: '/personel/gorevler', label: 'Görev tanımları' },
      { href: '/personel/mobil', label: 'Mobil personel', adminOnly: true },
      { href: '/personel/giris-kartlari', label: 'Hızlı giriş', adminOnly: true },
    ] },
  ] },
  { group: 'Kontrol', items: [
    { href: '/gun-sonu', label: 'Gün sonu' },
    { href: '/mutabakat', label: 'Ay sonu', tabs: [
      { href: '/mutabakat', label: 'Kontrol ve mutabakat' },
      { href: '/grup-ici', label: 'Grup içi işlemler' },
      { href: '/belgeler', label: 'Eksik belgeler' },
      { href: '/kapanis', label: 'Ay kapanışı' },
      { href: '/musavir-mutabakati', label: 'Müşavir mutabakatı' },
    ] },
    { href: '/sube-onaylari', label: 'Şube operasyonu', tabs: [
      { href: '/sube-onaylari', label: 'Masraf onayları' },
      { href: '/sube-gun-sonlari', label: 'Gün sonu ve nakit' },
      { href: '/holy-cup-master', label: 'Holy Cup gün cirosu' },
      { href: '/sube-belgeleri', label: 'Şube belgeleri' },
      { href: '/sube-performansi', label: 'Şube performansı' },
    ] },
    { href: '/duzeltmeler', label: 'Düzeltme geçmişi' },
  ] },
  { group: 'Ayarlar', collapsible: true, items: [
    { href: '/kurulum', label: 'Kurulum rehberi' },
    { href: '/isletmeler', label: 'İşletme ve şubeler', tabs: [
      { href: '/isletmeler', label: 'İşletme ve şubeler' },
      { href: '/sube-ayarlari', label: 'Şube ayarları ve QR giriş' },
    ] },
    { href: '/gider-kalemleri', label: 'Gider kalemleri' },
    { href: '/kontrol-ayarlari', label: 'Kontrol ve bildirim ayarları', tabs: [
      { href: '/kontrol-ayarlari', label: 'Kontrol ayarları' },
      { href: '/bildirimler', label: 'Bildirim merkezi' },
    ] },
    { href: '/entegrasyonlar', label: 'Entegrasyonlar', tabs: [
      { href: '/entegrasyonlar', label: 'Entegrasyon merkezi' },
      { href: '/aktarim', label: 'Veri aktarımı' },
      { href: '/entegrasyonlar/adisyon', label: 'Adisyon bağlantısı', adminOnly: true },
    ] },
    { href: '/kullanicilar', label: 'Kullanıcılar', adminOnly: true },
    { href: '/sistem-durumu', label: 'Sistem ve kabul testi', adminOnly: true, tabs: [
      { href: '/sistem-durumu', label: 'Sistem durumu' },
      { href: '/kabul-testi', label: 'Kullanıcı kabul testi' },
      { href: '/ocr-test-merkezi', label: 'Belge Okuma ve OCR Test Merkezi' },
    ] },
  ] },
];
const NAV_KEY = 'dj-nav-open';
const isActive = (path: string, href: string) => path === href || path.startsWith(`${href}/`);
/** Sekmelerden yalnız en uzun eşleşen etkin olur (/kasa-defteri ve /kasa-defteri/gunluk aynı anda seçili görünmez) */
const tabActive = (path: string, href: string, tabs: Tab[]) => isActive(path, href) && !tabs.some((o) => o.href !== href && o.href.length > href.length && isActive(path, o.href));
const itemActive = (path: string, n: NavItem) => (n.tabs ? n.tabs.some((t) => isActive(path, t.href)) : isActive(path, n.href));

export default function CenterLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try { return JSON.parse(window.localStorage.getItem(NAV_KEY) ?? '[]') as string[]; } catch { return []; }
  });
  const toggle = (g: string) => setExpanded((cur) => {
    const next = cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g];
    try { window.localStorage.setItem(NAV_KEY, JSON.stringify(next)); } catch { /* tarayıcı depolamayı engelliyorsa yalnız bu oturumda hatırlanır */ }
    return next;
  });
  const me = useApi<Me>('/auth/ben');
  const center = me.data ? me.data.user.role === 'CENTER_ADMIN' || me.data.user.role === 'FINANCE_STAFF' : false;
  const meta = useApi<Meta>(center ? '/meta' : null);
  // Dar ekranda sekme şeridi kayar: seçili sekme görünür alana getirilir (sayfa kaydırılmaz)
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = tabsRef.current;
    const a = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !a) return;
    const n = nav.getBoundingClientRect();
    const r = a.getBoundingClientRect();
    if (r.right > n.right || r.left < n.left) nav.scrollLeft += r.left - n.left - 12;
  }, [path, meta.data]);
  // Paket 09: şeritte sağda/solda gizli sekme varsa kenar solgunlaşır (kaydırılabilir olduğu anlaşılır)
  useEffect(() => {
    const nav = tabsRef.current;
    if (!nav) return;
    const mark = () => {
      nav.dataset.more = [nav.scrollLeft > 4 ? 'start' : '', nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 4 ? 'end' : ''].filter(Boolean).join(' ');
    };
    mark();
    nav.addEventListener('scroll', mark, { passive: true });
    window.addEventListener('resize', mark);
    return () => { nav.removeEventListener('scroll', mark); window.removeEventListener('resize', mark); };
  }, [path, meta.data]);
  useEffect(() => {
    // Patron özete, şube personeli şube paneline: merkez ekranları yalnız merkez ekibi içindir
    if (me.data && !center) window.location.replace(me.data.home);
  }, [me.data, center]);
  if (me.error) return <main className="main"><ErrorState error={me.error} onRetry={me.reload} /></main>;
  if (!me.data || !center || (!meta.data && !meta.error)) return <Loading />;
  if (meta.error) return <main className="main"><ErrorState error={meta.error} onRetry={meta.reload} /></main>;
  const isAdmin = me.data.user.role === 'CENTER_ADMIN';
  const section = NAV.flatMap((g) => g.items).find((n) => n.tabs && n.tabs.some((t) => isActive(path, t.href)));
  const logout = async () => {
    await api('/auth/cikis', { method: 'POST' });
    window.location.replace('/giris');
  };
  return (
    <MetaContext.Provider value={meta.data}>
      <MetaReloadContext.Provider value={() => void meta.reload()}>
      <div className="topbar">
        <Brandmark width={88} />
        <span className="topbar-actions"><QuickActions permissions={meta.data!.permissions} /><NotificationBell variant="top" />
        <Button size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="ana-menu" aria-label={open ? 'Menüyü kapat' : 'Menü'}><span aria-hidden className="topbar-menu-icon">{open ? '✕' : '☰'}</span><span className="topbar-menu-text" aria-hidden>{open ? 'Kapat' : 'Menü'}</span></Button></span>
      </div>
      <div className="shell">
        <nav className="nav" id="ana-menu" data-open={open} aria-label="Ana menü">
          <div className="brand">
            <Brandmark width={96} />
            <small>{meta.data!.group?.name ?? 'Grup tanımlanmadı'}</small>
            <NotificationBell />
          </div>
          {NAV.map((g) => {
            const items = g.items.filter((n) => !n.adminOnly || isAdmin);
            if (!items.length) return null;
            const current = items.some((n) => itemActive(path, n));
            const isOpen = !g.collapsible || current || expanded.includes(g.group);
            const id = `menu-${g.group.toLocaleLowerCase('tr-TR').replace(/\s+/g, '-')}`;
            return (
              <div key={g.group} role="group" aria-label={g.group} className="nav-section">
                {g.collapsible ? (
                  <button type="button" className="nav-group nav-toggle" aria-expanded={isOpen} aria-controls={id} onClick={() => toggle(g.group)} disabled={current} title={current ? 'Açık sayfa bu grupta' : undefined}>
                    <span>{g.group}</span>
                    <span aria-hidden className="nav-chevron">{isOpen ? '▾' : '▸'}</span>
                  </button>
                ) : <div className="nav-group" aria-hidden>{g.group}</div>}
                <div id={id} hidden={!isOpen}>
                  {items.map((n) => (
                    <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={itemActive(path, n) ? 'page' : undefined}>{n.label}</Link>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="spacer" />
          <details className="who">
            <summary>
              <span className="who-avatar" aria-hidden>{me.data.user.name.trim().charAt(0).toLocaleUpperCase('tr-TR')}</span>
              <span className="who-name"><strong>{me.data.user.name}</strong><span>{ROLE_LABEL[me.data.user.role]}</span></span>
            </summary>
            <div className="who-menu">
              <ThemeSelect />
              <Link className="dj-btn" data-size="sm" href="/hesabim" onClick={() => setOpen(false)}>Geçiş anahtarlarım</Link>
              <button className="dj-btn" data-size="sm" onClick={logout}>Çıkış yap</button>
            </div>
          </details>
        </nav>
        <main className="main" id="icerik">
          {section ? (
            <nav className="dj-tabs" ref={tabsRef} aria-label={`${section.label} bölümleri`}>
              {section.tabs!.filter((t) => (!t.adminOnly || isAdmin) && (!t.perm || meta.data!.permissions.includes(t.perm))).map((t) => (
                <Link key={t.href} href={t.href} aria-current={tabActive(path, t.href, section.tabs!) ? 'page' : undefined}>{t.label}</Link>
              ))}
            </nav>
          ) : null}
          {children}
        </main>
      </div>
      </MetaReloadContext.Provider>
    </MetaContext.Provider>
  );
}
