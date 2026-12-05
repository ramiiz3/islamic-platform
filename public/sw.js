const cache='iqra-stories-v1-owner-verification-control-v1-owner-approval-unlocked-v2-verification-one-click-v3';
const assets=['/','/style.css?v=iqra-stories-1','/app.js?v=iqra-stories-1','/i18n.js?v=0.23.0','/icon.svg','/install.html','/install.js?v=0.23.0','/install.css?v=0.23.0','/manifest.webmanifest','/app-icon-192.png','/app-icon-512.png','/apple-touch-icon.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(cache).then(c=>c.addAll(assets)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('community-shell-')&&k!==cache).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!assets.includes(u.pathname+u.search))return;e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)))});

/* IQRA branding refresh: ensure the browser checks the updated brand assets. */

// Launch usability update: refresh the installed service worker.
