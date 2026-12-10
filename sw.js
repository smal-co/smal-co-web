/*
  Service worker SMAL & CO : rend le calendrier installable comme une appli et l'ouvre vite.
  - Pages, CSS et JS : toujours la version du réseau d'abord (le cache ne sert que hors connexion).
  - Polices, logos, icônes et photos des cartes du calendrier : servis depuis le cache, mis à jour en fond.
  - /api/ et /stats : jamais touchés (données toujours fraîches, rien de privé en cache).
  - Données des membres : jamais en cache (toujours relues dans Supabase).
  - Mise à jour : la nouvelle version s'installe d'elle-même ; l'appli ouverte affiche
    « Mettre à jour » (aucune réinstallation, la session est conservée).
  Après une modification de la liste ci-dessous, change le numéro de CACHE.
*/
const CACHE = 'smal-v10';
const PRECACHE = [
  '/calendrier',
  '/assets/calendrier.css',
  '/assets/calendrier.js',
  '/assets/vendor/supabase-2.120.0.js',
  '/site.webmanifest',
  '/fonts/inter-variable.woff2',
  '/logos/smal-co-blanc.png',
  '/logos/app/favicon-v2.png',
  '/logos/app/icon-192-v2.png',
  '/logos/app/icon-512-v2.png',
  '/logos/app/apple-touch-icon-v2.png',
  '/img/maillot2.webp',
  '/img/running-guerledan.webp',
  '/img/calendrier-equipe-1080.webp',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const r = e.request;
  const u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/stats')) return;
  if (r.mode === 'navigate' || /\.(css|js|webmanifest)$/.test(u.pathname)) {
    e.respondWith(networkFirst(r));
  } else if (u.pathname.startsWith('/fonts/') || u.pathname.startsWith('/logos/') || PRECACHE.includes(u.pathname)) {
    e.respondWith(cacheThenUpdate(e, r));
  }
  // Tout le reste (photos des autres pages, vidéos…) : comportement normal du navigateur.
});

// Notifications push (envoyées par /api/push) : affichage, puis ouverture de la course au toucher.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'SMAL & CO', {
    body: d.body || '', tag: d.tag, icon: '/logos/app/icon-192-v2.png', badge: '/logos/app/icon-192-v2.png',
    data: { url: d.url || '/calendrier' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/calendrier', location.origin);
  if (url.origin !== location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const win = list.find((c) => new URL(c.url).pathname.startsWith('/calendrier'));
    if (!win) return self.clients.openWindow(url.href);
    win.postMessage({ open: url.hash }); // l'appli déjà ouverte affiche la course
    return win.focus();
  }));
});

function keep(r, res) {
  if (res.ok && res.type === 'basic' && !res.redirected) {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(r, copy));
  }
  return res;
}

async function networkFirst(r) {
  try {
    return keep(r, await fetch(r));
  } catch (err) {
    const hit = await caches.match(r, { ignoreSearch: true });
    if (hit) return hit;
    if (r.mode === 'navigate') return (await caches.match('/calendrier')) || Response.error();
    return Response.error();
  }
}

async function cacheThenUpdate(e, r) {
  const hit = await caches.match(r);
  const net = fetch(r).then((res) => keep(r, res));
  if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
  return net;
}
