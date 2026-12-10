// =====================================================================
//  SMAL & CO · Demande d'invitation au calendrier (formulaire de l'écran
//  de connexion). La demande est rangée dans la base (table
//  membership_requests) ; un administrateur l'accepte ou la refuse.
//  Écrit avec la clé SECRÈTE côté serveur : le navigateur, lui, n'a aucun
//  droit d'écriture sur cette table.
//  Le bureau est prévenu par e-mail (Resend, mêmes réglages que /api/contact).
//  shortcut: anti-robot = champ piège seulement ; ajouter Cloudflare Turnstile si des spams arrivent.
//
//  RÈGLE DES E-MAILS DU CALENDRIER (demandes d'invitation, d'assistance,
//  alertes admin) : destinataire UNIQUE = boîte Gmail de l'association, et
//  objet qui commence TOUJOURS par « [SMAL Calendrier] » (filtre Gmail ->
//  libellé « App Calendrier »). Tout nouvel e-mail du calendrier passe par
//  mailBureau() ci-dessous.
// =====================================================================
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ASSO_GMAIL = 'smal.partner@gmail.com';
const PREFIX = '[SMAL Calendrier] ';

// E-mail au bureau : destinataire fixe, préfixe imposé, texte brut (aucun HTML injectable).
function mailBureau(env, subject, text, replyTo) {
  if (!env.RESEND_API_KEY) { console.error('mailBureau : RESEND_API_KEY absente'); return Promise.resolve(false); }
  return fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.CONTACT_FROM || 'Calendrier SMAL & CO <onboarding@resend.dev>',
      to: ASSO_GMAIL,
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject: PREFIX + String(subject).replace(/[\r\n]+/g, ' ').slice(0, 150),
      text,
    }),
  }).then(async (r) => { if (!r.ok) console.error('mailBureau', r.status, await r.text()); return r.ok; })
    .catch((err) => { console.error('mailBureau', err); return false; });
}

export async function onRequestPost({ request, env, waitUntil }) {
  const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  try {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ ok: false, error: 'Demandes indisponibles pour le moment.' }, 503);
    const origin = request.headers.get('Origin');
    if (origin && new URL(origin).host !== new URL(request.url).host) return json({ ok: false, error: 'Origine refusée.' }, 403);
    const raw = await request.text();
    if (raw.length > 5000) return json({ ok: false, error: 'Demande trop longue.' }, 413);
    let d;
    try { d = JSON.parse(raw); } catch { return json({ ok: false, error: 'Demande illisible.' }, 400); }
    if (d.website) return json({ ok: true }); // champ piège rempli : robot, on ne dit rien

    const email = String(d.email || '').trim().toLowerCase();
    const first = String(d.first_name || '').trim();
    const last = String(d.last_name || '').trim();
    const message = String(d.message || '').trim();
    if (!EMAIL.test(email) || email.length > 200) return json({ ok: false, error: 'Adresse e-mail invalide.' }, 400);
    if (!first || first.length > 40) return json({ ok: false, error: 'Le prénom est obligatoire (40 caractères max).' }, 400);
    if (last.length > 60 || message.length > 500) return json({ ok: false, error: 'Texte trop long.' }, 400);

    const res = await fetch(`${base(env)}/rest/v1/membership_requests`, {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json', Prefer: 'return=minimal',
      },
      body: JSON.stringify({ email, first_name: first, last_name: last || null, message: message || null }),
    });
    // 409 = une demande est déjà en attente pour cette adresse : même réponse, sans le révéler.
    if (!res.ok && res.status !== 409) {
      console.error('inscription', res.status, await res.text());
      return json({ ok: false, error: "La demande n'a pas pu être enregistrée. Réessaie plus tard." }, 502);
    }
    // Nouvelle demande seulement (pas de doublon) ; envoyé en fond, un échec n'annule pas la demande déjà enregistrée.
    if (res.ok) {
      const who = (first + ' ' + last).trim();
      waitUntil(mailBureau(env, `Demande d'invitation : ${who}`,
        `Nouvelle demande d'accès au calendrier.\n\nPrénom : ${first}\nNom : ${last || '—'}\nE-mail : ${email}\n\nMessage :\n${message || '—'}\n\n`
        + `À accepter ou refuser dans le calendrier : menu du compte > Membres (admin).\n`, email));
    }
    return json({ ok: true });
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: 'Erreur serveur, réessaie dans un instant.' }, 500);
  }
}

// Adresse du projet sans « / » final (la variable Cloudflare peut en avoir un).
function base(env) { return env.SUPABASE_URL.replace(/\/+$/, ''); }
