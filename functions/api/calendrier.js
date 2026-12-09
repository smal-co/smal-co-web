// =====================================================================
//  SMAL & CO · API du calendrier des courses (Cloudflare Pages Function)
// =====================================================================
//  Adresse : /api/calendrier (même domaine que le site : aucune règle CSP à
//  changer, aucun problème de CORS).
//  Données : base Cloudflare D1 reliée au projet sous le nom CAL
//  (Cloudflare → Workers et Pages → smal-co-web → Paramètres → Liaisons).
//  Codes team : variables SECRÈTES CODE_VELO et CODE_TRAIL (10 caractères
//  minimum), jamais dans le code ni dans la base.
//
//  Le site envoie un POST JSON : { action, code, membre, ...paramètres }.
//  Réponse : { ok: true, ... } ou { ok: false, error: "message lisible" }.
//
//  shortcut: code team + prénom = pas de preuve d'identité. Un membre qui a le
//  code peut répondre au nom d'un autre ; le journal permet de le voir.
// =====================================================================


// ---------------------------------------------------------------------
// BLOC 1 · Règles du jeu
// ---------------------------------------------------------------------
const POLES = ['velo', 'trail'];
const STATUTS = ['partant', 'inscrit', 'peut-etre', 'pas-dispo'];
const COVOIT = ['', 'propose', 'cherche'];
const CORBEILLE_JOURS = 30;   // une course supprimée reste restaurable 30 jours
const JOURNAL_JOURS = 365;    // le journal garde 12 mois d'historique
const MAX_ECHECS = 200;       // au-delà, plus aucun code n'est testé pendant 15 min


// ---------------------------------------------------------------------
// BLOC 2 · Points d'entrée
// GET  : simple test de vie (« le service répond-il ? »), aucune donnée.
// POST : toutes les actions.
// ---------------------------------------------------------------------
export async function onRequestGet({ env }) {
  return json({ ok: true, service: 'smal-calendrier', base: Boolean(env.CAL) });
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.CAL) throw new ApiError('Base du calendrier non reliée au site.', 503);

    // Seules les pages du site lui-même peuvent appeler l'API.
    const origin = request.headers.get('Origin');
    if (origin && new URL(origin).host !== new URL(request.url).host) throw new ApiError('Origine refusée.', 403);

    const raw = await request.text();
    if (raw.length > 20000) throw new ApiError('Requête trop volumineuse.', 413);
    let req;
    try { req = JSON.parse(raw); } catch { throw new ApiError('Requête illisible.', 400); }

    await ensureSchema(env.CAL);
    const ctx = await auth(req, env);
    const handler = ACTIONS[req.action];
    if (!handler) throw new ApiError('Action inconnue.', 400);
    return json({ ok: true, ...(await handler(req, ctx, env.CAL)) });
  } catch (err) {
    // Erreur prévue : message lisible. Erreur imprévue : détail dans les
    // journaux Cloudflare, message neutre pour le visiteur.
    if (err instanceof ApiError) return json({ ok: false, error: err.message }, err.status);
    console.error(err);
    return json({ ok: false, error: 'Erreur serveur, réessaie dans un instant.' }, 500);
  }
}

const ACTIONS = {
  init: actionInit,                 // code valide ? -> pôle + prénoms à choisir
  list: actionList,                 // tout ce que l'écran affiche, en un appel
  saveCourse: actionSaveCourse,     // créer ou modifier une course
  deleteCourse: actionDeleteCourse, // envoyer à la corbeille
  restoreCourse: actionRestoreCourse, // sortir de la corbeille
  respond: actionRespond,           // ma réponse : statut, staff, covoiturage
};


