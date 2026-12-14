// =====================================================================
//  SMAL & CO · Actions d'administration qui demandent la clé SECRÈTE
//  Supabase (SUPABASE_SERVICE_ROLE_KEY, variable secrète Cloudflare) :
//  inviter un membre par e-mail, et reprendre l'ancien calendrier (base D1
//  « CAL », code team) dans Supabase, le temps de la bascule.
//  Tout le reste (suspendre, nommer un admin, refuser une demande) passe
//  directement par la base, protégé par ses règles RLS.
//
//  Sécurité : l'appelant envoie son jeton de connexion ; c'est la base
//  elle-même qui dit s'il est administrateur actif (fonction is_admin()).
// =====================================================================
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLES = ['velo', 'trail'];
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
    if (raw.length > 20000) throw new ApiError('Requête trop volumineuse.', 413);
    let req;
    try { req = JSON.parse(raw); } catch { throw new ApiError('Requête illisible.', 400); }
    const actions = {
      invite: () => invite(req, caller.id, env, new URL(request.url).origin),
      migrationPlan: () => migrationPlan(env),
      migrationRun: () => migrationRun(req, env),
    };
    if (!actions[req.action]) throw new ApiError('Action inconnue.', 400);
    return json({ ok: true, ...(await actions[req.action]()) });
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
  const poles = POLES.filter((p) => Array.isArray(req.poles) && req.poles.includes(p));
  if (!poles.length) throw new ApiError('Choisis au moins un calendrier (Vélo et/ou Trail).', 400);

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
  await patch('profiles', user.id, { account_status: 'active', poles });
  if (requestId) await patch('membership_requests', requestId, { status: 'approved', reviewed_at: new Date().toISOString(), reviewed_by: adminId });
  return { id: user.id };
}

// ---------------------------------------------------------------------
// 3. Reprise de l'ancien calendrier (D1 -> Supabase)
// Sur un aperçu : base de test -> smal-co-dev ; en production : vraie base -> smal-co-prod.
// L'ancienne base n'est jamais modifiée. Relançable sans doublon : les courses
// sont reconnues par leur ancien identifiant (legacy_id), les réponses par
// (course, membre). Une relance réécrit les courses reprises avec les valeurs
// de l'ancienne base : à faire avant que les membres utilisent le nouveau calendrier.
// ---------------------------------------------------------------------
async function readOld(env) {
  if (!env.CAL) throw new ApiError('Ancienne base (CAL) non reliée à cet environnement.', 503);
  try {
    const [m, c, r] = await env.CAL.batch([
      env.CAL.prepare('SELECT id, prenom, pole, actif FROM membres ORDER BY prenom'),
      env.CAL.prepare('SELECT * FROM courses ORDER BY date_debut'),
      env.CAL.prepare('SELECT * FROM reponses'),
    ]);
    return { membres: m.results, courses: c.results, reponses: r.results };
  } catch (err) {
    console.error(err);
    throw new ApiError("Ancienne base illisible (vide ou jamais utilisée sur cet environnement ?).", 503);
  }
}

async function migrationPlan(env) {
  const old = await readOld(env);
  const profiles = await rest(env, 'profiles?select=id,first_name,last_name,account_status,legacy_membre_id&order=first_name');
  const deja = await rest(env, 'events?select=legacy_id&legacy_id=not.is.null');
  const actifs = profiles.filter((p) => p.account_status === 'active');
  return {
    membres: old.membres.map((m) => {
      const linked = profiles.find((p) => p.legacy_membre_id === m.id);
      const same = actifs.filter((p) => normalize(p.first_name) === normalize(m.prenom));
      return {
        id: m.id, prenom: m.prenom, actif: Boolean(m.actif),
        reponses: old.reponses.filter((r) => r.membre_id === m.id).length,
        profile_id: linked ? linked.id : same.length === 1 ? same[0].id : '', // proposé : même prénom, s'il est unique
      };
    }),
    profiles: actifs.map((p) => ({ id: p.id, name: p.first_name + (p.last_name ? ' ' + p.last_name : '') })),
    courses: old.courses.filter((c) => !c.supprime_le).length,
    corbeille: old.courses.filter((c) => c.supprime_le).length,
    reponses: old.reponses.length,
    deja: deja.length,
  };
}

