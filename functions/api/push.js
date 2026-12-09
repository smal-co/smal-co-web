// =====================================================================
//  SMAL & CO · /api/push : envoie une notification sur les téléphones abonnés
// =====================================================================
//  Appelée UNIQUEMENT par la base Supabase (déclencheur sur « notifications »),
//  avec le secret partagé X-Push-Secret. Jamais par le navigateur.
//  Variables Cloudflare (aperçus = clés de test, production = clés de prod) :
//    VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (secret), PUSH_WEBHOOK_SECRET (secret),
//    VAPID_SUBJECT (facultatif : adresse https du site ou mailto:).
//  Norme Web Push : RFC 8291 (chiffrement aes128gcm) + RFC 8292 (VAPID).
// =====================================================================
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const enc = new TextEncoder();

export async function onRequestPost({ request, env }) {
  if (!env.PUSH_WEBHOOK_SECRET || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return json({ ok: false, error: 'Notifications push non configurées.' }, 503);
  }
  if (!sameText(request.headers.get('X-Push-Secret') || '', env.PUSH_WEBHOOK_SECRET)) return json({ ok: false }, 401);
  let id;
  try { id = String((await request.json()).id || ''); } catch { id = ''; }
  if (!UUID.test(id)) return json({ ok: false }, 400);

  // On relit la notification dans la base : le contenu ne vient jamais de la requête.
  const [n] = await rest(env, `notifications?id=eq.${id}&select=recipient_user_id,event_id,title,message`);
  if (!n) return json({ ok: false }, 404);
  const subs = await rest(env, `push_subscriptions?user_id=eq.${n.recipient_user_id}&select=id,subscription_endpoint,subscription_keys`);
  const payload = JSON.stringify({
    title: n.title, body: n.message, tag: id,
    url: '/calendrier' + (n.event_id ? '#course=' + n.event_id : ''),
  });

  let sent = 0;
  for (const s of subs) {
    try {
      const res = await sendPush(s.subscription_endpoint, s.subscription_keys, payload, env);
      if (res.status === 404 || res.status === 410) { // téléphone désabonné : on oublie l'abonnement
        await rest(env, `push_subscriptions?id=eq.${s.id}`, { method: 'DELETE' });
      } else if (res.ok) sent++;
      else console.error('push', new URL(s.subscription_endpoint).host, res.status, await res.text());
    } catch (err) { console.error('push', err); }
  }
  return json({ ok: true, sent });
}

async function sendPush(endpoint, keys, payload, env) {
  if (!/^https:\/\//.test(endpoint) || !keys || !keys.p256dh || !keys.auth) throw new Error('abonnement invalide');
  const body = await encrypt(enc.encode(payload), b64d(keys.p256dh), b64d(keys.auth));
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapid(endpoint, env),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: '86400', Urgency: 'normal',
    },
    body,
  });
}

// VAPID (RFC 8292) : jeton signé ES256 qui prouve au service push que c'est bien notre serveur.
async function vapid(endpoint, env) {
  const pub = b64d(env.VAPID_PUBLIC_KEY);
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', x: b64e(pub.slice(1, 33)), y: b64e(pub.slice(33, 65)), d: env.VAPID_PRIVATE_KEY,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64e(enc.encode(JSON.stringify(o)));
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || 'https://smal-co-web.pages.dev',
  });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64e(new Uint8Array(sig))}, k=${env.VAPID_PUBLIC_KEY}`;
}

// Chiffrement du message (RFC 8291, aes128gcm, un seul bloc) : seul le téléphone peut le lire.
async function encrypt(plain, uaPublic, authSecret) {
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plain, new Uint8Array([2]))));
  const head = new Uint8Array(21);
  head.set(salt); new DataView(head.buffer).setUint32(16, 4096); head[20] = asPublic.length;
  return concat(head, asPublic, cipher);
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
function b64d(s) {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (String(s).length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function b64e(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function rest(env, path, init = {}) {
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`supabase ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function sameText(a, b) { // comparaison en temps constant
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
