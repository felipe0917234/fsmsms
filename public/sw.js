// Service worker do FSFY: recebe as notificações push (vendas) e abre o painel ao tocar nelas.
// Não guarda nada em cache: o painel sempre busca os dados e os arquivos atuais no servidor.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch { msg = { title: 'FSFY', body: event.data ? event.data.text() : '' }; }
  const title = msg.title || 'FSFY';
  event.waitUntil(self.registration.showNotification(title, {
    body: msg.body || '', icon: '/icons/icon-192.png?v=3', badge: '/icons/badge-96.png',
    tag: msg.tag || undefined, data: { url: msg.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      // Painel já aberto: traz para a frente e pede para ir à tela da notificação.
      if ('focus' in c) { try { await c.focus(); c.postMessage({ type: 'open', url }); return; } catch { /* tenta abrir uma janela nova */ } }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
