// =====================================================================
//  SMAL & CO · Actions d'administration qui demandent la clé SECRÈTE
//  Supabase (SUPABASE_SERVICE_ROLE_KEY, variable secrète Cloudflare) :
//  aujourd'hui, inviter un membre par e-mail.
//  Tout le reste (suspendre, nommer un admin, refuser une demande) passe
//  directement par la base, protégé par ses règles RLS.
//
//  Sécurité : l'appelant envoie son jeton de connexion ; c'est la base
//  elle-même qui dit s'il est administrateur actif (fonction is_admin()).
// =====================================================================
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function onRequestPost({ request, env }) {
  try {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) throw new ApiError('Administration non configurée.', 503);
    const origin = request.headers.get('Origin');
    if (origin && new URL(origin).host !== new URL(request.url).host) throw new ApiError('Origine refusée.', 403);

    // 1. Qui appelle, et est-il administrateur actif ? (vérifié par Supabase avec SON jeton)
    const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new ApiError('Connexion requise.', 401);
    const asCaller = { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` };
    const who = await fetch(`${base(env)}/auth/v1/user`, { headers: asCaller });
    if (!who.ok) throw new ApiError('Session expirée : reconnecte-toi.', 401);
    const caller = await who.json();
    const adm = await fetch(`${base(env)}/rest/v1/rpc/is_admin`, {
      method: 'POST', headers: { ...asCaller, 'Content-Type': 'application/json' }, body: '{}',
    });
    if (!adm.ok || (await adm.json()) !== true) throw new ApiError('Réservé aux administrateurs.', 403);

    const raw = await request.text();
    if (raw.length > 5000) throw new ApiError('Requête trop volumineuse.', 413);
    let req;
    try { req = JSON.parse(raw); } catch { throw new ApiError('Requête illisible.', 400); }
    if (req.action !== 'invite') throw new ApiError('Action inconnue.', 400);
    return json({ ok: true, ...(await invite(req, caller.id, env, new URL(request.url).origin)) });
  } catch (err) {
    if (err instanceof ApiError) return json({ ok: false, error: err.message }, err.status);
    console.error(err);
    return json({ ok: false, error: 'Erreur serveur, réessaie dans un instant.' }, 500);
  }
}

// 2. Invitation : Supabase crée le compte et envoie l'e-mail « choisis ton mot de passe ».
//    Le profil (créé « en attente » par la base) est aussitôt activé : c'est un admin qui invite.
async function invite(req, adminId, env, origin) {
  const email = String(req.email || '').trim().toLowerCase();
  const first = String(req.first_name || '').trim();
  const last = String(req.last_name || '').trim();
  const requestId = req.request_id ? String(req.request_id) : null;
  if (!EMAIL.test(email) || email.length > 200) throw new ApiError('Adresse e-mail invalide.', 400);
  if (!first || first.length > 40) throw new ApiError('Le prénom est obligatoire (40 caractères max).', 400);
  if (last.length > 60) throw new ApiError('Nom trop long (60 caractères max).', 400);
  if (requestId && !UUID.test(requestId)) throw new ApiError('Demande inconnue.', 400);

  const asServer = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
  };
  const res = await fetch(`${base(env)}/auth/v1/invite?redirect_to=${encodeURIComponent(origin + '/calendrier')}`, {
    method: 'POST', headers: asServer,
    body: JSON.stringify({ email, data: { first_name: first, last_name: last || null } }),
  });
  if (!res.ok) {
    const detail = await res.text();
    if (res.status === 422 || /already/i.test(detail)) throw new ApiError('Cette adresse a déjà un compte.', 409);
    if (res.status === 429) throw new ApiError("Trop d'e-mails envoyés : réessaie dans quelques minutes.", 429);
    console.error('invite', res.status, detail);
    throw new ApiError("L'invitation n'a pas pu partir (envoi d'e-mail). Réessaie plus tard.", 502);
  }
  const user = await res.json();

  const patch = (table, id, body) => fetch(`${base(env)}/rest/v1/${table}?id=eq.${id}`, {
    method: 'PATCH', headers: { ...asServer, Prefer: 'return=minimal' }, body: JSON.stringify(body),
  }).then((r) => { if (!r.ok) throw new Error(`${table} ${r.status}`); });
  await patch('profiles', user.id, { account_status: 'active' });
  if (requestId) await patch('membership_requests', requestId, { status: 'approved', reviewed_at: new Date().toISOString(), reviewed_by: adminId });
  return { id: user.id };
}

class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

// Adresse du projet sans « / » final (la variable Cloudflare peut en avoir un).
function base(env) { return env.SUPABASE_URL.replace(/\/+$/, ''); }
