import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/manrope/wght.css';
import './globals.css';
import { THEME_BOOT } from '@/components/brand';
import { KEYBOARD_BOOT } from '@/components/ui/keyboard';

export const metadata: Metadata = {
  title: 'Dijitai | Finans Kontrol Merkezi',
  description: 'Grup finans paneli ve patron özeti',
  applicationName: 'Dijitai Finans',
  appleWebApp: { capable: true, title: 'Dijitai Finans', statusBarStyle: 'default' },
  icons: { icon: [{ url: '/favicon.ico', sizes: '16x16 32x32 48x48' }, { url: '/icons/favicon.svg', type: 'image/svg+xml' }, { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }], apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }] },
  formatDetection: { telephone: false },
};
// interactiveWidget: Android Chrome'da klavye açılınca düzen küçülür; sabit işlem çubuğu klavyenin altında kalmaz
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#15182F', interactiveWidget: 'resizes-content' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
        <script dangerouslySetInnerHTML={{ __html: KEYBOARD_BOOT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
