/*
 * Dijitai Finans servis çalışanı — YALNIZ telefon bildirimi içindir.
 * Bilinçli olarak "fetch" olayı dinlenmez ve hiçbir yanıt önbelleğe alınmaz: finansal veri cihazda çevrimdışı saklanmaz.
 * Bildirim metni tutar, cari veya kişi adı içermez; ayrıntı oturum açıldıktan sonra uygulamada görülür.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  let data = { title: 'Dijitai Finans', body: 'Yeni bildirim var', url: '/' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    /* metin olmayan yük yok sayılır */
  }
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: data.url }, tag: 'dijitai-finans' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data && event.notification.data.url ? event.notification.data.url : '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if (c.url.startsWith(self.location.origin) && 'focus' in c) return c.navigate(url.href).then((w) => w && w.focus());
      return self.clients.openWindow(url.href);
    }),
  );
});
