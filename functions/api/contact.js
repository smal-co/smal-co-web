// Formulaire de contact (Cloudflare Pages Function) : vérifie le message puis l'envoie par e-mail via Resend.
// Réglages dans Cloudflare → Pages → smal-co-web → Paramètres → Variables (chiffrées) :
//   RESEND_API_KEY  clé API Resend (jamais dans le code)
//   CONTACT_TO      adresse qui reçoit les messages
//   CONTACT_FROM    facultatif, expéditeur d'un domaine vérifié chez Resend (sinon onboarding@resend.dev)
// shortcut: anti-spam = champ piège seulement, ajouter Cloudflare Turnstile si les robots passent.

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/;
const MOTIFS = ['Information générale', 'Partenariat Global', 'Partenariat Cyclisme', 'Partenariat Running'];

export async function onRequestPost({ request, env }) {
  const wantsJson = (request.headers.get('Accept') || '').includes('application/json');
  const reply = (ok, status, error) => wantsJson
    ? Response.json(ok ? { ok } : { ok, error }, { status })
    : ok ? Response.redirect(new URL('/merci.html', request.url), 303)
         : new Response(error + ' Écrivez-nous directement : smal.partner@gmail.com', { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

  let f;
  try { f = await request.formData(); } catch { return reply(false, 400, 'Formulaire illisible.'); }
  const get = (k) => String(f.get(k) || '').trim();

  if (get('bot-field')) return reply(true, 200); // robot : on fait semblant que tout va bien

  const nom = get('nom').replace(/[\r\n]+/g, ' ');
  const email = get('email');
  const motif = MOTIFS.includes(get('motif_contact')) ? get('motif_contact') : 'Information générale';
  const message = get('message');
  if (!nom || nom.length > 100 || email.length > 254 || !EMAIL_RE.test(email)
      || message.length < 10 || message.length > 5000 || !get('consentement')) {
    return reply(false, 400, 'Formulaire incomplet ou invalide.');
  }

  if (!env.RESEND_API_KEY || !env.CONTACT_TO) return reply(false, 503, 'Envoi indisponible pour le moment.');

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.CONTACT_FROM || 'Site SMAL & CO <onboarding@resend.dev>',
      to: env.CONTACT_TO,
      reply_to: email,
      subject: 'REPONSE CONTACT SITE WEB - Nouveau message reçu', // ne pas changer : filtre Gmail de l'association
      text: `Nom : ${nom}\nE-mail : ${email}\nSujet : ${motif}\n\n${message}\n`, // texte brut : aucun HTML injectable
    }),
  }).catch(() => null);

  return r && r.ok ? reply(true, 200) : reply(false, 502, "L'envoi a échoué.");
}