// ---------------------------------------------------------------------
// BLOC 3 · Authentification
// 1. Trop d'échecs récents ? On refuse tout (anti-robot).
// 2. Le code est comparé aux secrets CODE_VELO / CODE_TRAIL, en temps
//    constant (la durée de comparaison ne trahit pas le code).
// 3. Échec : pause d'1 s + trace dans la table echecs.
// 4. Sauf pour "init", le membre doit exister, être actif et appartenir au pôle.
// ---------------------------------------------------------------------
async function auth(req, env) {
  const db = env.CAL;
  const depuis = Date.now() - 15 * 60e3;
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM echecs WHERE ts > ?').bind(depuis).first();
  if (n > MAX_ECHECS) throw new ApiError('Trop de tentatives. Réessaie dans 15 minutes.', 429);

  const code = String(req.code || '');
  const valide = (secret) => typeof secret === 'string' && secret.trim().length >= 10 && sameText(code, secret.trim()); // trim : ignore un espace collé par erreur dans Cloudflare
  const pole = valide(env.CODE_VELO) ? 'velo' : valide(env.CODE_TRAIL) ? 'trail' : null;

  if (!pole) {
    await db.batch([
      db.prepare('INSERT INTO echecs (ts) VALUES (?)').bind(Date.now()),
      db.prepare('DELETE FROM echecs WHERE ts < ?').bind(depuis),
    ]);
    await new Promise((r) => setTimeout(r, 1000));
    throw new ApiError('Code team incorrect.', 401);
  }

  const ctx = { pole, membre: null };
  if (req.action === 'init') return ctx;

  const membre = await db.prepare('SELECT id, prenom, pole, actif FROM membres WHERE id = ?')
    .bind(Number(req.membre) || 0).first();
  if (!membre || !membre.actif) throw new ApiError('Prénom inconnu ou désactivé. Recharge la page.', 403);
  if (membre.pole !== 'les2' && membre.pole !== pole) throw new ApiError("Ce prénom n'appartient pas à ce pôle.", 403);
  ctx.membre = membre;
  return ctx;
}


// ---------------------------------------------------------------------
// BLOC 4 · Lectures
// ---------------------------------------------------------------------
async function actionInit(req, ctx, db) {
  const { results } = await db.prepare(
    "SELECT id, prenom FROM membres WHERE actif = 1 AND pole IN (?, 'les2') ORDER BY prenom"
  ).bind(ctx.pole).all();
  return { pole: ctx.pole, membres: results };
}

async function actionList(req, ctx, db) {
  await purge(db); // ménage RGPD à chaque consultation (comme stats.js)

  const [courses, reponses, membres] = await db.batch([
    db.prepare('SELECT * FROM courses ORDER BY date_debut'),
    db.prepare(`SELECT r.course_id, r.membre_id, m.prenom, r.statut, r.dispo_staff,
                       r.covoit, r.covoit_places, r.covoit_ville
                FROM reponses r JOIN membres m ON m.id = r.membre_id`),
    db.prepare('SELECT id, prenom, pole FROM membres WHERE actif = 1 ORDER BY prenom'),
  ]);

  const parCourse = {};
  for (const r of reponses.results) {
    (parCourse[r.course_id] ||= []).push({ ...r, dispo_staff: Boolean(r.dispo_staff) });
  }
  const actives = [], corbeille = [];
  for (const c of courses.results) {
    if (c.supprime_le) corbeille.push({ id: c.id, nom: c.nom, date_debut: c.date_debut, supprime_par: c.supprime_par, supprime_le: c.supprime_le });
    else actives.push({ ...publicCourse(c), reponses: parCourse[c.id] || [] });
  }
  return { pole: ctx.pole, moi: ctx.membre.id, courses: actives, corbeille, membres: membres.results, maj: now() };
}


