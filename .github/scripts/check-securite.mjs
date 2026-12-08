// Contrôle du site en ligne, lancé chaque jour par .github/workflows/securite.yml.
// Si tout est bon : écrit security-status.json (lu par la vignette sécurité du pied de page). Sinon : sort en erreur.
// Usage : node .github/scripts/check-securite.mjs [https://site] [--write]
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const SITE = (process.argv.find((a) => a.startsWith('https://')) || 'https://smal-co-web.pages.dev').replace(/\/$/, '');
const WRITE = process.argv.includes('--write');
const errors = [];
const check = (ok, msg) => { if (!ok) errors.push(msg); console.log(`${ok ? 'OK ' : 'KO '} ${msg}`); };
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const get = (path, init) => fetch(SITE + path, { redirect: 'follow', ...init });

// 1. En-têtes : chaque en-tête du bloc /* de _headers doit être servi à l'identique
const block = readFileSync('_headers', 'utf8').split(/\r?\n/);
const start = block.indexOf('/*');
const expected = [];
for (const line of block.slice(start + 1)) {
  if (!/^\s+\S/.test(line)) break;
  const i = line.indexOf(':');
  expected.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
}
check(expected.length >= 8, `_headers : ${expected.length} en-têtes de sécurité déclarés`);
const home = await get('/');
for (const [name, value] of expected) check(home.headers.get(name) === value, `en-tête ${name}`);

// 2. Fichiers en ligne identiques au dépôt (pages, scripts, styles)
const files = execSync('git ls-files "*.html" "assets/*.js" "assets/*.css"', { encoding: 'utf8' }).split('\n').filter(Boolean);
for (const f of files) {
  const r = await get('/' + f);
  const committed = execSync(`git show HEAD:"${f}"`); // version commitée = version déployée (indépendant des fins de ligne locales)
  check(r.ok && sha(Buffer.from(await r.arrayBuffer())) === sha(committed), `fichier en ligne identique : ${f}`);
}

// 3. Scripts des pages : uniquement ceux du site, ou externes avec empreinte (SRI)
for (const f of files.filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(f, 'utf8');
  const bad = [...html.matchAll(/<script\b[^>]*\bsrc="(https?:[^"]+)"[^>]*>/g)].filter((m) => !/\bintegrity="sha(256|384|512)-/.test(m[0]));
  check(bad.length === 0, `scripts externes avec empreinte : ${f}`);
}

// 4. Formulaire : la fonction répond et refuse un envoi vide (sans envoyer d'e-mail)
const form = await get('/api/contact', { method: 'POST', headers: { Accept: 'application/json' } });
check(form.status === 400, `formulaire : envoi vide refusé (${form.status})`);

// 5. security.txt présent et non expiré
const st = await get('/.well-known/security.txt');
const exp = st.ok && (await st.text()).match(/^Expires:\s*(.+)$/m);
check(!!exp && new Date(exp[1]) > new Date(), 'security.txt présent et valide');

// 6. Note Mozilla Observatory
let grade = null;
try {
  const host = new URL(SITE).host;
  const o = await (await fetch(`https://observatory-api.mdn.mozilla.net/api/v2/scan?host=${host}`, { method: 'POST' })).json();
  grade = o.grade || null;
} catch {}
check(grade === 'A+', `Mozilla Observatory : ${grade}`);

if (errors.length) { console.error(`\n${errors.length} anomalie(s) :\n- ${errors.join('\n- ')}`); process.exit(1); }
if (WRITE) {
  const status = JSON.parse(readFileSync('security-status.json', 'utf8'));
  Object.assign(status, { lastCheck: new Date().toISOString(), status: 'verified', headersGrade: grade });
  writeFileSync('security-status.json', JSON.stringify(status, null, 2) + '\n');
}
console.log('\nTout est conforme.');
