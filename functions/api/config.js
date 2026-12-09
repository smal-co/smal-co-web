// Réglages PUBLICS de Supabase pour le site : adresse du projet et clé « anon »
// (faite pour être visible ; ce sont les règles RLS de la base qui protègent les données).
// VAPID_PUBLIC_KEY : clé PUBLIQUE des notifications push (la clé privée reste côté serveur, /api/push).
// Valeurs lues dans Cloudflare → smal-co-web → Paramètres → Variables :
// aperçus = projet smal-co-dev, production = smal-co-prod. Jamais la clé secrète ici.
export function onRequestGet({ env }) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    return Response.json({ ok: false, error: 'Connexion au calendrier non configurée.' }, { status: 503, headers });
  }
  return Response.json({ ok: true, url: env.SUPABASE_URL.replace(/\/+$/, ''), anonKey: env.SUPABASE_ANON_KEY, vapidKey: env.VAPID_PUBLIC_KEY || null }, { headers });
}
