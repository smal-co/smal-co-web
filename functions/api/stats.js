// Données du tableau de bord /stats.html, réservées à qui connaît la clé STATS_KEY (variable secrète Cloudflare).
// Supprime au passage les événements de plus de 13 mois (durée maximale annoncée dans les mentions légales).

const KEEP_MS = 395 * 864e5;

function sameText(a, b) { // comparaison en temps constant : ne révèle pas la clé caractère par caractère
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function onRequestGet({ request, env }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!env.STATS_KEY || !sameText(request.headers.get('Authorization') || '', `Bearer ${env.STATS_KEY}`)) {
    return json({ error: 'Clé incorrecte.' }, 401);
  }
  if (!env.DB) return json({ error: 'Base de données non reliée au site.' }, 503);

  const days = Math.min(Math.max(parseInt(new URL(request.url).searchParams.get('jours'), 10) || 7, 1), 395);
  const since = Date.now() - days * 864e5;
  const db = env.DB;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS events (ts INTEGER NOT NULL, type TEXT NOT NULL, page TEXT NOT NULL, target TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS events_ts ON events (ts)'),
    db.prepare('DELETE FROM events WHERE ts < ?').bind(Date.now() - KEEP_MS),
  ]);
  const [series, pages, cibles, recents] = await db.batch([
    // par heure (UTC, en secondes) : le navigateur regroupe ensuite par jour à l'heure locale
    db.prepare('SELECT (ts / 3600000) * 3600 AS h, type, COUNT(*) AS n FROM events WHERE ts >= ? GROUP BY h, type ORDER BY h').bind(since),
    db.prepare("SELECT page, COUNT(*) AS n FROM events WHERE type = 'vue' AND ts >= ? GROUP BY page ORDER BY n DESC LIMIT 20").bind(since),
    db.prepare("SELECT page, target, COUNT(*) AS n FROM events WHERE type = 'clic' AND ts >= ? GROUP BY page, target ORDER BY n DESC LIMIT 20").bind(since),
    db.prepare('SELECT ts, type, page, target FROM events WHERE ts >= ? ORDER BY ts DESC LIMIT 500').bind(since),
  ]);
  return json({ jours: days, series: series.results, pages: pages.results, cibles: cibles.results, recents: recents.results });
}
