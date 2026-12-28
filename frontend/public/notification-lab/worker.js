// Isolated scope /notification-lab/; no push subscription, no live handlers.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick',event=>{
  if(!event.notification.data?.lab)return;
  event.notification.close();
  if(event.action==='done')event.waitUntil(self.registration.showNotification('MyPro lab · Done confirmed',{body:'Sample action received with no app window required.',tag:'mypro-design-lab-confirmation',data:{lab:true}}));
  else event.waitUntil(self.clients.openWindow('/notification-lab/'));
});
