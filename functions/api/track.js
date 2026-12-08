// Mesure d'audience anonyme : enregistre une vue de page ou un clic (date et heure, page, élément cliqué).
// Aucun cookie, aucune adresse IP, aucun identifiant de visiteur.
// Base D1 reliée au projet sous le nom DB (Cloudflare → Pages → smal-co-web → Paramètres → Liaisons). Sans base : rien n'est enregistré.
// shortcut: n'importe qui peut envoyer de faux clics (seule l'origine est vérifiée) ; ajouter une limite par minute si les chiffres semblent gonflés.

export async function onRequestPost({ request, env }) {
  const done = (status) => new Response(null, { status });
  if (!env.DB) return done(204);
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return done(403);

  let d;
  try { d = await request.json(); } catch { return done(400); }
  const type = d && (d.t === 'vue' || d.t === 'clic') ? d.t : null;
  const page = d && typeof d.p === 'string' && /^\/[\w\-./]{0,100}$/.test(d.p) ? d.p : null;
  const target = type === 'clic' && typeof d.c === 'string' ? d.c.replace(/\s+/g, ' ').trim().slice(0, 160) || null : null;
  if (!type || !page) return done(400);

  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS events (ts INTEGER NOT NULL, type TEXT NOT NULL, page TEXT NOT NULL, target TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS events_ts ON events (ts)'),
    env.DB.prepare('INSERT INTO events (ts, type, page, target) VALUES (?, ?, ?, ?)').bind(Date.now(), type, page, target),
  ]);
  return done(204);
}
