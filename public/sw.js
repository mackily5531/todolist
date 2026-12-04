// Service Worker:iOSのホーム画面アプリで通知を出すために必要
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// 通知をタップしたらアプリを前面に出す
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (list.length) return list[0].focus();
    return self.clients.openWindow('./');
  })());
});

// 将来サーバーからWeb Pushを送るとき用(アプリを閉じていても届く)
self.addEventListener('push', (e) => {
  const data = e.data ? e.data.json() : { title: '期限つきTodo', body: '' };
  e.waitUntil(self.registration.showNotification(data.title, {
    body: data.body,
    icon: 'icons/icon-192.png',
    tag: data.tag,
  }));
});
