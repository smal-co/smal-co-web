# Sécurité du site SMAL & CO

Ce dépôt est public : n'y mettez jamais de mot de passe, de clé ni de jeton.

## Configuration en place

**Site (Cloudflare Pages, projet `smal-co-web`, déployé depuis la branche `main`)**
- En-têtes de sécurité dans `_headers` : HSTS (préchargement), CSP stricte (scripts du site, Leaflet avec SRI, aucun cadre externe), X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy, COOP/CORP, `X-Robots-Tag: noindex`.
- Non-référencement : `robots.txt` (Disallow), meta `noindex, nofollow` sur toutes les pages.
- Signalement de faille : `/.well-known/security.txt` (renvoie vers la page Contact ; à renouveler avant la date `Expires`).
- Adresse e-mail de l'association absente du HTML : reconstituée par `assets/site.js` (attributs `data-u` / `data-d`).
- Aperçus de branches (`<branche>.smal-co-web.pages.dev`) : accessibles à qui a le lien, non indexés. Pour les protéger par connexion : Cloudflare → Pages → smal-co-web → Paramètres → Accès aux aperçus.

**Mesure d'audience anonyme (`assets/site.js` → `functions/api/track.js`, tableau de bord `/stats.html` → `functions/api/stats.js`)**
- Pages vues et clics (date, page, élément cliqué) enregistrés dans la base Cloudflare D1 liée sous le nom `DB` (Production seulement). Aucun cookie, aucune IP, aucun identifiant ; désactivée si le navigateur refuse le suivi.
- Tableau de bord protégé par la variable secrète `STATS_KEY` (au moins 20 caractères). Les données de plus de 13 mois sont supprimées à chaque consultation.
- Les textes cliqués viennent des visiteurs : le tableau de bord les affiche en texte brut, jamais en HTML.

**Formulaire de contact (`contact.html` → fonction `functions/api/contact.js`)**
- La fonction Cloudflare vérifie le message puis l'envoie par e-mail via Resend à la boîte de l'association.
- Réglages (Cloudflare → Pages → smal-co-web → Paramètres → Variables, Production et Preview) : `RESEND_API_KEY` (secret), `CONTACT_TO`, `CONTACT_FROM` facultatif (expéditeur d'un domaine vérifié chez Resend).
- Anti-robots : champ piège `bot-field`. Si des spams passent : ajouter Cloudflare Turnstile.
- Validation côté serveur : e-mail strict, nom ≤ 100 caractères, motif dans la liste, message 10 à 5 000 caractères, consentement obligatoire ; e-mail envoyé en texte brut.
- Objet fixe « REPONSE CONTACT SITE WEB - Nouveau message reçu » : filtre Gmail sur l'objet → libellé `website`. **Ne pas modifier** l'objet dans la fonction sans mettre à jour le filtre.
- En cas d'échec, le visiteur garde son message et voit l'adresse e-mail.
- Conservation annoncée : 3 ans au plus après le dernier échange (page Confidentialité).

## Contrôles automatiques
- **Sécurité quotidienne** (`.github/workflows/securite.yml`, chaque jour à 7 h, à chaque publication sur `main` ; la partie code tourne aussi sur chaque branche envoyée) :
  1. recherche de secrets dans tout l'historique (Gitleaks) et analyse statique du code (Semgrep) ;
  2. `.github/scripts/check-securite.mjs` sur le site en ligne : en-têtes identiques à `_headers`, fichiers en ligne identiques au dépôt, scripts externes avec empreinte, formulaire actif, `security.txt` valide, note Mozilla Observatory A+.
  Si tout réussit, le workflow commite `security-status.json`, lu par la vignette sécurité du pied de page (date du dernier audit ; « audit en retard » après 48 h sans réussite). En cas d'anomalie, GitHub envoie un e-mail au propriétaire du dépôt. Lancement manuel : onglet Actions → « Sécurité quotidienne » → Run workflow. Test local : `node .github/scripts/check-securite.mjs`.
- **Dependabot** (`.github/dependabot.yml`) : mises à jour hebdomadaires des actions GitHub.

Après une modification volontaire de `_headers` ou d'un script inline, mettre à jour les empreintes dans `_headers` ; le contrôle s'y réfère. Le commit quotidien du workflow garde le dépôt actif (GitHub met en pause les workflows planifiés après 60 jours sans commit). Pensez à `git pull` avant de modifier le site.

## Revue trimestrielle (janvier, avril, juillet, octobre)
- [ ] Cloudflare : membres du compte, jetons API, projets inutilisés, variables du projet `smal-co-web`.
- [ ] Resend : membres, clés API (supprimer celles qui ne servent plus).
- [ ] GitHub : collaborateurs du dépôt, clés et applications autorisées.
- [ ] Google (compte du président et boîte de l'association) : Bilan de sécurité, appareils connectés, applications tierces, transferts et filtres Gmail.
- [ ] Envoyer un message test depuis la page Contact et vérifier son arrivée sous `website`.
- [ ] Vérifier la date `Expires` de `security.txt`.

## En cas de compte compromis
1. **Couper l'accès** : changer le mot de passe du compte concerné (Google, Cloudflare, GitHub, Resend), puis se déconnecter de tous les appareils.
2. **Révoquer** : applications tierces Google, jetons API Cloudflare, clé API Resend (en recréer une et mettre à jour `RESEND_API_KEY`), clés d'accès GitHub.
3. **Vérifier les pièges** : règles de transfert et filtres Gmail, adresses de récupération, variables du projet Cloudflare, derniers déploiements Cloudflare (revenir à un déploiement sain si besoin).
4. **Prévenir** les partenaires dont les échanges ont pu être lus, et la CNIL sous 72 h si des données personnelles ont fuité.
5. **Noter** ce qui s'est passé et ce qui a été changé.
