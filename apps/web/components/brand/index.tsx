'use client';
/**
 * Dijitai marka bileşenleri. Logo, kullanıcıdan alınan orijinal vektör dosyadan (assets/brand/dijitailogo.pdf)
 * dönüştürülmüş SVG'dir; yeniden çizilmez, renklendirilmez. Onaylı koyu zemin varyantı olmadığı için koyu zeminde
 * beyaz plaka üstünde gösterilir (DECISIONS.md).
 */
import { useSyncExternalStore } from 'react';

export const PRODUCT_NAME = 'Finans Kontrol Merkezi';
/** Logo yanında gösterilen kısa ürün adı (dijitai.tr/yonetim dizilimi: logo | Ürün) */
export const PRODUCT_SHORT = 'Finans';

const RATIO = 493 / 1292;

/**
 * tone="light": koyu zemin (lacivert menü) için "dijit" beyaz varyant — kullanıcı onayı 2026-12-12.
 * tone="auto": açık temada orijinal, koyu temada beyaz varyant (CSS ile seçilir).
 */
export function Logo({ width = 120, tone = 'dark' }: { width?: number; tone?: 'dark' | 'light' | 'auto' }) {
  const h = Math.round(width * RATIO);
  /* eslint-disable @next/next/no-img-element */
  if (tone === 'auto')
    return (
      <span className="dj-logo-auto">
        <img className="dj-logo dj-logo-on-light" src="/brand/dijitai-logo.svg" alt="Dijitai" width={width} height={h} />
        <img className="dj-logo dj-logo-on-dark" src="/brand/dijitai-logo-beyaz.svg" alt="Dijitai" width={width} height={h} />
      </span>
    );
  return <img className="dj-logo" src={tone === 'light' ? '/brand/dijitai-logo-beyaz.svg' : '/brand/dijitai-logo.svg'} alt="Dijitai" width={width} height={h} />;
  /* eslint-enable @next/next/no-img-element */
}

/** Logo + ince mor ayırıcı + ürün adı, logo ile eşit görsel yükseklikte. Erişilebilir adı "Dijitai Finans". */
export function Brandmark({ width = 112, tone = 'light', product = PRODUCT_SHORT }: { width?: number; tone?: 'dark' | 'light' | 'auto'; product?: string }) {
  const h = Math.round(width * RATIO);
  return (
    <span className="dj-brandmark" data-tone={tone} style={{ ['--dj-mark-h' as string]: `${h}px` }}>
      <Logo width={width} tone={tone} />
      <span className="dj-brandmark-sep" aria-hidden />
      <span className="dj-brandmark-product">{product}</span>
    </span>
  );
}

/** "Dijitai | Ürün Adı" metin yazımı: ayırıcı ince ve mor */
export function ProductName({ className, sep }: { className?: string; sep?: boolean }) {
  return (
    <span className={className}>
      <span className="visually-hidden">Dijitai </span>
      {sep ? <span className="dj-product-sep" aria-hidden>|</span> : null}
      {PRODUCT_NAME}
    </span>
  );
}

export type ThemePref = 'light' | 'dark' | 'system';
const KEY = 'dj-tema';

export function applyTheme(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/** İlk boyamadan önce çalışır: tema tercihi (hassas olmayan tek ayar) yerel depolamadan okunur */
export const THEME_BOOT = `try{var p=localStorage.getItem('${KEY}')||'light';var d=p==='dark'||(p==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light'}catch(e){}`;

const listeners = new Set<() => void>();
const readPref = (): ThemePref => (localStorage.getItem(KEY) as ThemePref | null) ?? 'light';
function subscribe(cb: () => void) {
  listeners.add(cb);
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onSystem = () => { if (readPref() === 'system') applyTheme('system'); };
  mq.addEventListener('change', onSystem);
  return () => { listeners.delete(cb); mq.removeEventListener('change', onSystem); };
}

export function ThemeSelect() {
  const pref = useSyncExternalStore(subscribe, readPref, () => 'light' as ThemePref);
  const change = (v: ThemePref) => {
    localStorage.setItem(KEY, v);
    applyTheme(v);
    listeners.forEach((l) => l());
  };
  return (
    <label>
      Tema
      <select value={pref} onChange={(e) => change(e.target.value as ThemePref)}>
        <option value="light">Açık</option>
        <option value="dark">Koyu</option>
        <option value="system">Sistem</option>
      </select>
    </label>
  );
}
