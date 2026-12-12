'use client';
/**
 * Dijitai marka bileşenleri. Logo, kullanıcıdan alınan orijinal vektör dosyadan (assets/brand/dijitailogo.pdf)
 * dönüştürülmüş SVG'dir; yeniden çizilmez, renklendirilmez. Onaylı koyu zemin varyantı olmadığı için koyu zeminde
 * beyaz plaka üstünde gösterilir (DECISIONS.md).
 */
import { useSyncExternalStore } from 'react';

export const PRODUCT_NAME = 'Finans Kontrol Merkezi';

export function Logo({ width = 120, plate }: { width?: number; plate?: boolean }) {
  // eslint-disable-next-line @next/next/no-img-element
  const img = <img className="dj-logo" src="/brand/dijitai-logo.svg" alt="Dijitai" width={width} height={Math.round((width * 493) / 1292)} />;
  return plate ? <span className="dj-logo-plate">{img}</span> : img;
}

/** "Dijitai | Ürün Adı" yazımı: ayırıcı ince ve mor */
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
