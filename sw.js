/*
  Service worker SMAL & CO : rend le calendrier installable comme une appli et l'ouvre vite.
  - Pages, CSS et JS : toujours la version du réseau d'abord (le cache ne sert que hors connexion).
  - Polices, logos, icônes et photos des cartes du calendrier : servis depuis le cache, mis à jour en fond.
  - /api/ et /stats : jamais touchés (données toujours fraîches, rien de privé en cache).
  Après une modification de la liste ci-dessous, change le numéro de CACHE.
*/
const CACHE = 'smal-v2';
const PRECACHE = [
  '/calendrier',
  '/assets/calendrier.css',
  '/assets/calendrier.js',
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