async function migrationRun(req, env) {
  const old = await readOld(env);
  const current = await rest(env, 'profiles?select=id,poles');
  const known = new Set(current.map((p) => p.id));
  const mapping = {}, used = new Set();
  for (const m of old.membres) {
    const pid = String((req.mapping || {})[m.id] || '');
    if (!pid) continue;
    if (!UUID.test(pid) || !known.has(pid)) throw new ApiError(`Compte inconnu pour ${m.prenom}.`, 400);
    if (used.has(pid)) throw new ApiError('Un même compte est associé à deux anciens prénoms.', 400);
    used.add(pid); mapping[m.id] = pid;
  }

  // 1. On mémorise l'association ancien prénom -> compte (profiles.legacy_membre_id).
  const minimal = { Prefer: 'return=minimal' };
  await rest(env, 'profiles?legacy_membre_id=not.is.null', { method: 'PATCH', headers: minimal, body: JSON.stringify({ legacy_membre_id: null }) });
  // … et on ouvre au compte le(s) calendrier(s) de l'ancien membre (en plus de ceux déjà cochés).
  for (const [mid, pid] of Object.entries(mapping)) {
    const oldPole = old.membres.find((m) => String(m.id) === mid).pole;
    const had = current.find((p) => p.id === pid).poles || [];
    const poles = POLES.filter((p) => had.includes(p) || oldPole === p || oldPole === 'les2');
    await rest(env, `profiles?id=eq.${pid}`, { method: 'PATCH', headers: minimal, body: JSON.stringify({ legacy_membre_id: Number(mid), poles }) });
  }

  // 2. Les courses (corbeille comprise). Créateur / modificateur : ancien prénom -> compte.
  const byName = {};
  for (const m of old.membres) byName[normalize(m.prenom)] = mapping[m.id] || null;
  const who = (prenom) => (prenom && byName[normalize(prenom)]) || null;
  const rows = old.courses.map((c) => ({
    legacy_id: c.id, pole: c.pole, title: c.nom, event_date: c.date_debut, end_date: c.date_fin || null,
    start_time: c.heure_depart || null, location: c.lieu || null, category: c.categorie || null,
    registration_deadline: c.cloture_inscriptions || null, registration_url: c.lien_inscription || null,
    team_entry: Boolean(c.engagement_equipe), min_riders: c.engagement_equipe ? c.min_coureurs || 1 : null,
    staff_needed: Boolean(c.staff_requis), staff_roles: c.staff_requis ? c.roles_staff || null : null,
    description: c.infos || null, created_by: who(c.cree_par), legacy_creator: c.cree_par || null, created_at: c.cree_le,
    updated_by: who(c.modifie_par), deleted_at: c.supprime_le || null, deleted_by: c.supprime_le ? who(c.supprime_par) : null,
  }));
  const events = rows.length ? await rest(env, 'events?on_conflict=legacy_id&select=id,legacy_id', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify(rows),
  }) : [];
  const eventId = Object.fromEntries(events.map((e) => [e.legacy_id, e.id]));

  // 3. Les réponses des membres associés à un compte.
  const parts = old.reponses.filter((r) => mapping[r.membre_id] && eventId[r.course_id]).map((r) => ({
    event_id: eventId[r.course_id], user_id: mapping[r.membre_id], status: r.statut, staff_available: Boolean(r.dispo_staff) && r.statut === 'pas-dispo',
    carpool: r.statut === 'pas-dispo' ? '' : r.covoit || '', carpool_seats: r.statut === 'pas-dispo' ? 0 : r.covoit_places || 0,
    carpool_city: r.statut === 'pas-dispo' ? null : r.covoit_ville || null,
  }));
  if (parts.length) {
    await rest(env, 'event_participants?on_conflict=event_id,user_id', {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(parts),
    });
  }
  const skipped = old.membres.filter((m) => !mapping[m.id])
    .map((m) => ({ prenom: m.prenom, reponses: old.reponses.filter((r) => r.membre_id === m.id).length }))
    .filter((x) => x.reponses);
  return { events: events.length, participants: parts.length, skipped };
}

// Appel à la base Supabase avec la clé SECRÈTE (serveur uniquement).
async function rest(env, path, init = {}) {
  const res = await fetch(`${base(env)}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json', ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    console.error('supabase', path.split('?')[0], res.status, text);
    throw new ApiError(`La base a refusé l'opération (${res.status}). Détail dans les journaux Cloudflare.`, 502);
  }
  return text ? JSON.parse(text) : null;
}

function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

// Adresse du projet sans « / » final (la variable Cloudflare peut en avoir un).
function base(env) { return env.SUPABASE_URL.replace(/\/+$/, ''); }
