// Cambia el número de versión cuando modifiques la app, para que se actualice en el móvil.
const CACHE = 'letras-v19';
const ASSETS = ['./', 'index.html', 'app.js', 'manifest.json', 'icon.svg', 'patron.jpg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Solo cacheamos los archivos de la propia app; las APIs y YouTube van siempre a la red.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
