import type { MetadataRoute } from 'next';

/** Telefona/masaüstüne uygulama olarak eklenebilir (PWA). Çevrimdışı önbellek yok: finans verisi her zaman sunucudan gelir. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Dijitai Finans Kontrol Merkezi',
    short_name: 'Dijitai Finans',
    description: 'Grup finans paneli, kasa defteri ve patron özeti',
    lang: 'tr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#15182F',
    theme_color: '#15182F',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