// ---------------------------------------------------------------------
// BLOC 5 · Écritures
// D1 exécute les requêtes d'un batch() d'un seul bloc (tout ou rien) :
// pas de demi-écriture si quelque chose échoue au milieu.
// ---------------------------------------------------------------------
async function actionSaveCourse(req, ctx, db) {
  const c = validateCourse(req.course || {});
  const who = ctx.membre.prenom, stamp = now();

  if (!c.id) {
    // Création. Garde-fou doublon : même nom (sans accents ni espaces) + même date.
    const { results } = await db.prepare('SELECT nom FROM courses WHERE date_debut = ? AND supprime_le IS NULL').bind(c.date_debut).all();
    const doublon = results.find((x) => normalize(x.nom) === normalize(c.nom));
    if (doublon && !req.forcer) throw new ApiError(`Cette course existe déjà à cette date (${doublon.nom}).`, 409);

    c.id = 'c_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    await db.batch([
      db.prepare(`INSERT INTO courses (id, pole, nom, date_debut, date_fin, lieu, heure_depart, categorie,
                    cloture_inscriptions, lien_inscription, engagement_equipe, min_coureurs, staff_requis,
                    roles_staff, infos, cree_par, cree_le, modifie_par, modifie_le)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(c.id, c.pole, c.nom, c.date_debut, c.date_fin, c.lieu, c.heure_depart, c.categorie,
          c.cloture_inscriptions, c.lien_inscription, c.engagement_equipe, c.min_coureurs, c.staff_requis,
          c.roles_staff, c.infos, who, stamp, who, stamp),
      logStmt(db, ctx, 'creation', c.id, `${c.nom} · ${c.date_debut}`),
    ]);
    return { course: publicCourse(await getCourse(db, c.id)) };
  }

  // Modification, avec contrôle de version : si quelqu'un a modifié la course
  // depuis que tu l'as ouverte (modifie_le différent), on refuse au lieu
  // d'écraser son travail.
  const old = await getCourse(db, c.id);
  if (!old || old.supprime_le) throw new ApiError('Course introuvable (supprimée entre-temps ?).', 404);
  if (req.version && req.version !== old.modifie_le) {
    throw new ApiError("Quelqu'un vient de modifier cette course. Recharge avant de la modifier.", 409);
  }
  const [maj] = await db.batch([
    db.prepare(`UPDATE courses SET pole = ?, nom = ?, date_debut = ?, date_fin = ?, lieu = ?, heure_depart = ?,
                  categorie = ?, cloture_inscriptions = ?, lien_inscription = ?, engagement_equipe = ?,
                  min_coureurs = ?, staff_requis = ?, roles_staff = ?, infos = ?, modifie_par = ?, modifie_le = ?
                WHERE id = ? AND modifie_le = ?`)
      .bind(c.pole, c.nom, c.date_debut, c.date_fin, c.lieu, c.heure_depart, c.categorie,
        c.cloture_inscriptions, c.lien_inscription, c.engagement_equipe, c.min_coureurs, c.staff_requis,
        c.roles_staff, c.infos, who, stamp, c.id, old.modifie_le),
    logStmt(db, ctx, 'modification', c.id, diff(old, c)),
  ]);
  if (!maj.meta.changes) throw new ApiError("Quelqu'un vient de modifier cette course. Recharge.", 409);
  return { course: publicCourse(await getCourse(db, c.id)) };
}

// Supprimer = marquer la course comme étant dans la corbeille. Ses réponses
// restent en place : la restauration remet tout d'un coup.
async function actionDeleteCourse(req, ctx, db) {
  const c = await getCourse(db, String(req.id || ''));
  if (!c || c.supprime_le) throw new ApiError('Course introuvable.', 404);
  await db.batch([
    db.prepare('UPDATE courses SET supprime_par = ?, supprime_le = ? WHERE id = ?').bind(ctx.membre.prenom, now(), c.id),
    logStmt(db, ctx, 'suppression', c.id, `${c.nom} · ${c.date_debut}`),
  ]);
  return { id: c.id };
}

async function actionRestoreCourse(req, ctx, db) {
  const c = await getCourse(db, String(req.id || ''));
  if (!c || !c.supprime_le) throw new ApiError("Cette course n'est plus dans la corbeille.", 404);
  await db.batch([
    db.prepare('UPDATE courses SET supprime_par = NULL, supprime_le = NULL WHERE id = ?').bind(c.id),
    logStmt(db, ctx, 'restauration', c.id, c.nom),
  ]);
  return { course: publicCourse(await getCourse(db, c.id)) };
}

// Ma réponse. Le membre vient de l'authentification, jamais de la requête :
// on ne peut répondre que pour soi.
async function actionRespond(req, ctx, db) {
  const courseId = String(req.course_id || '');
  const r = req.reponse || {};
  const statut = String(r.statut || '');
  if (!STATUTS.includes(statut)) throw new ApiError('Statut invalide.', 400);
  let covoit = String(r.covoit || '');
  if (!COVOIT.includes(covoit)) throw new ApiError('Covoiturage invalide.', 400);
  if (statut === 'pas-dispo') covoit = ''; // pas de place offerte si on ne vient pas
  const places = covoit === 'propose' ? clampInt(r.covoit_places, 1, 8) : 0;
  const ville = covoit ? text(r.covoit_ville, 40) : null;
  const staff = r.dispo_staff ? 1 : 0;

  const c = await getCourse(db, courseId);
  if (!c || c.supprime_le) throw new ApiError('Course introuvable.', 404);

  // « UPSERT » : crée la réponse, ou la remplace si elle existe déjà.
  await db.batch([
    db.prepare(`INSERT INTO reponses (course_id, membre_id, statut, dispo_staff, covoit, covoit_places, covoit_ville, maj_le)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (course_id, membre_id) DO UPDATE SET statut = excluded.statut,
                  dispo_staff = excluded.dispo_staff, covoit = excluded.covoit,
                  covoit_places = excluded.covoit_places, covoit_ville = excluded.covoit_ville, maj_le = excluded.maj_le`)
      .bind(courseId, ctx.membre.id, statut, staff, covoit, places, ville, now()),
    logStmt(db, ctx, 'reponse', courseId, statut + (staff ? ' + staff' : '') + (covoit ? ` · covoit ${covoit}` : '')),
  ]);
  return { reponse: { course_id: courseId, membre_id: ctx.membre.id, statut, dispo_staff: Boolean(staff), covoit, covoit_places: places, covoit_ville: ville } };
}


// ---------------------------------------------------------------------
// BLOC 6 · Validation des fiches course
// ---------------------------------------------------------------------
function validateCourse(c) {
  const out = { id: c.id ? String(c.id) : '' };
  out.pole = String(c.pole || '');
  if (!POLES.includes(out.pole)) throw new ApiError('Pôle invalide (velo ou trail).', 400);
  out.nom = text(c.nom, 80);
  if (!out.nom) throw new ApiError('Le nom de la course est obligatoire.', 400);
  out.date_debut = date(c.date_debut, true);
  out.date_fin = date(c.date_fin, false);
  if (out.date_fin && out.date_fin < out.date_debut) throw new ApiError('La date de fin est avant la date de début.', 400);
  out.lieu = text(c.lieu, 80);
  out.heure_depart = c.heure_depart ? String(c.heure_depart) : null;
  if (out.heure_depart && !/^([01]\d|2[0-3]):[0-5]\d$/.test(out.heure_depart)) throw new ApiError('Heure de départ au format HH:MM.', 400);
  out.categorie = text(c.categorie, 80);
  out.cloture_inscriptions = date(c.cloture_inscriptions, false);
  out.lien_inscription = c.lien_inscription ? String(c.lien_inscription).trim() : null;
  if (out.lien_inscription && (out.lien_inscription.length > 300 || !/^https:\/\/[^\s"'<>]+$/i.test(out.lien_inscription))) {
    throw new ApiError('Le lien doit commencer par https:// (300 caractères max).', 400);
  }
  out.engagement_equipe = c.engagement_equipe ? 1 : 0;
  out.min_coureurs = out.engagement_equipe ? clampInt(c.min_coureurs, 1, 30) : null;
  out.staff_requis = c.staff_requis ? 1 : 0;
  out.roles_staff = out.staff_requis ? text(c.roles_staff, 120) : null;
  out.infos = text(c.infos, 1000);
  return out;
}

// Ce que le site reçoit pour une course : booléens propres, pas de champs internes.
function publicCourse(c) {
  return {
    id: c.id, pole: c.pole, nom: c.nom, date_debut: c.date_debut, date_fin: c.date_fin,
    lieu: c.lieu, heure_depart: c.heure_depart, categorie: c.categorie,
    cloture_inscriptions: c.cloture_inscriptions, lien_inscription: c.lien_inscription,
    engagement_equipe: Boolean(c.engagement_equipe), min_coureurs: c.min_coureurs || 0,
    staff_requis: Boolean(c.staff_requis), roles_staff: c.roles_staff, infos: c.infos,
    cree_par: c.cree_par, modifie_par: c.modifie_par, modifie_le: c.modifie_le,
  };
}


// ---------------------------------------------------------------------
// BLOC 7 · Base de données : schéma, ménage, journal
// ---------------------------------------------------------------------
let schemaPret = false; // une fois par instance de la fonction, pas à chaque requête
async function ensureSchema(db) {
  if (schemaPret) return;
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  schemaPret = true;
}

// Ménage RGPD : corbeille > 30 jours (les réponses partent avec la course,
// grâce à ON DELETE CASCADE), journal > 12 mois.
async function purge(db) {
  await db.batch([
    db.prepare('DELETE FROM reponses WHERE course_id IN (SELECT id FROM courses WHERE supprime_le < ?)').bind(daysAgo(CORBEILLE_JOURS)),
    db.prepare('DELETE FROM courses WHERE supprime_le < ?').bind(daysAgo(CORBEILLE_JOURS)),
    db.prepare('DELETE FROM journal WHERE ts < ?').bind(daysAgo(JOURNAL_JOURS)),
  ]);
}

function logStmt(db, ctx, action, courseId, detail) {
  return db.prepare('INSERT INTO journal (ts, membre, pole, action, course_id, detail) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(now(), ctx.membre.prenom, ctx.pole, action, courseId, String(detail || '').slice(0, 500));
}

function getCourse(db, id) {
  return db.prepare('SELECT * FROM courses WHERE id = ?').bind(id).first();
}

// Résumé lisible d'une modification : « lieu : Brest → Landerneau ; … »
function diff(a, b) {
  const champs = ['pole', 'nom', 'date_debut', 'date_fin', 'lieu', 'heure_depart', 'categorie', 'cloture_inscriptions',
    'lien_inscription', 'engagement_equipe', 'min_coureurs', 'staff_requis', 'roles_staff', 'infos'];
  const v = (x) => (x === null || x === undefined || x === '' ? '∅' : String(x));
  return champs.filter((k) => v(a[k]) !== v(b[k])).map((k) => `${k} : ${v(a[k])} → ${v(b[k])}`).join(' ; ') || 'aucun changement';
}

// Même schéma que schema.sql (garder les deux identiques).
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS membres (id INTEGER PRIMARY KEY AUTOINCREMENT, prenom TEXT NOT NULL UNIQUE,
     pole TEXT NOT NULL CHECK (pole IN ('velo', 'trail', 'les2')), actif INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, pole TEXT NOT NULL CHECK (pole IN ('velo', 'trail')),
     nom TEXT NOT NULL, date_debut TEXT NOT NULL, date_fin TEXT, lieu TEXT, heure_depart TEXT, categorie TEXT,
     cloture_inscriptions TEXT, lien_inscription TEXT, engagement_equipe INTEGER NOT NULL DEFAULT 0, min_coureurs INTEGER,
     staff_requis INTEGER NOT NULL DEFAULT 0, roles_staff TEXT, infos TEXT, cree_par TEXT NOT NULL, cree_le TEXT NOT NULL,
     modifie_par TEXT NOT NULL, modifie_le TEXT NOT NULL, supprime_par TEXT, supprime_le TEXT)`,
  'CREATE INDEX IF NOT EXISTS courses_date ON courses (date_debut)',
  `CREATE TABLE IF NOT EXISTS reponses (course_id TEXT NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
     membre_id INTEGER NOT NULL REFERENCES membres (id),
     statut TEXT NOT NULL CHECK (statut IN ('partant', 'inscrit', 'peut-etre', 'pas-dispo')),
     dispo_staff INTEGER NOT NULL DEFAULT 0, covoit TEXT NOT NULL DEFAULT '' CHECK (covoit IN ('', 'propose', 'cherche')),
     covoit_places INTEGER NOT NULL DEFAULT 0, covoit_ville TEXT, maj_le TEXT NOT NULL, PRIMARY KEY (course_id, membre_id))`,
  `CREATE TABLE IF NOT EXISTS journal (ts TEXT NOT NULL, membre TEXT NOT NULL, pole TEXT NOT NULL, action TEXT NOT NULL,
     course_id TEXT, detail TEXT)`,
  'CREATE INDEX IF NOT EXISTS journal_ts ON journal (ts)',
  'CREATE TABLE IF NOT EXISTS echecs (ts INTEGER NOT NULL)',
];


// ---------------------------------------------------------------------
// BLOC 8 · Petits outils
// ---------------------------------------------------------------------
class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

// Horodatage ISO en UTC (ex. 2027-03-14T12:30:05.123Z) : le site l'affiche à l'heure locale.
function now() { return new Date().toISOString(); }
function daysAgo(d) { return new Date(Date.now() - d * 864e5).toISOString(); }

function sameText(a, b) { // comparaison en temps constant (même principe que stats.js)
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

// Texte libre nettoyé (caractères de contrôle retirés) ; vide -> null.
function text(v, max) {
  const s = String(v ?? '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (s.length > max) throw new ApiError(`Texte trop long (${max} caractères maximum).`, 400);
  return s || null;
}

// Date AAAA-MM-JJ qui existe vraiment (pas de 31 février).
function date(v, required) {
  const s = String(v || '').trim();
  if (!s) { if (required) throw new ApiError('Date obligatoire.', 400); return null; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ApiError('Date au format AAAA-MM-JJ.', 400);
  const d = new Date(s + 'T12:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== s) throw new ApiError(`Date impossible : ${s}`, 400);
  return s;
}

function clampInt(v, min, max) {
  const n = parseInt(v, 10);
  return isNaN(n) ? min : Math.max(min, Math.min(max, n));
}
