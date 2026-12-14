/* =====================================================================
   SMAL & CO · Calendrier des courses (page calendrier.html)
   ---------------------------------------------------------------------
   Rôle : afficher le calendrier partagé et enregistrer les actions des
   membres dans la base Supabase (comptes individuels). Les règles de
   sécurité sont appliquées par la base elle-même (RLS) : ce fichier
   ne fait que l'affichage.

   Organisation du fichier :
     1. Outils (dates, création d'éléments HTML sans innerHTML)
     2. Connexion à Supabase
     3. Lecture / écriture des données (mêmes formes qu'avant pour l'affichage)
     4. Écran de connexion, mot de passe, demande d'invitation
     5. Calculs sur les données (partants, badges…)
     6. Affichage : en-tête, grille du mois, liste, fiche course
     7. Formulaire course, corbeille, message du lundi
     8. Événements (clics, onglets, clavier) et démarrage

   Sécurité : tout texte venant des coureurs est inséré avec textContent
   (jamais interprété comme du HTML), et seuls les liens https:// sont
   cliquables.
   ===================================================================== */
(function () {
  'use strict';

  /* -------------------------------------------------------------------
     1. OUTILS
     ----------------------------------------------------------------- */
  var OLD_STORE = 'smal-calendrier-v1'; // ancien stockage (code team) : effacé au démarrage
  var MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  var DOW = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  var COLOR = { velo: 'var(--velo)', trail: 'var(--trail)' };
  // Un seul statut par course : coureur (partant / inscrit) OU staff OU pas dispo. « Peut-être » ne reste que pour les anciennes réponses.
  var STATUTS = [['partant', 'Partant'], ['inscrit', 'Inscrit'], ['staff', 'Staff'], ['pas-dispo', 'Pas dispo']];
  var LABEL = { 'peut-etre': 'Peut-être' }; STATUTS.forEach(function (s) { LABEL[s[0]] = s[1]; });
  var ICON = { partant: '✓', inscrit: '★', staff: '🚗', 'pas-dispo': '✕' };

  function $(sel) { return document.querySelector(sel); }

  // h('div', {class: 'x'}, 'texte', autreElement) : crée un élément.
  // Les textes deviennent des nœuds texte : aucun risque d'injection HTML.
  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'style') el.style.cssText = v;
      else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
    el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  function fill(el) { el.replaceChildren(); for (var i = 1; i < arguments.length; i++) add(el, arguments[i]); }

  // Dates au format AAAA-MM-JJ, en heure locale (pas de décalage de fuseau).
  function parse(s) { if (!s) return null; var p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function today() { var t = new Date(); t.setHours(0, 0, 0, 0); return t; }
  function daysTo(s) { return Math.round((parse(s) - today()) / 864e5); }
  function fmt(s, o) { return parse(s).toLocaleDateString('fr-FR', o || { weekday: 'short', day: 'numeric', month: 'short' }); }
  function safeUrl(u) { return /^https:\/\/[^\s"'<>]+$/i.test(u || '') ? u : ''; }
  function plural(n, w) { return n + ' ' + w + (n > 1 ? 's' : ''); }

  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove('on'); }, 2400);
  }
  function notice(msg) { var n = $('#notice'); n.textContent = msg || ''; n.classList.toggle('on', !!msg); }

  /* -------------------------------------------------------------------
     2. CONNEXION À SUPABASE
     Adresse et clé PUBLIQUE lues sur /api/config (projet de test sur les
     aperçus, vrai projet en production). La session (jeton) est gardée
     par la bibliothèque Supabase dans le navigateur ; aucun cookie.
     ----------------------------------------------------------------- */
  var sb = null;
  var session = null; // { membre: id du compte, prenom, pole } une fois connecté et actif
  try { localStorage.removeItem(OLD_STORE); } catch (e) {}
  function err(msg, status) { var e = new Error(msg); e.status = status; return e; }
  // Erreur de la base -> message lisible + code (401 session, 403 refusé, 409 conflit).
  function chk(r) {
    if (!r.error) return r.data;
    var e = r.error, c = String(e.code || '');
    console.error(e);
    if (/fetch|network/i.test(e.message || '')) throw err('Pas de connexion. Vérifie ton réseau.', 0);
    if (c === 'PGRST301' || c === 'PGRST303' || /JWT/i.test(e.message || '')) throw err('Session expirée : reconnecte-toi.', 401);
    if (c === '42501') throw err(e.message && /administrateur|créateur/.test(e.message) ? e.message : 'Action non autorisée.', 403);
    if (c === '23505') throw err('Cet élément existe déjà.', 409);
    if (c === '23514' || c === '22P02' || c === '22007') throw err('Donnée refusée : vérifie les dates, les liens (https://) et la longueur des textes.', 400);
    throw err('Erreur serveur, réessaie dans un instant.', 500);
  }

  /* -------------------------------------------------------------------
     3. DONNÉES
     api('list' | 'saveCourse' | 'deleteCourse' | 'restoreCourse' | 'respond')
     renvoie les mêmes formes qu'avant : l'affichage ne change pas.
     ----------------------------------------------------------------- */
  function normalize(x) { return String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, ''); }
  function fromRow(e, name, reps) {
    return {
      id: e.id, legacy_id: e.legacy_id, pole: e.pole, nom: e.title, date_debut: e.event_date, date_fin: e.end_date,
      lieu: e.location, heure_depart: e.start_time ? e.start_time.slice(0, 5) : null, categorie: e.category,
      cloture_inscriptions: e.registration_deadline, lien_inscription: e.registration_url,
      engagement_equipe: e.team_entry, min_coureurs: e.min_riders || 0, staff_requis: e.staff_needed, roles_staff: e.staff_roles,
      infos: e.description, distance_km: e.distance_km, denivele_m: e.elevation_gain_m, organisateur: e.organizer, site_web: e.website_url,
      kind: e.kind || 'course', created_by: e.created_by, cree_par: name[e.created_by] || e.legacy_creator,
      modifie_par: name[e.updated_by], modifie_le: e.updated_at, reponses: reps, image: e.image_url
    };
  }
  function toRow(c) {
    return {
      pole: c.pole, title: c.nom, event_date: c.date_debut, end_date: c.date_fin || null, start_time: c.heure_depart || null,
      location: c.lieu || null, category: c.categorie || null, registration_deadline: c.cloture_inscriptions || null,
      registration_url: c.lien_inscription || null, team_entry: !!c.engagement_equipe,
      min_riders: c.engagement_equipe ? Math.max(1, Math.min(30, c.min_coureurs || 1)) : null,
      staff_needed: !!c.staff_requis, staff_roles: c.staff_requis ? (c.roles_staff || null) : null, description: c.infos || null,
      distance_km: c.distance_km || null, elevation_gain_m: c.denivele_m === '' || c.denivele_m == null ? null : c.denivele_m,
      organizer: c.organisateur || null, website_url: c.site_web || null
    };
  }
  // Sortie express : colonne « kind » envoyée seulement pour elles (les courses marchent même sans la migration 009).
  function toRowK(c) { var r = toRow(c); if (c.kind === 'sortie') r.kind = 'sortie'; return r; }
  var ACTIONS = {
    list: function () {
      return Promise.all([
        sb.from('events').select('*').order('event_date'),
        sb.from('event_participants').select('*'),
        sb.from('profiles').select('*'), // toutes les colonnes : marche avant comme après la migration 008 (disciplines, spécialités)
        sb.from('event_comments').select('event_id') // nombre de messages par course (sans erreur si la discussion n'existe pas encore en base)
      ]).then(function (r) {
        var events = chk(r[0]), parts = chk(r[1]), profiles = chk(r[2]);
        st.nComments = {}; (r[3].error ? [] : r[3].data).forEach(function (x) { st.nComments[x.event_id] = (st.nComments[x.event_id] || 0) + 1; });
        var name = {}; profiles.forEach(function (p) { name[p.id] = p.first_name; });
        var by = {};
        parts.forEach(function (x) {
          (by[x.event_id] = by[x.event_id] || []).push({
            // En base, Staff = 'pas-dispo' + staff_available ; un ancien doublon coureur + staff compte comme coureur (migration 010).
            course_id: x.event_id, membre_id: x.user_id, prenom: name[x.user_id] || '?', statut: x.status === 'pas-dispo' && x.staff_available ? 'staff' : x.status,
            covoit: x.carpool, covoit_places: x.carpool_seats, covoit_ville: x.carpool_city
          });
        });
        var limit = Date.now() - 30 * 864e5, courses = [], corbeille = [];
        events.forEach(function (e) {
          if (!e.deleted_at) courses.push(fromRow(e, name, by[e.id] || []));
          // shortcut: la corbeille n'affiche que 30 jours ; la purge définitive en base viendra avec les tâches planifiées.
          else if (Date.parse(e.deleted_at) > limit) corbeille.push({ id: e.id, nom: e.title, date_debut: e.event_date, supprime_par: name[e.deleted_by] || '?', supprime_le: e.deleted_at, created_by: e.created_by });
        });
        return {
          courses: courses, corbeille: corbeille, moi: session.membre, profiles: profiles,
          membres: profiles.filter(function (p) { return p.account_status === 'active'; }).map(function (p) { return { id: p.id, prenom: p.first_name }; })
        };
      });
    },
    saveCourse: function (p) {
      var c = p.course, row = toRowK(c);
      var saved = function (e) { return { course: { id: e.id, date_debut: e.event_date, pole: e.pole } }; };
      if (!c.id) {
        // Garde-fou doublon : même nom (sans accents ni espaces) à la même date.
        var dup = p.forcer ? Promise.resolve([]) : sb.from('events').select('title').eq('event_date', row.event_date).is('deleted_at', null).then(chk);
        return dup.then(function (list) {
          var d = list.find(function (x) { return normalize(x.title) === normalize(row.title); });
          if (d) throw err('Cette course existe déjà à cette date (' + d.title + ').', 409);
          return sb.from('events').insert(row).select('id, event_date, pole').single().then(chk);
        }).then(saved);
      }
      // Contrôle de version : refusé si quelqu'un a modifié la course depuis son ouverture.
      var q = sb.from('events').update(row).eq('id', c.id);
      if (p.version) q = q.eq('updated_at', p.version);
      return q.select('id, event_date, pole').then(chk).then(function (rows) {
        if (!rows.length) throw err('Modification refusée : la course vient d\'être modifiée par quelqu\'un d\'autre (recharge), ou seuls son créateur et les admins peuvent la modifier.', 403);
        return saved(rows[0]);
      });
    },
    deleteCourse: function (p) {
      return sb.from('events').update({ deleted_at: new Date().toISOString() }).eq('id', p.id).is('deleted_at', null).select('id').then(chk)
        .then(function (rows) { if (!rows.length) throw err('Seuls le créateur de la course et les admins peuvent la supprimer.', 403); return { id: p.id }; });
    },
    restoreCourse: function (p) {
      return sb.from('events').update({ deleted_at: null }).eq('id', p.id).select('id').then(chk)
        .then(function (rows) { if (!rows.length) throw err('Seuls le créateur de la course et les admins peuvent la restaurer.', 403); return { id: p.id }; });
    },
    respond: function (p) {
      var r = p.reponse, out = r.statut === 'pas-dispo' || r.statut === 'staff', cv = out ? '' : (r.covoit || '');
      if (!r.statut) return sb.from('event_participants').delete().eq('event_id', p.course_id).eq('user_id', session.membre).then(chk); // « Aucun »
      return sb.from('event_participants').upsert({
        event_id: p.course_id, user_id: session.membre, status: r.statut === 'staff' ? 'pas-dispo' : r.statut, staff_available: r.statut === 'staff', carpool: cv,
        carpool_seats: cv === 'propose' ? Math.max(1, Math.min(8, Number(r.covoit_places) || 1)) : 0,
        carpool_city: cv ? (String(r.covoit_ville || '').trim().slice(0, 40) || null) : null
      }, { onConflict: 'event_id,user_id' }).then(chk);
    }
  };
  function api(action, params) {
    if (!navigator.onLine) return Promise.reject(err('Hors connexion : lecture seule. Réessaie au retour du réseau.'));
    if (!sb || !session) return Promise.reject(err('Connexion requise.', 401));
    return ACTIONS[action](params || {});
  }
  function canEdit(c) { return st.admin || (c.created_by && c.created_by === st.moi); }

  /* -------------------------------------------------------------------
     ÉTAT DE LA PAGE
     ----------------------------------------------------------------- */
  var st = {
    disc: 'velo',                                   // onglet : velo, trail ou all
    month: new Date(today().getFullYear(), today().getMonth(), 1),
    courses: [], corbeille: [], membres: [], profiles: [], moi: null, admin: false,
    ready: false, open: null, edit: null, covoitDraft: null,
    nComments: {}, comments: {}, day: null, past: false  // discussion, jour touché dans la grille, liste « Passées »
  };

  /* -------------------------------------------------------------------
     4. ÉCRAN DE CONNEXION
     ----------------------------------------------------------------- */
  var gateView = null; // carte choisie : velo, trail ou all (vue ouverte après connexion)
  function showPanel(name) {
    document.querySelectorAll('#gatePanel [data-panel]').forEach(function (el) { el.hidden = el.dataset.panel !== name; });
    document.querySelectorAll('#gatePanel .err').forEach(function (el) { el.textContent = ''; });
  }
  function showGate(panel) {
    $('#app').hidden = true; $('#gate').hidden = false;
    showPanel(panel || 'login');
    pickView(gateView || 'all'); // plus de choix de carte : le formulaire s'affiche tout de suite
  }
  // Étape 1 : choix d'une carte. Les deux autres s'effacent, puis la carte et le code se centrent.
  var focusT = null;
  function pickView(v) {
    var g = $('#gate'), wasFocus = g.classList.contains('focus');
    gateView = v; clearTimeout(focusT);
    document.querySelectorAll('#poles .pole').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === v)); });
    if (!v) { g.classList.remove('focus', 'leaving'); $('#gatePanel').hidden = true; return; }
    if (v !== 'all') document.body.dataset.disc = v; // couleur d'accent du pôle choisi
    var calm = wasFocus || matchMedia('(prefers-reduced-motion: reduce)').matches;
    g.classList.add('leaving');
    focusT = setTimeout(function () {
      g.classList.remove('leaving'); g.classList.add('focus'); $('#gatePanel').hidden = false;
      window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
      if (!$('#loginForm').hidden) $('#loginEmail').focus({ preventScroll: true });
    }, calm ? 0 : 280);
  }
  $('#poles').addEventListener('click', function (e) { var b = e.target.closest('.pole'); if (b) pickView(b.dataset.v); });
  function showApp() { $('#gate').hidden = true; $('#app').hidden = false; }

  // Connexion, puis profil : seul un compte « actif » entre dans le calendrier.
  function busy(btn, on) { $(btn).disabled = on; }
  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var email = $('#loginEmail').value.trim(), pass = $('#loginPass').value;
    if (!email || !pass) { $('#loginErr').textContent = 'Indique ton adresse e-mail et ton mot de passe.'; return; }
    if (!sb) { $('#loginErr').textContent = 'Service indisponible, recharge la page.'; return; }
    busy('#loginBtn', true); $('#loginErr').textContent = '';
    sb.auth.signInWithPassword({ email: email, password: pass }).then(function (r) {
      if (r.error) {
        var m = r.error.message || '';
        throw err(/invalid login/i.test(m) ? 'Adresse ou mot de passe incorrect.'
          : /not confirmed/i.test(m) ? 'Adresse pas encore confirmée : ouvre d\'abord l\'e-mail d\'invitation.'
          : r.error.status === 429 ? 'Trop d\'essais : réessaie dans quelques minutes.'
          : /fetch|network/i.test(m) ? 'Pas de connexion. Vérifie ton réseau.' : 'Connexion impossible, réessaie.');
      }
      $('#loginPass').value = '';
      return afterLogin();
    }).catch(function (e2) { $('#loginErr').textContent = e2.message; })
      .then(function () { busy('#loginBtn', false); });
  });
  $('#forgotForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var email = $('#forgotEmail').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $('#forgotErr').textContent = 'Adresse e-mail invalide.'; return; }
    busy('#forgotBtn', true);
    sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/calendrier' }).then(function (r) {
      if (r.error && r.error.status === 429) throw err('Trop de demandes : réessaie dans quelques minutes.');
      // Même message que le compte existe ou non (on ne révèle pas qui est inscrit).
      showPanel('login'); toast('Si un compte existe, un e-mail vient de partir');
    }).catch(function (e2) { $('#forgotErr').textContent = e2.message; })
      .then(function () { busy('#forgotBtn', false); });
  });
  // Après le lien d'invitation ou de mot de passe oublié : choisir son mot de passe.
  $('#passForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var pass = $('#newPass').value;
    if (pass.length < 8) { $('#passErr').textContent = '8 caractères minimum.'; return; }
    busy('#passBtn', true);
    sb.auth.updateUser({ password: pass }).then(function (r) {
      if (r.error) throw err(/should be different/i.test(r.error.message || '') ? 'Choisis un mot de passe différent de l\'ancien.' : /weak|short|least/i.test(r.error.message || '') ? 'Mot de passe trop faible : allonge-le.' : 'Enregistrement impossible : le lien a peut-être expiré, redemande-le.');
      $('#newPass').value = ''; toast('Mot de passe enregistré');
      if (location.hash) history.replaceState(null, '', location.pathname);
      return afterLogin();
    }).catch(function (e2) { $('#passErr').textContent = e2.message; })
      .then(function () { busy('#passBtn', false); });
  });
  $('#requestForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var g = function (id) { return $(id).value.trim(); };
    var d = { first_name: g('#rFirst'), last_name: g('#rLast'), email: g('#rEmail'), message: g('#rMsg'), website: g('#rWebsite') };
    if (!d.first_name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) { $('#requestErr').textContent = 'Prénom et adresse e-mail valides obligatoires.'; return; }
    busy('#requestBtn', true);
    fetch('/api/inscription', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) })
      .then(function (r) { return r.json(); }, function () { throw err('Pas de connexion. Vérifie ton réseau.'); })
      .then(function (res) {
        if (!res.ok) throw err(res.error || 'Demande impossible.');
        ['#rFirst', '#rLast', '#rEmail', '#rMsg'].forEach(function (id) { $(id).value = ''; });
        showPanel('login'); toast('Demande envoyée au bureau');
      }).catch(function (e2) { $('#requestErr').textContent = e2.message; })
      .then(function () { busy('#requestBtn', false); });
  });
  $('#gatePanel').addEventListener('click', function (e) { var b = e.target.closest('[data-show]'); if (b) showPanel(b.dataset.show); });

  function afterLogin() {
    return sb.auth.getUser().then(function (r) {
      var u = r.data && r.data.user;
      if (!u) throw err('Session expirée : reconnecte-toi.', 401);
      return Promise.all([sb.from('profiles').select('first_name, account_status, primary_discipline, poles').eq('id', u.id).single(), sb.rpc('is_admin')])
        .then(function (res) {
          var p = chk(res[0]);
          if (p.account_status !== 'active') {
            $('#statusMsg').textContent = p.account_status === 'suspended'
              ? 'Ton compte est suspendu. Contacte le bureau de l\'association.'
              : 'Ton compte attend la validation d\'un administrateur. Tu recevras l\'accès très vite.';
            showGate('status'); return;
          }
          st.admin = chk(res[1]) === true; st.moi = u.id;
          // Calendriers autorisés : ceux du compte (les deux pour un admin). La base applique la même règle.
          var poles = st.admin ? ['velo', 'trail'] : ['velo', 'trail'].filter(function (x) { return (p.poles || []).indexOf(x) >= 0; });
          if (!poles.length) {
            $('#statusMsg').textContent = 'Ton compte n\'est rattaché à aucun calendrier (Vélo ou Trail) pour l\'instant. Demande à un administrateur de l\'ouvrir.';
            showGate('status'); return;
          }
          var pole = gateView && poles.indexOf(gateView) >= 0 ? gateView
            : poles.indexOf(p.primary_discipline === 'trail' || p.primary_discipline === 'course' ? 'trail' : 'velo') >= 0
              ? (p.primary_discipline === 'trail' || p.primary_discipline === 'course' ? 'trail' : 'velo') : poles[0];
          session = { membre: u.id, prenom: p.first_name, pole: pole, poles: poles };
          $('#adminBtn').hidden = !st.admin;
          if (gateView) history.replaceState(null, '', '#' + (poles.length > 1 || gateView === pole ? gateView : pole));
          showApp(); applyHash(); listen();
          return load().then(applyHash);
        });
    });
  }
  function logout() {
    // D'abord désabonner ce téléphone (tant que la session est valide), puis se déconnecter.
    return pushOff().catch(function () {}).then(function () {
      notifs = []; badge(); localStorage.removeItem(OFFLINE);
      session = null; st.ready = false; st.courses = []; st.admin = false;
      if (channel) { sb.removeChannel(channel); channel = null; }
      return sb.auth.signOut().catch(function () {});
    }).then(function () { showGate(); });
  }
  $('#statusOut').addEventListener('click', logout);

  // Temps réel : une course ou une réponse change ailleurs -> on recharge (regroupé).
  var channel = null, rtTimer = null, rtOk = false, lastLoad = 0;
  function listen() {
    if (channel) return;
    var soon = function () {
      clearTimeout(rtTimer);
      rtTimer = setTimeout(function () { if (quiet()) load(); }, 400);
    };
    channel = sb.channel('calendrier')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'event_participants' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'event_comments' }, function () { if (st.open) loadComments(st.open); soon(); })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'recipient_user_id=eq.' + session.membre },
        function (p) { toast('🔔 ' + p.new.title); loadNotifs(); })
      .subscribe(function (status) { rtOk = status === 'SUBSCRIBED'; });
    loadNotifs();
  }

  // Retour aux 3 cartes (efface aussi #velo/#trail/#all de l'adresse)
  $('#gateBack').addEventListener('click', function () {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    showGate(); $('#poles .pole').focus();
  });
  $('#logoutBtn').addEventListener('click', logout);

  /* -------------------------------------------------------------------
     CHARGEMENT DES DONNÉES (un seul appel pour tout l'écran)
     ----------------------------------------------------------------- */
  var loading = null;
  function load() {
    if (!session || !navigator.onLine) return Promise.resolve(); // hors ligne : on garde l'affichage
    if (loading) return loading;
    lastLoad = Date.now();
    loading = api('list').then(function (d) {
      st.courses = d.courses; st.corbeille = d.corbeille; st.membres = d.membres; st.moi = d.moi; st.profiles = d.profiles;
      st.ready = true; notice(''); render(); saveOffline(d);
    }).catch(function (err) {
      if (err.status === 401) { logout().then(function () { pickView(gateView || 'all'); $('#loginErr').textContent = err.message; }); return; }
      notice(err.message);
    }).then(function () { loading = null; });
    return loading;
  }

  /* -------------------------------------------------------------------
     5. CALCULS SUR LES DONNÉES
     ----------------------------------------------------------------- */
  function visible() {
    return st.courses.filter(function (c) { return st.disc === 'all' || c.pole === st.disc; })
      .sort(function (a, b) { return a.date_debut.localeCompare(b.date_debut); });
  }
  function upcoming() { var t = iso(today()); return visible().filter(function (c) { return (c.date_fin || c.date_debut) >= t; }); }
  function course(id) { return st.courses.find(function (c) { return c.id === id || c.legacy_id === id; }); }
  function mine(c) { return c.reponses.find(function (r) { return r.membre_id === st.moi; }); }
  function going(c) { return c.reponses.filter(function (r) { return r.statut === 'partant' || r.statut === 'inscrit'; }); }
  function iGo(c) { var m = mine(c); return !!m && (m.statut === 'partant' || m.statut === 'inscrit'); }
  function staffers(c) { return c.reponses.filter(function (r) { return r.statut === 'staff'; }); }
  function seats(c) { return c.reponses.filter(function (r) { return r.covoit === 'propose'; }).reduce(function (n, r) { return n + r.covoit_places; }, 0); }
  function seekers(c) { return c.reponses.filter(function (r) { return r.covoit === 'cherche'; }); }

  /* -------------------------------------------------------------------
     6. AFFICHAGE
     ----------------------------------------------------------------- */
  function render() { renderHead(); renderGrid(); renderList(); renderDrawer(); }

  // En-tête : titre, onglet actif, compteurs.
  function renderHead() {
    document.body.dataset.disc = st.disc === 'trail' ? 'trail' : 'velo';
    document.body.dataset.view = st.disc; // velo, trail ou all : photo de fond de l'en-tête
    document.querySelectorAll('.tabs button').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.d === st.disc)); });
    $('#heroEyebrow').textContent = { velo: 'Team Cyclisme · Saison 2027', trail: 'Team Running / Trail · Saison 2027', all: 'Les deux pôles · Saison 2027' }[st.disc];
    var t = { velo: ['Qui roule', 'où ce week-end ?'], trail: ['Qui court', 'où ce week-end ?'], all: ['Toute la team,', 'un seul calendrier.'] }[st.disc];
    fill($('#heroTitle'), t[0], h('br'), h('em', null, t[1]));
    var up = upcoming(); var n = up[0];
    $('#stCount').textContent = st.ready ? up.length : '–';
    $('#stNext').textContent = n ? (daysTo(n.date_debut) <= 0 ? 'Auj.' : 'J-' + daysTo(n.date_debut)) : '–';
    $('#stNextL').textContent = n ? n.nom : 'Prochaine course';
    $('#stMine').textContent = st.ready ? up.filter(iGo).length : '–';
    $('#meName').textContent = session ? session.prenom : '–'; $('#meProfile').dataset.profile = st.moi || '';
    var both = !session || !session.poles || session.poles.length > 1;
    document.body.dataset.poles = both ? 'both' : session.poles[0]; // un seul pôle : onglets et choix du pôle masqués
    $('#meBtn').hidden = !session;
    if (session) { var meP = profile(st.moi) || { first_name: session.prenom }; fill($('#meAv'), avatar(meP, 'hd')); fill($('#meAvBig'), avatar(meP, 'md')); }
    $('#trashBtn').textContent = 'Corbeille' + (st.corbeille.length ? ' (' + st.corbeille.length + ')' : '');
  }

  // Grille du mois, semaine du lundi au dimanche. dir = 1 / -1 : glissement vers le mois suivant / précédent.
  function chipsOf(list, k) {
    return list.filter(function (c) { return k >= c.date_debut && k <= (c.date_fin || c.date_debut); }).map(function (c) {
      var g = going(c).length;
      return h('button', { type: 'button', class: 'chip' + (iGo(c) ? ' mine' : '') + (c.kind === 'sortie' ? ' sortie' : ''), style: '--c:' + COLOR[c.pole], 'data-id': c.id, title: c.nom + (c.lieu ? ' — ' + c.lieu : '') },
        (c.kind === 'sortie' ? '⚡ ' : '') + c.nom, h('span', { class: 'who' }, g ? g + '✓' : ''));
    });
  }
  function renderGrid(dir) {
    var m = st.month;
    $('#calMonth').textContent = MONTHS[m.getMonth()];
    $('#calYear').textContent = m.getFullYear();
    var offset = (m.getDay() + 6) % 7;
    var start = new Date(m.getFullYear(), m.getMonth(), 1 - offset);
    var list = visible(); var t = iso(today());
    var cells = DOW.map(function (d) { return h('div', { class: 'dow' }, d); });
    for (var i = 0; i < 42; i++) {
      var d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      if (i >= 35 && d.getMonth() !== m.getMonth()) break;
      var k = iso(d);
      var out = d.getMonth() !== m.getMonth(), before = out && i < 7;
      var cls = ['day', out && 'out', before && 'prev', out && !before && 'next', (i % 7) >= 5 && 'we', k === t && 'today', k === st.day && 'sel'].filter(Boolean).join(' ');
      // Jours des mois voisins : de plus en plus estompés en s'éloignant du mois affiché (0 = collé, 1 = le plus loin).
      var far = out ? Math.min(1, ((before ? offset - i : d.getDate()) - 1) / 6) : 0;
      var chips = chipsOf(list, k);
      var dls = list.filter(function (c) { return c.cloture_inscriptions === k; }).map(function (c) {
        return h('button', { type: 'button', class: 'dl', 'data-id': c.id, title: 'Clôture des inscriptions : ' + c.nom }, '⏳ ' + c.nom);
      });
      cells.push(h('div', { class: cls, 'data-day': k, style: out ? '--far:' + far.toFixed(2) : null }, h('span', { class: 'n' }, d.getDate()), chips, dls));
    }
    // Grand écran : fin du mois précédent (jours absents de la grille) en aperçu estompé à gauche.
    var rows = cells.length / 7 - 1, gh = [h('div', { class: 'dow' }, MONTHS[(m.getMonth() + 11) % 12].slice(0, 3) + '.')];
    for (var j = rows; j >= 1; j--) {
      var gd = new Date(start.getFullYear(), start.getMonth(), start.getDate() - j), gk = iso(gd);
      gh.push(h('div', { class: 'day out' }, h('span', { class: 'n' }, gd.getDate()), chipsOf(list, gk)));
    }
    var gb = $('#ghost'); gb.style.gridTemplateRows = 'auto repeat(' + rows + ', 1fr)'; fill(gb, gh);
    var g = $('#grid'); fill(g, cells);
    if (dir) { g.classList.remove('slide-l', 'slide-r'); void g.offsetWidth; g.classList.add(dir > 0 ? 'slide-l' : 'slide-r'); }
    renderDay();
  }
  // Jour touché dans la grille (utile sur téléphone, où les courses sont de fines barres) : ses courses sous la grille.
  function renderDay() {
    var box = $('#dayList'), k = st.day;
    if (!k || !st.ready) { box.hidden = true; return; }
    var list = visible().filter(function (c) { return k >= c.date_debut && k <= (c.date_fin || c.date_debut); });
    box.hidden = false;
    fill(box, h('div', { class: 'sec-t' }, fmt(k, { weekday: 'long', day: 'numeric', month: 'long' })),
      list.length ? h('div', { class: 'list' }, list.map(item)) : h('div', { class: 'meta' }, 'Aucune course ce jour-là.'));
  }
  // Trackpad : balayage horizontal à deux doigts = mois suivant / précédent. Un seul mois par geste :
  // bloqué tant que l'élan du geste continue (250 ms sans événement pour débloquer). Défilement vertical intact.
  (function () {
    var acc = 0, lock = false, idle = null, reset = null;
    $('#grid').addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      clearTimeout(idle); idle = setTimeout(function () { lock = false; acc = 0; }, 250);
      if (lock) return;
      acc += e.deltaX; clearTimeout(reset); reset = setTimeout(function () { acc = 0; }, 300);
      if (Math.abs(acc) > 60) { lock = true; goMonth(acc > 0 ? 1 : -1); acc = 0; }
    }, { passive: false });
  })();
  function goMonth(n, keepDay) { if (!keepDay) st.day = null; st.month = new Date(st.month.getFullYear(), st.month.getMonth() + n, 1); renderGrid(n); }

  // Liste « À venir » avec les badges.
  function badges(c) {
    var g = going(c).length; var m = mine(c); var tags = [];
    if (m && m.statut !== 'pas-dispo') tags.push(h('span', { class: 'tag me' }, LABEL[m.statut]));
    tags.push(h('span', { class: 'tag' + (g ? ' go' : '') }, plural(g, 'partant')));
    if (c.engagement_equipe && c.min_coureurs && g < c.min_coureurs) tags.push(h('span', { class: 'tag need' }, 'Équipe ' + g + '/' + c.min_coureurs));
    if (c.staff_requis && !staffers(c).length) tags.push(h('span', { class: 'tag need' }, 'Staff recherché'));
    if (seekers(c).length) tags.push(h('span', { class: 'tag need' }, plural(seekers(c).length, 'cherche') + ' une place'));
    var dl = c.cloture_inscriptions ? daysTo(c.cloture_inscriptions) : null;
    if (dl !== null && dl >= 0 && dl <= 14) tags.push(h('span', { class: 'tag need' }, 'Inscr. J-' + dl));
    if (st.nComments[c.id]) tags.push(h('span', { class: 'tag' }, '💬 ' + st.nComments[c.id]));
    if (c.kind === 'sortie') tags.unshift(h('span', { class: 'tag sx' }, '⚡ Sortie express'));
    return tags;
  }
  // Une course dans une liste : date, nom, infos, badges et photo (si elle existe).
  function item(c) {
    var d = parse(c.date_debut);
    return h('button', { type: 'button', class: 'item' + (c.image ? ' has-img' : ''), style: '--c:' + COLOR[c.pole], 'data-id': c.id },
      h('div', { class: 'date' }, h('b', null, d.getDate()), h('span', null, fmt(c.date_debut, { month: 'short' }) + (d.getFullYear() !== today().getFullYear() ? ' ' + String(d.getFullYear()).slice(2) : ''))),
      h('div', null, h('h4', null, c.nom),
        h('div', { class: 'meta' }, [c.lieu, c.heure_depart && 'départ ' + c.heure_depart.replace(':', 'h'), c.categorie].filter(Boolean).join(' · ')),
        h('div', { class: 'tags' }, badges(c))),
      c.image ? photo('course-photos', c.image, 'thumb') : null);
  }
  // Liste de droite : « À venir » ou « Passées » (historique, la plus récente en premier).
  function renderList() {
    if (!st.ready) return;
    document.querySelectorAll('#listSeg button').forEach(function (b) { b.setAttribute('aria-pressed', String((b.dataset.past === '1') === st.past)); });
    $('#listTitle').textContent = st.past ? 'Passées' : 'À venir';
    var t = iso(today());
    var list = st.past ? visible().filter(function (c) { return (c.date_fin || c.date_debut) < t; }).reverse().slice(0, 40) : upcoming().slice(0, 15);
    if (!list.length) {
      fill($('#list'), st.past ? h('div', { class: 'empty' }, h('b', null, 'Pas encore d\'historique'), 'Les courses terminées apparaîtront ici, avec qui y était.')
        : h('div', { class: 'empty' }, h('b', null, 'Aucune course pour l\'instant'), 'Ajoute la première : date, lieu, lien d\'inscription. Toute la team la verra.'));
      return;
    }
    fill($('#list'), list.map(item));
  }

  // Lien « + Mon agenda » (Google Agenda, sans prénom).
  function gcalUrl(c) {
    var end = parse(c.date_fin || c.date_debut); end.setDate(end.getDate() + 1);
    var dates = c.heure_depart
      ? c.date_debut.replace(/-/g, '') + 'T' + c.heure_depart.replace(':', '') + '00/' + c.date_debut.replace(/-/g, '') + 'T' + String(Math.min(23, Number(c.heure_depart.slice(0, 2)) + 4)).padStart(2, '0') + c.heure_depart.slice(3) + '00'
      : c.date_debut.replace(/-/g, '') + '/' + iso(end).replace(/-/g, '');
    var p = new URLSearchParams({ action: 'TEMPLATE', text: c.nom + ' — SMAL & CO', dates: dates, ctz: 'Europe/Paris', location: c.lieu || '', details: [c.categorie, safeUrl(c.lien_inscription)].filter(Boolean).join('\n') });
    return 'https://calendar.google.com/calendar/render?' + p.toString();
  }

  // Fiche course (panneau latéral).
  function renderDrawer() {
    var dr = $('#drawer'); var c = st.open && course(st.open);
    if (!c) { dr.classList.remove('on'); $('#scrim').classList.remove('on'); dr.setAttribute('aria-hidden', 'true'); return; }
    var m = mine(c) || {}; var days = daysTo(c.date_debut); var url = safeUrl(c.lien_inscription);
    var by = function (s) { return c.reponses.filter(function (r) { return r.statut === s; }); };
    var ppl = function (list, extra) {
      return list.length
        ? h('div', { class: 'ppl' }, list.map(function (r) { return h('button', { type: 'button', class: 'p' + (r.membre_id === st.moi ? ' me' : ''), 'data-profile': r.membre_id }, avatar(profile(r.membre_id) || { first_name: r.prenom }, 'sm'), r.prenom + (extra ? extra(r) : '')); }))
        : h('div', { class: 'none' }, 'Personne pour l\'instant');
    };
    var cv = st.covoitDraft || { covoit: m.covoit || '', places: m.covoit_places || 3, ville: m.covoit_ville || '' };
    if (!(c.id in st.comments)) { st.comments[c.id] = null; loadComments(c.id); } // null = en cours de chargement
    // Message en cours d'écriture : conservé quand la fiche se redessine (réponse, temps réel).
    var ta = $('#cmtText'), draft = ta && dr.dataset.cid === c.id ? ta.value : '', typing = ta && document.activeElement === ta;
    var pick = st.picked; st.picked = null; var sx = c.kind === 'sortie';

    dr.style.setProperty('--c', COLOR[c.pole]); dr.dataset.cid = c.id;
    fill(dr,
      h('div', { class: 'dhead' + (c.image ? ' has-img' : '') },
        c.image ? photo('course-photos', c.image, 'banner') : null,
        h('button', { type: 'button', class: 'close', 'data-x': true, 'aria-label': 'Fermer' }, '✕'),
        h('div', { class: 'eyebrow' }, (sx ? 'Sortie express ' : '') + (c.pole === 'velo' ? 'Vélo' : 'Trail') + ' · ' + (days > 0 ? 'J-' + days : days === 0 ? 'Aujourd\'hui' : 'Passée')),
        h('h2', { class: 'disp' }, c.nom),
        h('div', { class: 'meta' }, fmt(c.date_debut, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
          + (c.date_fin && c.date_fin !== c.date_debut ? ' → ' + fmt(c.date_fin, { day: 'numeric', month: 'long' }) : '')
          + (c.heure_depart ? (sx ? ' · RDV ' : ' · départ ') + c.heure_depart.replace(':', 'h') : ''))),
      h('div', { class: 'dbody' },
        sx ? h('div', { class: 'facts' },
          h('div', { class: 'full' }, h('span', null, 'Rendez-vous'), h('b', null, c.lieu || '—')),
          h('div', null, h('span', null, 'Allure / distance'), h('b', null, c.categorie || '—')),
          h('div', null, h('span', null, 'Présents'), h('b', null, String(going(c).length))))
        : h('div', { class: 'facts' },
          h('div', null, h('span', null, 'Lieu'), h('b', null, c.lieu || '—')),
          h('div', null, h('span', null, 'Catégorie'), h('b', null, c.categorie || '—')),
          h('div', null, h('span', null, 'Inscriptions'), h('b', null, c.cloture_inscriptions ? 'Clôture ' + fmt(c.cloture_inscriptions) : '—')),
          h('div', null, h('span', null, 'Partants'), h('b', null, going(c).length + (c.engagement_equipe && c.min_coureurs ? ' / ' + c.min_coureurs + ' mini' : ''))),
          c.distance_km || c.denivele_m != null || c.organisateur ? h('div', { class: 'full' }, h('span', null, 'Parcours'), h('b', null,
            [c.distance_km && String(c.distance_km).replace('.', ',') + ' km', c.denivele_m != null && c.denivele_m + ' m D+', c.organisateur && 'Organisé par ' + c.organisateur].filter(Boolean).join(' · '))) : null,
          h('div', { class: 'full' }, h('span', null, 'Besoins'), h('b', null, [c.engagement_equipe ? 'Engagement en équipe' : 'Individuel', c.staff_requis ? 'Staff : ' + (c.roles_staff || 'oui') : 'Pas de staff requis'].join(' · ')))),

        // Ma réponse (sortie : un seul bouton « J'en suis »)
        sx ? h('div', { class: 'jen' },
          h('button', { type: 'button', class: 'btn jen-btn' + (pick ? ' pop' : ''), 'data-st': iGo(c) ? 'pas-dispo' : 'partant', 'aria-pressed': String(iGo(c)) }, iGo(c) ? '✓ J\'en suis' : 'J\'en suis'),
          h('span', { class: 'meta' }, plural(going(c).length, 'présent')))
        : h('div', null, h('div', { class: 'sec-t' }, 'Ma réponse'),
          h('div', { class: 'rsvp', role: 'group', 'aria-label': 'Ma réponse' }, STATUTS.map(function (s) {
            var st0 = s[0] === 'staff';
            return h('button', { type: 'button', class: 'st-' + s[0] + (pick === s[0] ? ' pop' : ''), 'data-st': s[0], 'aria-pressed': String(m.statut === s[0]), title: st0 ? 'Voiture, ravito, assistance' : null },
              h('span', { class: 'dot', 'aria-hidden': 'true' }, ICON[s[0]]), h('span', { class: 'lbl' }, s[1]), st0 ? h('span', { class: 'sub' }, 'Voiture, ravito…') : null);
          }))),

        // Covoiturage
        m.statut && m.statut !== 'pas-dispo' && m.statut !== 'staff' ? h('div', { class: 'covoit' },
          h('div', { class: 'sec-t' }, 'Covoiturage'),
          h('div', { class: 'seg3' }, [['', 'Rien'], ['propose', 'J\'ai des places'], ['cherche', 'Je cherche']].map(function (o) {
            return h('button', { type: 'button', 'data-cv': o[0], 'aria-pressed': String(cv.covoit === o[0]) }, o[1]);
          })),
          cv.covoit ? h('div', { class: 'covoit-row' },
            cv.covoit === 'propose' ? h('input', { type: 'number', min: '1', max: '8', value: cv.places, id: 'cvPlaces', 'aria-label': 'Nombre de places' }) : h('span'),
            h('input', { id: 'cvVille', maxlength: '40', value: cv.ville, placeholder: 'Ville de départ', 'aria-label': 'Ville de départ' }),
            h('button', { type: 'button', class: 'btn primary', 'data-cvsave': true }, 'OK')) : null,
          (cv.covoit !== (m.covoit || '')) && !cv.covoit ? h('button', { type: 'button', class: 'btn', 'data-cvsave': true }, 'Enregistrer') : null
        ) : null,

        // Qui va
        sx ? h('div', { class: 'people' },
          h('h5', null, 'Présents (' + going(c).length + ')'), ppl(going(c)),
          h('h5', null, 'Places en voiture (' + seats(c) + ')'), ppl(c.reponses.filter(function (r) { return r.covoit === 'propose'; }), function (r) { return ' · ' + r.covoit_places + ' pl.' + (r.covoit_ville ? ' depuis ' + r.covoit_ville : ''); }))
        : h('div', { class: 'people' },
          h('h5', null, 'Inscrits (' + by('inscrit').length + ')'), ppl(by('inscrit')),
          h('h5', null, 'Partants (' + by('partant').length + ')'), ppl(by('partant')),
          by('peut-etre').length ? h('h5', null, 'Peut-être (' + by('peut-etre').length + ')') : null, by('peut-etre').length ? ppl(by('peut-etre')) : null,
          h('h5', null, 'Staff (' + staffers(c).length + ')'), ppl(staffers(c)),
          h('h5', null, 'Places en voiture (' + seats(c) + ')'), ppl(c.reponses.filter(function (r) { return r.covoit === 'propose'; }), function (r) { return ' · ' + r.covoit_places + ' pl.' + (r.covoit_ville ? ' depuis ' + r.covoit_ville : ''); }),
          h('h5', null, 'Cherchent une place (' + seekers(c).length + ')'), ppl(seekers(c), function (r) { return r.covoit_ville ? ' · ' + r.covoit_ville : ''; })),

        c.infos ? h('div', null, h('div', { class: 'sec-t' }, 'Infos'), h('div', { class: 'notes' }, c.infos)) : null,
        // Pont WhatsApp : message prêt à envoyer, carte bilan (course passée ou avec photo)
        h('div', { class: 'links share' },
          h('button', { type: 'button', class: 'btn wa', 'data-wa': true }, 'Partager sur WhatsApp'),
          !sx && (days < 0 || c.image) ? h('button', { type: 'button', class: 'btn', 'data-bilan': true }, 'Générer la carte bilan') : null),
        discussion(c),
        h('div', { class: 'links' },
          url ? h('a', { class: 'btn primary', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'S\'inscrire ↗') : null,
          safeUrl(c.site_web) ? h('a', { class: 'btn', href: safeUrl(c.site_web), target: '_blank', rel: 'noopener noreferrer' }, 'Site officiel ↗') : null,
          h('a', { class: 'btn', href: gcalUrl(c), target: '_blank', rel: 'noopener noreferrer' }, '+ Mon agenda'),
          canEdit(c) ? h('button', { type: 'button', class: 'btn', 'data-edit': true }, 'Modifier') : null,
          h('button', { type: 'button', class: 'btn', 'data-share': true }, 'Copier le lien')),
        h('div', { class: 'meta' }, 'Ajoutée par ' + (c.cree_par || '?') + (c.modifie_par && c.modifie_par !== c.cree_par ? ' · modifiée par ' + c.modifie_par : '')),
        canEdit(c) ? h('button', { type: 'button', class: 'danger', 'data-del': true }, sx ? 'Supprimer la sortie' : 'Supprimer la course') : null));
    dr.classList.add('on'); $('#scrim').classList.add('on'); dr.setAttribute('aria-hidden', 'false');
    var nt = $('#cmtText'); if (nt && draft) { nt.value = draft; grow(nt); } if (nt && typing) nt.focus({ preventScroll: true });
  }

  /* -------------------------------------------------------------------
     DISCUSSION (messages sous chaque fiche course)
     Lecture / écriture directes dans Supabase (table event_comments) ;
     la base fixe l'auteur et l'heure, et applique la cloison Vélo / Trail.
     ----------------------------------------------------------------- */
  function when(ts) {
    var s = (Date.now() - Date.parse(ts)) / 1000;
    if (s < 60) return 'à l\'instant';
    if (s < 3600) return 'il y a ' + Math.floor(s / 60) + ' min';
    if (s < 86400) return 'il y a ' + Math.floor(s / 3600) + ' h';
    return new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function grow(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, 180) + 'px'; t.style.overflowY = t.scrollHeight > 180 ? 'auto' : 'hidden'; }
  function loadComments(id) {
    if (!sb || !session || !navigator.onLine) { st.comments[id] = st.comments[id] || []; return Promise.resolve(); }
    return sb.from('event_comments').select('id, user_id, body, created_at').eq('event_id', id).order('created_at').limit(200)
      .then(function (r) {
        st.comments[id] = r.error ? [] : r.data; st.nComments[id] = st.comments[id].length;
        if (st.open === id) renderDrawer();
      });
  }
  function discussion(c) {
    var list = st.comments[c.id];
    return h('div', { class: 'cmts' },
      h('div', { class: 'sec-t' }, 'Discussion' + (list && list.length ? ' (' + list.length + ')' : '')),
      !list ? h('div', { class: 'meta' }, 'Chargement…')
        : list.length ? h('div', { class: 'cmt-list' }, list.map(function (x) {
          var p = profile(x.user_id) || { first_name: '?' };
          return h('div', { class: 'cmt' + (x.user_id === st.moi ? ' own' : '') },
            h('button', { type: 'button', class: 'cmt-av', 'data-profile': x.user_id, 'aria-label': 'Profil de ' + p.first_name }, avatar(p, 'sm2')),
            h('div', { class: 'cmt-b' },
              h('div', { class: 'cmt-h' }, h('b', null, p.first_name), h('small', null, when(x.created_at)),
                x.user_id === st.moi || st.admin ? h('button', { type: 'button', class: 'cmt-del', 'data-cdel': x.id, 'aria-label': 'Effacer ce message' }, '✕') : null),
              h('p', null, x.body)));
        }))
        : h('div', { class: 'meta' }, 'Aucun message. Lance la discussion : horaires, rendez-vous, parcours…'),
      h('form', { class: 'cmt-form', id: 'cmtForm', novalidate: true },
        h('textarea', { id: 'cmtText', maxlength: '1000', rows: '1', placeholder: 'Écrire à la team…', 'aria-label': 'Ton message', oninput: function (e) { grow(e.target); } }),
        h('button', { type: 'submit', class: 'btn primary', id: 'cmtSend' }, 'Envoyer')),
      h('small', { class: 'hint' }, 'Visible par les membres du pôle. Pas d\'information de santé, d\'adresse ni de téléphone.'));
  }
  document.addEventListener('submit', function (e) {
    if (e.target.id !== 'cmtForm') return;
    e.preventDefault();
    var c = st.open && course(st.open), t = $('#cmtText'), body = t.value.trim();
    if (!c || !body) return;
    if (!navigator.onLine) { toast('Hors connexion : réessaie au retour du réseau.'); return; }
    $('#cmtSend').disabled = true;
    sb.from('event_comments').insert({ event_id: c.id, body: body }).then(chk).then(function () {
      t.value = ''; return loadComments(c.id);
    }).catch(function (e2) { toast(e2.message); var b = $('#cmtSend'); if (b) b.disabled = false; });
  });
  function deleteComment(btn) {
    if (!btn.dataset.confirm) { btn.dataset.confirm = '1'; btn.textContent = 'Effacer ?'; btn.classList.add('ask'); return; }
    var id = btn.dataset.cdel, cid = st.open;
    sb.from('event_comments').delete().eq('id', id).select('id').then(chk).then(function (rows) {
      if (!rows.length) throw err('Seuls l\'auteur et les admins peuvent effacer ce message.', 403);
      return loadComments(cid);
    }).catch(function (e2) { toast(e2.message); });
  }

  function openCourse(id) {
    st.open = id; st.covoitDraft = null; renderDrawer();
    if (st.comments[id]) loadComments(id); // affiche la copie, rafraîchit en fond
    var dr = $('#drawer'); dr.classList.add('opening'); dr.scrollTop = 0;
    clearTimeout(dr._t); dr._t = setTimeout(function () { dr.classList.remove('opening'); }, 600);
  }
  function closeCourse() { st.open = null; st.covoitDraft = null; renderDrawer(); if (/^#course=/.test(location.hash)) history.replaceState(null, '', '#' + st.disc); }

  /* -------------------------------------------------------------------
     RÉPONSES (statut, staff, covoiturage)
     Affichage immédiat (optimiste), puis enregistrement ; en cas d'échec
     on recharge pour revenir à l'état réel.
     ----------------------------------------------------------------- */
  var respQ = Promise.resolve();
  function respond(c, patch) {
    var m = mine(c) || {};
    var rep = Object.assign({ statut: m.statut, covoit: m.covoit || '', covoit_places: m.covoit_places || 0, covoit_ville: m.covoit_ville || '' }, patch);
    if (!rep.statut) { toast('Choisis d\'abord Partant, Inscrit, Staff ou Pas dispo'); return; }
    if (rep.statut === 'pas-dispo' || rep.statut === 'staff') { rep.covoit = ''; rep.covoit_places = 0; rep.covoit_ville = ''; }
    var local = { membre_id: st.moi, prenom: session.prenom, ...rep };
    c.reponses = c.reponses.filter(function (r) { return r.membre_id !== st.moi; }).concat([local]);
    st.covoitDraft = null; st.picked = patch.statut || null; render();
    // Envois à la file : deux touches rapides (Staff puis Partant) arrivent en base dans le bon ordre.
    respQ = respQ.then(function () { return api('respond', { course_id: c.id, reponse: rep }); }).then(function () { toast('Réponse enregistrée'); })
      .catch(function (err) { toast(err.message); load(); });
  }

  /* -------------------------------------------------------------------
     7. FORMULAIRE COURSE
     ----------------------------------------------------------------- */
  var fDisc = 'velo';
  function setFormDisc(v) {
    if (session && session.poles && session.poles.indexOf(v) < 0) v = session.pole;
    fDisc = v;
    document.querySelectorAll('#fDisc button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === v)); });
    $('#fCat').placeholder = v === 'velo' ? 'Open 2-3 · 95 km' : 'Trail 32 km · 1 200 D+';
  }
  function openForm(c, kind) {
    st.edit = c ? c.id : null;
    st.formKind = c ? c.kind : (kind || 'course'); var sx = st.formKind === 'sortie';
    $('#raceForm').classList.toggle('sortie', sx);
    $('#formTitle').textContent = sx ? (c ? 'Modifier la sortie' : 'Lancer une sortie') : c ? 'Modifier la course' : 'Ajouter une course';
    $('#formEyebrow').textContent = c ? 'Édition' : sx ? 'Sortie express · 10 secondes' : 'Nouvelle course';
    $('#fName').placeholder = sx ? 'Ex. Boucle des Abers' : 'Ex. Grand Prix de Plouzané';
    $('#fPace').value = c && sx ? c.categorie || '' : ''; $('#fTimeX').value = c && sx ? c.heure_depart || '' : '';
    setFormDisc(c ? c.pole : (st.disc === 'all' ? (session.pole || 'velo') : st.disc));
    var v = function (id, val) { $(id).value = val || ''; };
    v('#fName', c && c.nom); v('#fDate', c && c.date_debut); v('#fEnd', c && c.date_fin); v('#fPlace', c && c.lieu);
    v('#fTime', c && c.heure_depart); v('#fCat', c && c.categorie); v('#fDeadline', c && c.cloture_inscriptions);
    v('#fUrl', c && c.lien_inscription); v('#fTeamMin', c && c.min_coureurs); v('#fStaffRoles', c && c.roles_staff); v('#fNotes', c && c.infos);
    v('#fKm', c && c.distance_km); $('#fDplus').value = c && c.denivele_m != null ? c.denivele_m : ''; v('#fOrga', c && c.organisateur); v('#fSite', c && c.site_web);
    $('#fTeam').checked = !!(c && c.engagement_equipe); $('#fStaff').checked = !!(c && c.staff_requis);
    var me0 = c && mine(c); $('#fMine').value = me0 && LABEL[me0.statut] && me0.statut !== 'peut-etre' ? me0.statut : '';
    fPhoto = { blob: null, remove: false }; $('#fPhoto').value = ''; showFormPhoto(null);
    if (c && c.image) privImg('course-photos', c.image).then(function (src) { if (!fPhoto.blob && !fPhoto.remove) showFormPhoto(src); }, function () {});
    $('#fErr').textContent = ''; $('#fForce').hidden = true;
    // Détails facultatifs : ouverts seulement si la course en contient déjà.
    $('#fMore').open = !!(c && (c.heure_depart || c.date_fin || c.categorie || c.cloture_inscriptions || c.engagement_equipe || c.staff_requis || c.infos || c.distance_km || c.denivele_m != null || c.organisateur || c.site_web));
    syncChecks();
    $('#formModal').classList.add('on'); setTimeout(function () { $('#fName').focus(); }, 50);
  }
  function readForm() {
    var g = function (id) { return $(id).value.trim(); };
    return {
      id: st.edit || undefined, pole: fDisc, nom: g('#fName'), date_debut: g('#fDate'), date_fin: g('#fEnd'), lieu: g('#fPlace'),
      kind: st.formKind, heure_depart: st.formKind === 'sortie' ? g('#fTimeX') : g('#fTime'), categorie: st.formKind === 'sortie' ? g('#fPace') : g('#fCat'), cloture_inscriptions: g('#fDeadline'), lien_inscription: g('#fUrl'),
      engagement_equipe: $('#fTeam').checked, min_coureurs: Number(g('#fTeamMin')) || 0,
      staff_requis: $('#fStaff').checked, roles_staff: g('#fStaffRoles'), infos: g('#fNotes'),
      distance_km: g('#fKm') === '' ? null : Number(g('#fKm')), denivele_m: g('#fDplus') === '' ? null : Number(g('#fDplus')),
      organisateur: g('#fOrga'), site_web: g('#fSite')
    };
  }
  function saveForm(forcer) {
    var c = readForm();
    // Contrôles rapides côté téléphone (l'API revérifie tout de son côté).
    if (!c.nom || !c.date_debut) { $('#fErr').textContent = 'Le nom et la date sont obligatoires.'; return; }
    if (c.kind === 'sortie' && !c.heure_depart) { $('#fErr').textContent = 'Indique l\'heure du rendez-vous.'; return; }
    if (c.date_fin && c.date_fin < c.date_debut) { $('#fErr').textContent = 'La date de fin est avant la date de début.'; return; }
    if (c.lien_inscription && !safeUrl(c.lien_inscription)) { $('#fErr').textContent = 'Le lien doit commencer par https://'; return; }
    if (c.site_web && !safeUrl(c.site_web)) { $('#fErr').textContent = 'Le site officiel doit commencer par https://'; return; }
    if (c.distance_km != null && !(c.distance_km > 0 && c.distance_km < 10000)) { $('#fErr').textContent = 'Distance invalide (en km, ex. 95 ou 12,5).'; return; }
    if (c.denivele_m != null && !(Number.isInteger(c.denivele_m) && c.denivele_m >= 0 && c.denivele_m < 100000)) { $('#fErr').textContent = 'Dénivelé invalide (en mètres, nombre entier).'; return; }
    if (c.engagement_equipe && !c.min_coureurs) { $('#fErr').textContent = 'Indique le nombre minimum de coureurs pour l\'équipe.'; return; }
    var old = st.edit && course(st.edit);
    $('#fSave').disabled = true; $('#fErr').textContent = '';
    api('saveCourse', { course: c, version: old ? old.modifie_le : undefined, forcer: !!forcer }).then(function (d) {
      // La course est enregistrée : un échec de la photo ne doit pas la faire ressaisir (doublon).
      // Ma participation (un seul statut) : enregistrée seulement si elle change.
      var was = old && mine(old), want = c.kind === 'sortie' ? null : $('#fMine').value;
      var rsvp = want === null || want === ((was && was.statut) || '') || (!want && !was) ? Promise.resolve()
        : api('respond', { course_id: d.course.id, reponse: { statut: want, covoit: (want !== 'staff' && want !== 'pas-dispo' && was && was.covoit) || '', covoit_places: was && was.covoit_places, covoit_ville: was && was.covoit_ville } });
      return rsvp.catch(function (e2) { toast(e2.message); }).then(function () { return savePhoto(d.course.id, old && old.image); }).catch(function (e2) { toast(e2.message); }).then(function () { return d; });
    }).then(function (d) {
      $('#formModal').classList.remove('on');
      var d0 = parse(d.course.date_debut); st.month = new Date(d0.getFullYear(), d0.getMonth(), 1);
      if (st.disc !== 'all' && st.disc !== d.course.pole) st.disc = d.course.pole;
      toast(old ? 'Course mise à jour' : 'Course ajoutée');
      return load().then(function () { openCourse(d.course.id); });
    }).catch(function (err) {
      $('#fErr').textContent = err.message;
      $('#fForce').hidden = err.status !== 409 || !!old; // doublon : proposer « Ajouter quand même »
    }).then(function () { $('#fSave').disabled = false; });
  }
  // Photo de la course : bandeau 16/9 réduit sur le téléphone, rangé dans l'espace privé « course-photos/<id de la course>/ ».
  var fPhoto = { blob: null, remove: false };
  function showFormPhoto(src) {
    var p = $('#fPhotoPrev'); p.hidden = !src; fill(p, src ? h('img', { src: src, alt: '' }) : null);
    $('#fPhotoLbl').textContent = src ? 'Changer la photo' : 'Ajouter une photo'; $('#fPhotoDel').hidden = !src;
  }
  $('#fPhoto').addEventListener('change', function () {
    var fl = this.files[0]; if (!fl) return;
    $('#fErr').textContent = '';
    shrink(fl, 1280, 720).then(function (b) { fPhoto = { blob: b, remove: false }; return asDataUrl(b); })
      .then(showFormPhoto).catch(function () { $('#fErr').textContent = 'Photo illisible : essaie une autre image (JPEG, PNG, HEIC).'; });
  });
  $('#fPhotoDel').addEventListener('click', function () { fPhoto = { blob: null, remove: true }; $('#fPhoto').value = ''; showFormPhoto(null); });
  function savePhoto(id, old) {
    if (!fPhoto.blob && !(fPhoto.remove && old)) return Promise.resolve();
    var path = fPhoto.blob ? id + '/' + Date.now() + '.jpg' : null;
    var up = path ? sb.storage.from('course-photos').upload(path, fPhoto.blob, { contentType: 'image/jpeg' })
      .then(function (r) { if (r.error) { console.error(r.error); throw err('Course enregistrée, mais la photo n\'a pas pu être envoyée : réessaie avec « Modifier ».'); } }) : Promise.resolve();
    return up.then(function () { return sb.from('events').update({ image_url: path }).eq('id', id).select('id').then(chk); })
      .then(function () { if (old) sb.storage.from('course-photos').remove([old]); }); // ancienne photo, sans attendre
  }

  // Les champs « Coureurs mini » et « Rôles staff » n'apparaissent que si la case est cochée.
  function syncChecks() { $('#fTeamMinBox').hidden = !$('#fTeam').checked; $('#fStaffRolesBox').hidden = !$('#fStaff').checked; }
  $('#fTeam').addEventListener('change', syncChecks); $('#fStaff').addEventListener('change', syncChecks);
  $('#fDisc').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) setFormDisc(b.dataset.v); });
  $('#raceForm').addEventListener('submit', function (e) { e.preventDefault(); saveForm(false); });
  $('#fForce').addEventListener('click', function () { saveForm(true); });

  /* -------------------------------------------------------------------
     CORBEILLE
     ----------------------------------------------------------------- */
  function openTrash() {
    var list = st.corbeille;
    fill($('#trashList'), list.length ? list.map(function (t) {
      return h('div', { class: 'trow' },
        h('div', null, h('b', null, t.nom), h('div', { class: 'meta' }, fmt(t.date_debut, { day: 'numeric', month: 'long', year: 'numeric' }) + ' · supprimée par ' + t.supprime_par)),
        canEdit(t) ? h('button', { type: 'button', class: 'btn', onclick: function (e) { restore(t.id, e.currentTarget); } }, 'Restaurer') : null);
    }) : h('div', { class: 'empty' }, h('b', null, 'Corbeille vide'), 'Une course supprimée reste ici 30 jours, puis disparaît.'));
    $('#trashModal').classList.add('on');
  }
  function restore(id, btn) {
    btn.disabled = true;
    api('restoreCourse', { id: id }).then(function () { toast('Course restaurée'); return load(); }).then(openTrash)
      .catch(function (err) { toast(err.message); btn.disabled = false; });
  }

  /* -------------------------------------------------------------------
     ADMINISTRATION : invitations, demandes d'inscription, comptes
     Le bouton « Membres » n'apparaît qu'aux admins ; la base refuse de
     toute façon ces actions à un simple membre (règles RLS).
     ----------------------------------------------------------------- */
  var ACCOUNT = { active: 'Actif', pending: 'En attente', suspended: 'Suspendu' };
  function fullName(p) { return p.first_name + (p.last_name ? ' ' + p.last_name : ''); }
  function adminDo(btn, query, ok) {
    btn.disabled = true;
    query.then(chk).then(function () { toast(ok); openAdmin(); }).catch(function (e) { toast(e.message); btn.disabled = false; });
  }
  function openAdmin() {
    Promise.all([
      sb.from('profiles').select('id, first_name, last_name, account_status, poles').order('first_name'),
      sb.from('user_roles').select('user_id'),
      sb.from('membership_requests').select('id, email, first_name, last_name, message').eq('status', 'pending').order('created_at')
    ]).then(function (r) {
      var profiles = chk(r[0]), admins = chk(r[1]).map(function (x) { return x.user_id; }), reqs = chk(r[2]);
      fill($('#reqList'), reqs.length ? reqs.map(function (q) {
        return h('div', { class: 'trow' },
          h('div', null, h('b', null, fullName(q)), h('div', { class: 'meta' }, q.email + (q.message ? ' · ' + q.message : ''))),
          h('div', { class: 'links' },
            h('button', { type: 'button', class: 'btn primary', onclick: function () {
              $('#iFirst').value = q.first_name; $('#iLast').value = q.last_name || ''; $('#iEmail').value = q.email;
              $('#inviteForm').dataset.request = q.id; $('#iErr').textContent = 'Choisis son ou ses calendriers, puis « Envoyer l\'invitation ».';
              $('#inviteForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
            } }, 'Inviter…'),
            h('button', { type: 'button', class: 'btn', onclick: function (e) {
              adminDo(e.currentTarget, sb.from('membership_requests').update({ status: 'rejected', reviewed_at: new Date().toISOString(), reviewed_by: st.moi }).eq('id', q.id), 'Demande refusée');
            } }, 'Refuser')));
      }) : h('div', { class: 'meta' }, 'Aucune demande en attente.'));
      fill($('#memberList'), profiles.map(function (p) {
        var isAdmin = admins.indexOf(p.id) >= 0, me = p.id === st.moi, on = p.account_status === 'active';
        return h('div', { class: 'trow' },
          h('div', null, h('button', { type: 'button', class: 'me-name', 'data-profile': p.id }, fullName(p)), h('div', { class: 'meta' }, ACCOUNT[p.account_status] + (isAdmin ? ' · Admin (voit tout)' : '') + (me ? ' · toi' : '')),
            h('div', { class: 'pole-pick' }, [['velo', 'Vélo'], ['trail', 'Trail']].map(function (x) {
              var box = h('input', { type: 'checkbox', checked: (p.poles || []).indexOf(x[0]) >= 0 });
              box.addEventListener('change', function () {
                var next = ['velo', 'trail'].filter(function (k) { return k === x[0] ? box.checked : (p.poles || []).indexOf(k) >= 0; });
                sb.from('profiles').update({ poles: next }).eq('id', p.id).select('id').then(chk).then(function () {
                  p.poles = next; toast(fullName(p) + ' : ' + (next.length ? next.map(function (k) { return k === 'velo' ? 'Vélo' : 'Trail'; }).join(' + ') : 'aucun calendrier'));
                }).catch(function (e2) { box.checked = !box.checked; toast(e2.message); });
              });
              return h('label', { class: 'pill-check' }, box, x[1]);
            }))),
          me ? null : h('div', { class: 'links' }, // pas d'action sur soi-même (on ne peut pas se retirer le dernier rôle admin par erreur)
            h('button', { type: 'button', class: 'btn', onclick: function (e) {
              adminDo(e.currentTarget, sb.from('profiles').update({ account_status: on ? 'suspended' : 'active' }).eq('id', p.id), on ? 'Compte suspendu' : 'Compte activé');
            } }, on ? 'Suspendre' : 'Activer'),
            h('button', { type: 'button', class: 'btn', onclick: function (e) {
              adminDo(e.currentTarget, isAdmin ? sb.from('user_roles').delete().eq('user_id', p.id) : sb.from('user_roles').insert({ user_id: p.id, granted_by: st.moi }), isAdmin ? 'Rôle admin retiré' : 'Nommé admin');
            } }, isAdmin ? 'Retirer admin' : 'Nommer admin')));
      }));
      $('#adminModal').classList.add('on');
    }).catch(function (e) { toast(e.message); });
  }
  // L'invitation passe par /api/admin (clé secrète côté serveur), avec le jeton de l'admin connecté.
  function adminApi(action, d) {
    return sb.auth.getSession().then(function (r) {
      var s = r.data.session; if (!s) throw err('Session expirée : reconnecte-toi.', 401);
      return fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token }, body: JSON.stringify(Object.assign({ action: action }, d)) })
        .then(function (res) { return res.json(); }, function () { throw err('Pas de connexion. Vérifie ton réseau.'); });
    }).then(function (res) { if (!res.ok) throw err(res.error || 'Opération impossible.'); return res; });
  }
  function invite(d, btn) {
    btn.disabled = true;
    return adminApi('invite', d).then(function () {
      toast('Invitation envoyée à ' + d.email); openAdmin(); return true;
    }).catch(function (e) { toast(e.message); return false; })
      .then(function (ok) { btn.disabled = false; return ok; });
  }
  $('#inviteForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var d = { first_name: $('#iFirst').value.trim(), last_name: $('#iLast').value.trim(), email: $('#iEmail').value.trim(),
      poles: ['velo', 'trail'].filter(function (x) { return $('#iPole_' + x).checked; }), request_id: $('#inviteForm').dataset.request || undefined };
    if (!d.first_name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) { $('#iErr').textContent = 'Prénom et adresse e-mail valides obligatoires.'; return; }
    if (!d.poles.length) { $('#iErr').textContent = 'Coche au moins un calendrier : Vélo et/ou Trail.'; return; }
    $('#iErr').textContent = '';
    invite(d, $('#iBtn')).then(function (ok) { if (ok) { ['#iFirst', '#iLast', '#iEmail'].forEach(function (id) { $(id).value = ''; }); delete $('#inviteForm').dataset.request; } });
  });
  $('#adminBtn').addEventListener('click', openAdmin);
  // Menu du compte (avatar en haut à droite)
  function menu(open) { $('#meMenu').hidden = !open; $('#meBtn').setAttribute('aria-expanded', String(open)); }
  $('#meBtn').addEventListener('click', function (e) { e.stopPropagation(); menu($('#meMenu').hidden); });
  document.addEventListener('click', function (e) { if (!$('#meMenu').hidden && (!e.target.closest('#meMenu') || e.target.closest('button, a'))) menu(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') menu(false); });
  $('#infoForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var t = $('#infoTitle').value.trim(), m = $('#infoMsg').value.trim();
    if (!t || !m) { toast('Titre et message obligatoires.'); return; }
    $('#infoBtn').disabled = true;
    sb.rpc('send_info', { p_title: t, p_message: m }).then(chk).then(function () {
      $('#infoTitle').value = ''; $('#infoMsg').value = ''; toast('Message envoyé à l\'équipe');
    }).catch(function (e2) { toast(e2.message); }).then(function () { $('#infoBtn').disabled = false; });
  });

  // Reprise de l'ancien calendrier : 1. le serveur propose une association ancien prénom -> compte,
  // 2. l'admin corrige, 3. le serveur recopie courses et réponses (relançable sans doublon).
  $('#migPlan').addEventListener('click', function (e) {
    var btn = e.currentTarget; btn.disabled = true;
    adminApi('migrationPlan', {}).then(function (plan) {
      var selects = plan.membres.map(function (m) {
        var s = h('select', { 'data-mid': m.id, 'aria-label': 'Compte de ' + m.prenom }, h('option', { value: '' }, '— ne pas reprendre —'),
          plan.profiles.map(function (p) { return h('option', { value: p.id, selected: p.id === m.profile_id }, p.name); }));
        return h('div', { class: 'trow' }, h('div', null, h('b', null, m.prenom), h('div', { class: 'meta' }, m.reponses + ' réponse(s)' + (m.actif ? '' : ' · ancien membre désactivé'))), s);
      });
      var go = h('button', { type: 'button', class: 'btn primary' }, plan.deja ? 'Relancer la reprise' : 'Lancer la reprise');
      go.addEventListener('click', function () {
        var mapping = {};
        $('#migBox').querySelectorAll('select').forEach(function (s) { if (s.value) mapping[s.dataset.mid] = s.value; });
        go.disabled = true;
        adminApi('migrationRun', { mapping: mapping }).then(function (r) {
          fill($('#migBox'), h('p', { class: 'meta' }, '✓ ' + r.events + ' course(s) et ' + r.participants + ' réponse(s) reprises.'
            + (r.skipped.length ? ' Non reprises (pas de compte) : ' + r.skipped.map(function (x) { return x.prenom + ' (' + x.reponses + ')'; }).join(', ') + '.' : '')));
          toast('Reprise terminée'); load();
        }).catch(function (e2) { toast(e2.message); go.disabled = false; });
      });
      fill($('#migBox'),
        h('p', { class: 'meta' }, 'Ancien calendrier : ' + plan.courses + ' course(s), ' + plan.corbeille + ' dans la corbeille, ' + plan.reponses + ' réponse(s).'
          + (plan.deja ? ' Déjà reprises ici : ' + plan.deja + ' course(s). Relancer remet ces courses dans l\'état de l\'ancien calendrier.' : '')),
        h('p', { class: 'meta' }, 'Associe chaque ancien prénom à son compte (proposé automatiquement quand le prénom est identique). Les réponses d\'un prénom sans compte ne sont pas reprises : tu pourras relancer après l\'avoir invité.'),
        h('div', { class: 'list' }, selects), h('div', { class: 'links' }, go));
    }).catch(function (e2) { toast(e2.message); btn.disabled = false; });
  });

  /* -------------------------------------------------------------------
     HORS CONNEXION
     Copie des dernières données chargées, sur ce téléphone seulement :
     calendrier consultable en mode avion, en lecture seule. Effacée à la
     déconnexion, ignorée au-delà de 30 jours. Jamais la corbeille.
     ----------------------------------------------------------------- */
  var OFFLINE = 'smal-hors-ligne-v1', OFFLINE_DAYS = 30;
  function saveOffline(d) {
    try {
      localStorage.setItem(OFFLINE, JSON.stringify({ at: Date.now(), session: session,
        d: { courses: d.courses, membres: d.membres, moi: d.moi, profiles: d.profiles } }));
    } catch (e) { /* stockage plein ou interdit : pas de copie, rien de grave */ }
  }
  function readOffline() {
    try {
      var s = JSON.parse(localStorage.getItem(OFFLINE) || 'null');
      if (s && s.session && s.d && Date.now() - s.at < OFFLINE_DAYS * 864e5) return s;
    } catch (e) {}
    localStorage.removeItem(OFFLINE);
    return null;
  }
  function bootOffline() {
    var s = readOffline(); if (!s) return false;
    session = s.session;
    st.courses = s.d.courses; st.corbeille = []; st.membres = s.d.membres; st.moi = s.d.moi; st.profiles = s.d.profiles;
    st.ready = true; st.admin = false;
    showApp(); applyHash(); netState();
    return true;
  }

  /* -------------------------------------------------------------------
     NOTIFICATIONS
     Créées par la base (jamais ici) ; le site les affiche, les marque
     comme lues, règle les préférences et abonne ce téléphone au push.
     ----------------------------------------------------------------- */
  var notifs = [], vapidKey = null;
  var NTYPE = { course: 'Nouvelle course', participation: 'Participation', modification: 'Modification', annulation: 'Annulation', rappel: 'Rappel', info: 'Info SMAL & CO', commentaire: 'Discussion', covoiturage: 'Covoiturage' };
  // Clé enregistrée dans profiles.notification_prefs, titre, explication.
  var PREFS = [
    ['courses', 'Nouvelles courses de mon pôle', 'Dès qu\'un membre ajoute une course.'],
    ['rappels', 'Clôture des inscriptions', '3 jours avant la date limite, si je suis partant ou peut-être.'],
    ['modifications', 'Changements sur mes courses', 'Date, horaire, lieu modifiés ou course annulée.'],
    ['participations', 'Nouveaux participants', 'Quelqu\'un rejoint une course où je vais, ou que j\'ai ajoutée.'],
    ['commentaires', 'Messages dans les discussions', 'Sur les courses où je vais, que j\'ai ajoutées ou commentées.'],
    ['covoiturage', 'Covoiturage', 'Places proposées ou recherchées sur mes courses.'],
    ['infos', 'Informations de l\'association', 'Messages du bureau à toute l\'équipe.']];
  function badge() { var n = notifs.filter(function (x) { return !x.is_read; }).length; $('#notifCount').textContent = n > 9 ? '9+' : n; $('#notifCount').hidden = !n; $('#meDot').hidden = !n; }
  function loadNotifs() {
    return sb.from('notifications').select('id, event_id, notification_type, title, message, is_read, created_at')
      .order('created_at', { ascending: false }).limit(50).then(chk)
      .then(function (rows) { notifs = rows; badge(); if ($('#notifModal').classList.contains('on')) renderNotifs(); })
      .catch(function () {});
  }
  function markRead(ids) {
    if (!ids.length) return Promise.resolve();
    notifs.forEach(function (x) { if (ids.indexOf(x.id) >= 0) x.is_read = true; }); badge(); renderNotifs();
    return sb.from('notifications').update({ is_read: true }).in('id', ids).then(chk).catch(function (e) { toast(e.message); });
  }
  function renderNotifs() {
    fill($('#notifList'), notifs.length ? notifs.map(function (x) {
      return h('button', { type: 'button', class: 'notif' + (x.is_read ? '' : ' unread'), onclick: function () {
        markRead(x.is_read ? [] : [x.id]);
        if (x.event_id && course(x.event_id)) { closeModals(); location.hash = 'course=' + x.event_id; }
      } },
        h('b', null, x.title), h('span', null, x.message),
        h('small', null, NTYPE[x.notification_type] + ' · ' + new Date(x.created_at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })));
    }) : h('div', { class: 'meta' }, 'Aucune notification pour l\'instant.'));
    var me = profile(st.moi), prefs = (me && me.notification_prefs) || {};
    // Interrupteurs façon iOS : effet immédiat, enregistrement en fond, retour en arrière si refusé.
    fill($('#notifPrefs'), PREFS.map(function (p) {
      var sw = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(prefs[p[0]] !== false), 'aria-labelledby': 'pref-' + p[0] });
      sw.addEventListener('click', function () {
        var on = sw.getAttribute('aria-checked') !== 'true', next = Object.assign({}, prefs); next[p[0]] = on;
        sw.setAttribute('aria-checked', String(on));
        sb.from('profiles').update({ notification_prefs: next }).eq('id', st.moi).select('id').then(chk).then(function () {
          if (me) me.notification_prefs = next; prefs = next;
        }).catch(function (e) { sw.setAttribute('aria-checked', String(!on)); toast(e.message); });
      });
      return h('div', { class: 'pref' }, h('div', null, h('b', { id: 'pref-' + p[0] }, p[1]), h('small', null, p[2])), sw);
    }));
  }
  function openNotifs(prefsFirst) {
    renderNotifs(); pushRender(); closeModals(); $('#notifModal').classList.add('on');
    var card = $('#notifModal .card'); card.scrollTop = 0; $('#notifModal').scrollTop = 0;
    if (prefsFirst === true) setTimeout(function () { $('#prefsTitle').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
  }
  $('#notifBtn').addEventListener('click', function () { openNotifs(false); });
  $('#prefsBtn').addEventListener('click', function () { openNotifs(true); });
  $('#notifAllRead').addEventListener('click', function () { markRead(notifs.filter(function (x) { return !x.is_read; }).map(function (x) { return x.id; })); });

  // Push sur ce téléphone. iPhone : seulement dans l'appli installée (iOS 16.4+).
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function currentSub() {
    if (!pushSupported()) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; });
  }
  function pushRender() {
    var state = $('#pushState'), on = $('#pushOn'), off = $('#pushOff');
    on.hidden = off.hidden = true;
    if (!vapidKey) { state.textContent = 'Notifications sur téléphone pas encore disponibles.'; return; }
    if (!pushSupported()) {
      state.textContent = isIOS && !installed
        ? 'Sur iPhone, les notifications ne marchent que dans l\'appli : ajoute le calendrier à l\'écran d\'accueil (bouton « Installer l\'appli »), ouvre-le depuis l\'icône, puis reviens ici. iOS 16.4 ou plus récent.'
        : 'Ce navigateur ne permet pas les notifications.';
      return;
    }
    if (Notification.permission === 'denied') { state.textContent = 'Notifications bloquées pour ce site dans les réglages du téléphone. Autorise-les, puis reviens ici.'; return; }
    currentSub().then(function (sub) {
      state.textContent = sub ? 'Activées sur ce téléphone.' : 'Reçois les notifications même quand l\'appli est fermée.';
      on.hidden = !!sub; off.hidden = !sub;
    });
  }
  function b64bytes(s) { var b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, function (c) { return c.charCodeAt(0); }); }
  $('#pushOn').addEventListener('click', function () {
    var btn = $('#pushOn'); btn.disabled = true;
    Notification.requestPermission().then(function (perm) { // appelée directement au toucher (obligatoire sur iPhone)
      if (perm !== 'granted') throw err('Permission refusée : les notifications restent désactivées.');
      return navigator.serviceWorker.ready;
    }).then(function (reg) {
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64bytes(vapidKey) });
    }).then(function (sub) {
      var j = sub.toJSON();
      // shortcut: si ce téléphone était abonné avec un autre compte non déconnecté, l'enregistrement est refusé (RLS) ; se déconnecter de l'autre compte règle le cas.
      return sb.from('push_subscriptions').upsert({ user_id: st.moi, subscription_endpoint: j.endpoint, subscription_keys: j.keys, updated_at: new Date().toISOString() }, { onConflict: 'subscription_endpoint' }).then(chk);
    }).then(function () { toast('Notifications activées sur ce téléphone'); })
      .catch(function (e) { toast(e.message || 'Activation impossible.'); })
      .then(function () { btn.disabled = false; pushRender(); });
  });
  function pushOff() {
    return currentSub().then(function (sub) {
      if (!sub) return;
      return sb.from('push_subscriptions').delete().eq('subscription_endpoint', sub.endpoint).then(function () { return sub.unsubscribe(); });
    });
  }
  $('#pushOff').addEventListener('click', function () {
    pushOff().then(function () { toast('Notifications désactivées sur ce téléphone'); }, function (e) { toast(e.message); }).then(pushRender);
  });
  // Toucher une notification alors que l'appli est ouverte : le service worker demande d'ouvrir la course.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', function (e) {
    if (e.data && typeof e.data.open === 'string' && /^#course=[0-9a-f-]{36}$/.test(e.data.open)) location.hash = e.data.open.slice(1);
  });

  /* -------------------------------------------------------------------
     PROFILS ET ÉQUIPE
     Photos : fichiers PRIVÉS (espace « avatars »), téléchargés avec la
     session puis affichés en data: (aucune adresse publique, aucune
     règle CSP à ouvrir). Réduites à 400 px avant envoi.
     ----------------------------------------------------------------- */
  var DISC = { cyclisme: 'Cyclisme', trail: 'Trail', course: 'Course à pied', multisport: 'Multisport' };
  var imgCache = {}; // espace + chemin du fichier -> promesse de l'image, le temps de la visite
  // Photo privée (profil ou course) : téléchargée avec la session, affichée en data: (fondu à l'arrivée).
  function privImg(bucket, path) {
    var k = bucket + '/' + path;
    imgCache[k] = imgCache[k] || sb.storage.from(bucket).download(path).then(function (r) { if (r.error) throw r.error; return asDataUrl(r.data); });
    return imgCache[k];
  }
  function photo(bucket, path, cls) {
    var known = !!imgCache[bucket + '/' + path]; // déjà vue : pas de fondu à chaque réaffichage
    var el = h('span', { class: 'ph ' + cls + (known ? ' in' : ''), 'aria-hidden': 'true' });
    if (sb && navigator.onLine) privImg(bucket, path).then(function (src) {
      fill(el, h('img', { src: src, alt: '', decoding: 'async' }));
      if (!known) requestAnimationFrame(function () { el.classList.add('in'); });
    }, function () {});
    return el;
  }
  function closeModals() { document.querySelectorAll('.modal').forEach(function (m) { m.classList.remove('on'); }); }
  function asDataUrl(blob) {
    return new Promise(function (ok, ko) { var fr = new FileReader(); fr.onload = function () { ok(fr.result); }; fr.onerror = ko; fr.readAsDataURL(blob); });
  }
  function initials(p) { return ((p.first_name || '?').charAt(0) + (p.last_name || '').charAt(0)).toUpperCase(); }
  function avatar(p, cls) {
    var el = h('span', { class: 'av' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' }, initials(p));
    if (p.avatar_url && sb && navigator.onLine) privImg('avatars', p.avatar_url).then(function (src) { fill(el, h('img', { src: src, alt: '' })); }, function () {});
    return el;
  }
  function profile(id) { return st.profiles.find(function (p) { return p.id === id; }); }
  // Disciplines et spécialités par sport (valeurs « velo:… » / « trail:… », même liste que la migration 008).
  var SPORT = {
    velo: { name: 'Vélo', team: 'Team Vélo',
      disc: [['route', 'Route'], ['vtt', 'VTT'], ['piste', 'Piste'], ['gravel', 'Gravel'], ['cyclocross', 'Cyclo-cross']],
      spec: [['rouleur', 'Rouleur'], ['grimpeur', 'Grimpeur'], ['puncheur', 'Puncheur'], ['sprinteur', 'Sprinteur'], ['polyvalent', 'Polyvalent'], ['baroudeur', 'Baroudeur']] },
    trail: { name: 'Trail / Running', team: 'Team Trail',
      disc: [['trail', 'Trail'], ['bitume', 'Route / Bitume'], ['cross', 'Cross'], ['marathon', 'Marathon']],
      spec: [['5-10', '5-10 km'], ['10-20', '10-20 km'], ['20-30', '20-30 km'], ['30-60', '30-60 km'], ['60+', '60 km et +'], ['ultra', 'Ultra-trail'], ['kv', 'Kilomètre vertical']] }
  };
  function label(key) { // 'velo:grimpeur' -> 'Grimpeur'
    var k = String(key).split(':'), s = SPORT[k[0]]; if (!s) return '';
    var f = s.disc.concat(s.spec).find(function (x) { return x[0] === k[1]; }); return f ? f[1] : '';
  }
  // Sports d'un membre : ses pôles (un compte sans pôle, ex. admin, peut renseigner les deux).
  function sportsOf(p) { var ps = (p.poles || []).filter(function (x) { return SPORT[x]; }); return ps.length ? ps : ['velo', 'trail']; }
  function disciplines(p) {
    var nw = (p.disciplines || []).map(label).filter(Boolean);
    if (nw.length) return nw.join(' · ');
    var all = [p.primary_discipline].concat(p.secondary_disciplines || []).filter(Boolean); // anciens profils (avant 008)
    return all.filter(function (d, i) { return all.indexOf(d) === i; }).map(function (d) { return DISC[d]; }).join(' · ');
  }
  function polesTxt(p) { return (p.poles || []).filter(function (x) { return SPORT[x]; }).map(function (x) { return SPORT[x].team; }).join(' · '); }
  // Pilules « verre » : disciplines et spécialités, avec la pastille de couleur du sport.
  function pills(keys) {
    return h('div', { class: 'gpills' }, keys.map(function (k) { var l = label(k); return l ? h('span', { class: 'gpill', 'data-sport': k.split(':')[0] }, l) : null; }));
  }
  // Recadre au centre au format W x H (au plus), JPEG (photos d'iPhone comprises).
  // Profil : carré 512 px (net sur écran Retina) ; course : bandeau 16/9 de 1280 px.
  function shrink(file, W, H, maxKo) {
    W = W || 512; H = H || W;
    return createImageBitmap(file).then(function (bmp) {
      var r = W / H, sw = Math.min(bmp.width, bmp.height * r), sh = sw / r;
      var k = Math.min(1, W / sw), cv = document.createElement('canvas');
      cv.width = Math.round(sw * k); cv.height = Math.round(sh * k);
      var g = cv.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, cv.width, cv.height);
      // Qualité la plus haute qui tient sous maxKo (limite de l'espace de stockage), sans perte visible.
      var enc = function (q) { return new Promise(function (ok, ko) { cv.toBlob(function (b) { if (b) ok(b); else ko(new Error('photo')); }, 'image/jpeg', q); }); };
      var tryQ = function (i) { var qs = [0.9, 0.85, 0.8, 0.72, 0.62]; return enc(qs[i]).then(function (b) { return b.size <= (maxKo || 580) * 1024 || i === qs.length - 1 ? b : tryQ(i + 1); }); };
      return tryQ(0);
    });
  }

  /* -------------------------------------------------------------------
     MA TEAM : trombinoscope du pôle. Cloison stricte : on n'affiche que
     les membres rattachés au pôle choisi, parmi les pôles du compte
     (la base, elle, ne renvoie déjà que les membres des pôles du compte).
     ----------------------------------------------------------------- */
  var teamPole = null;
  function myPoles() { return (session && session.poles) || ['velo', 'trail']; }
  function teamOf(pole) {
    var mp = myPoles();
    return st.profiles.filter(function (p) {
      var ps = p.poles || [];
      return p.account_status === 'active' && (pole === 'all' ? ps.some(function (x) { return mp.indexOf(x) >= 0; }) : ps.indexOf(pole) >= 0);
    }).sort(function (a, b) { return fullName(a).localeCompare(fullName(b), 'fr'); });
  }
  function teamCard(p) {
    var mine = function (k) { return teamPole === 'all' || k.indexOf(teamPole + ':') === 0; }; // carte filtrée : seulement le sport affiché
    var discs = (p.disciplines || []).filter(mine).map(label).filter(Boolean).join(' · ');
    var specs = (p.specialties || []).filter(mine).map(label).filter(Boolean).slice(0, 2).join(' · ');
    return h('button', { type: 'button', class: 'tcard', 'data-profile': p.id, 'aria-label': fullName(p) },
      p.avatar_url ? photo('avatars', p.avatar_url, 'tc-img') : h('span', { class: 'ph tc-img tc-ini in', 'aria-hidden': 'true' }, initials(p)),
      h('span', { class: 'tc-txt' }, h('b', { class: 'disp' }, fullName(p)),
        h('small', null, [(p.disciplines || []).length ? discs : disciplines(p), specs].filter(Boolean).join(' · ') || polesTxt(p) || 'Membre SMAL & CO')));
  }
  function openTeam() {
    var mp = myPoles();
    if (!teamPole || (teamPole === 'all' ? mp.length < 2 : mp.indexOf(teamPole) < 0)) teamPole = st.disc === 'all' ? (mp.length > 1 ? 'all' : mp[0]) : st.disc;
    if (mp.indexOf(teamPole) < 0 && teamPole !== 'all') teamPole = mp[0];
    var seg = $('#teamSeg'); seg.hidden = mp.length < 2;
    seg.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.t === teamPole)); });
    var list = teamOf(teamPole);
    $('#teamEyebrow').textContent = (teamPole === 'all' ? 'Toute la team' : SPORT[teamPole].team) + ' · ' + plural(list.length, 'membre');
    fill($('#teamList'), list.length ? list.map(teamCard) : h('div', { class: 'meta' }, 'Aucun membre actif dans ce pôle pour l\'instant.'));
    $('#teamModal').classList.add('on');
  }
  $('#teamBtn').addEventListener('click', openTeam);
  $('#teamSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { teamPole = b.dataset.t; openTeam(); } });

  /* -------------------------------------------------------------------
     STATISTIQUES D'ÉQUIPE (calculées sur ce qui est déjà chargé : pôle
     affiché, année du mois affiché dans la grille). Rien de plus en base.
     ----------------------------------------------------------------- */
  function openStats() {
    var Y = st.month.getFullYear(), t = iso(today());
    var list = visible().filter(function (c) { return c.kind !== 'sortie' && parse(c.date_debut).getFullYear() === Y; });
    var parts = list.reduce(function (n, c) { return n + going(c).length; }, 0);
    var count = {}; list.forEach(function (c) { going(c).forEach(function (r) { count[r.membre_id] = (count[r.membre_id] || 0) + 1; }); });
    var top = Object.keys(count).sort(function (a, b) { return count[b] - count[a]; }).slice(0, 8);
    var months = MONTHS.map(function (_, i) { return list.filter(function (c) { return parse(c.date_debut).getMonth() === i; }).length; });
    var maxM = Math.max.apply(null, months.concat([1]));
    var up = upcoming(), active = st.profiles.filter(function (p) { return p.account_status === 'active'; }).length || 1;
    var rate = up.length ? Math.round(100 * up.reduce(function (n, c) { return n + c.reponses.length; }, 0) / (up.length * active)) : null;
    var needs = up.filter(function (c) { return (c.engagement_equipe && c.min_coureurs && going(c).length < c.min_coureurs) || (c.staff_requis && !staffers(c).length) || seekers(c).length; }).slice(0, 6);
    var tile = function (v, l) { return h('div', null, h('b', null, v), h('span', null, l)); };
    fill($('#statsBody'),
      h('div', { class: 'stats sgrid' },
        tile(list.length, 'Courses en ' + Y),
        tile(list.filter(function (c) { return (c.date_fin || c.date_debut) < t; }).length, 'Déjà courues'),
        tile(parts, 'Participations'),
        tile(list.length ? String(Math.round(10 * parts / list.length) / 10).replace('.', ',') : '–', 'Partants par course'),
        tile(rate === null ? '–' : Math.min(100, rate) + ' %', 'Réponses aux courses à venir'),
        tile(Object.keys(count).length, 'Membres engagés')),
      h('div', { class: 'sec-t admin-sec' }, 'Courses par mois'),
      h('div', { class: 'bars', role: 'img', 'aria-label': 'Courses par mois en ' + Y + ' : ' + months.map(function (n, i) { return MONTHS[i] + ' ' + n; }).join(', ') },
        months.map(function (n, i) {
          return h('div', { class: 'bar-m' + (Y === today().getFullYear() && i === today().getMonth() ? ' now' : ''), style: '--v:' + (n / maxM) },
            h('i', null, n || ''), h('span', null, MONTHS[i].charAt(0)));
        })),
      h('div', { class: 'sec-t admin-sec' }, 'Les plus présents en ' + Y),
      top.length ? h('div', { class: 'list' }, top.map(function (id) {
        var p = profile(id) || { first_name: '?' };
        return h('button', { type: 'button', class: 'trow rank', 'data-profile': id, style: '--v:' + (count[id] / count[top[0]]) },
          avatar(p), h('span', null, h('b', null, fullName(p)), h('i', { class: 'meter' })), h('b', { class: 'num' }, plural(count[id], 'course')));
      })) : h('div', { class: 'meta' }, 'Pas encore de participation cette année.'),
      needs.length ? [h('div', { class: 'sec-t admin-sec' }, 'Où la team a besoin de monde'), h('div', { class: 'list' }, needs.map(item))] : null);
    $('#statsYear').textContent = (st.disc === 'all' ? 'Les deux pôles' : st.disc === 'velo' ? 'Pôle Vélo' : 'Pôle Trail') + ' · ' + Y;
    $('#statsModal').classList.add('on');
  }
  $('#statsBtn').addEventListener('click', openStats);
  document.querySelectorAll('[data-help]').forEach(function (b) { b.addEventListener('click', function () { $('#helpModal').classList.add('on'); }); });

  function openProfile(id) {
    var p = profile(id); if (!p) return;
    closeModals(); closeCourse();
    var t = iso(today());
    var races = st.courses.map(function (c) { return { c: c, r: c.reponses.find(function (r) { return r.membre_id === id; }) }; })
      .filter(function (x) { return x.r && x.r.statut !== 'pas-dispo'; });
    var end = function (x) { return x.c.date_fin || x.c.date_debut; };
    var next = races.filter(function (x) { return end(x) >= t; }).sort(function (a, b) { return a.c.date_debut.localeCompare(b.c.date_debut); });
    var past = races.filter(function (x) { return end(x) < t && (x.r.statut === 'partant' || x.r.statut === 'inscrit'); })
      .sort(function (a, b) { return b.c.date_debut.localeCompare(a.c.date_debut); });
    var row = function (x) {
      return h('button', { type: 'button', class: 'item', style: '--c:' + COLOR[x.c.pole], 'data-id': x.c.id },
        h('div', { class: 'date' }, h('b', null, parse(x.c.date_debut).getDate()), h('span', null, fmt(x.c.date_debut, { month: 'short', year: '2-digit' }))),
        h('div', null, h('h4', null, x.c.nom), h('div', { class: 'meta' }, LABEL[x.r.statut] + (x.c.lieu ? ' · ' + x.c.lieu : ''))));
    };
    var specs = p.specialties || [], discs = p.disciplines || [];
    fill($('#profileBody'),
      phero(p),
      p.bio ? h('p', { class: 'pquote' }, p.bio) : null,
      discs.length ? [h('div', { class: 'sec-t admin-sec' }, 'Disciplines'), pills(discs)]
        : disciplines(p) ? [h('div', { class: 'sec-t admin-sec' }, 'Disciplines'), h('div', { class: 'gpills' }, h('span', { class: 'gpill' }, disciplines(p)))] : null,
      specs.length ? [h('div', { class: 'sec-t admin-sec' }, specs.length > 1 ? 'Spécialités' : 'Spécialité'), pills(specs)] : null,
      h('div', { class: 'stats pstats' },
        h('div', null, h('b', null, next.length), h('span', null, 'À venir')),
        h('div', null, h('b', null, past.length), h('span', null, 'Courses faites'))),
      h('div', { class: 'sec-t admin-sec' }, 'Prochaines courses'),
      next.length ? h('div', { class: 'list' }, next.map(row)) : h('div', { class: 'meta' }, 'Aucune pour l\'instant.'),
      h('div', { class: 'sec-t admin-sec' }, 'Historique'),
      past.length ? h('div', { class: 'list' }, past.map(row)) : h('div', { class: 'meta' }, 'Pas encore de course passée dans le calendrier.'));
    fill($('#profileFoot'),
      st.fromTeam ? h('button', { type: 'button', class: 'btn ghost', onclick: function () { closeModals(); openTeam(); } }, '← Ma Team') : null,
      id === st.moi ? h('button', { type: 'button', class: 'btn', onclick: function () { openNotifs(true); } }, 'Mes notifications') : null,
      id === st.moi || st.admin ? h('button', { type: 'button', class: 'btn', onclick: function () { editProfile(p); } }, id === st.moi ? 'Modifier mon profil' : 'Modifier ce profil') : null,
      h('button', { type: 'button', class: 'btn primary', 'data-close': true }, 'Fermer'));
    $('#profileModal').classList.add('on');
  }

  // En-tête de la fiche : grande photo plein cadre, fondu sombre, nom (Impact) et ville par-dessus. Jamais l'e-mail.
  function phero(p, img) {
    return h('div', { class: 'phero' },
      img || (p.avatar_url ? photo('avatars', p.avatar_url, 'phero-img') : h('span', { class: 'ph phero-img phero-ini in', 'aria-hidden': 'true' }, initials(p))),
      h('button', { type: 'button', class: 'close phero-x', 'data-close': true, 'aria-label': 'Fermer' }, '✕'),
      h('div', { class: 'phero-txt' },
        h('div', { class: 'eyebrow' }, polesTxt(p) || 'Membre SMAL & CO'),
        h('h2', { class: 'disp' }, fullName(p)),
        h('div', { class: 'phero-meta' }, [p.location, p.joined_on && 'Membre depuis ' + fmt(p.joined_on, { month: 'long', year: 'numeric' })].filter(Boolean).join(' · '))));
  }
  // Choix en pilules (cases à cocher) pour un sport : disciplines ou spécialités.
  function chooser(sport, kind, chosen) {
    return h('div', { class: 'pole-pick choose' }, SPORT[sport][kind].map(function (x) {
      var v = sport + ':' + x[0];
      return h('label', { class: 'pill-check', 'data-sport': sport }, h('input', { type: 'checkbox', value: v, 'data-kind': kind, checked: chosen.indexOf(v) >= 0 }), x[1]);
    }));
  }

  // Modification : le membre change sa photo, ses disciplines, sa ville, sa présentation ;
  // un admin peut aussi corriger le prénom et le nom (la base refuse ces deux champs aux autres).
  function editProfile(p) {
    var newPhoto = null, removePhoto = false;
    var preview = p.avatar_url ? photo('avatars', p.avatar_url, 'phero-img') : h('span', { class: 'ph phero-img phero-ini in', 'aria-hidden': 'true' }, initials(p));
    var file = h('input', { type: 'file', accept: 'image/*', id: 'pPhoto', class: 'trap' });
    file.addEventListener('change', function () {
      var fl = file.files[0]; if (!fl) return;
      $('#pErr').textContent = '';
      shrink(fl, 1080, 1080, 290).then(function (b) { newPhoto = b; removePhoto = false; return asDataUrl(b); })
        .then(function (src) { preview.classList.remove('phero-ini'); preview.classList.add('in'); fill(preview, h('img', { src: src, alt: '' })); })
        .catch(function () { $('#pErr').textContent = 'Photo illisible : essaie une autre image.'; });
    });
    var discs = p.disciplines || [], specs = p.specialties || [];
    var f = h('form', { class: 'form', id: 'profileForm', novalidate: true },
      h('div', { class: 'full links pphoto' },
        h('label', { class: 'btn', for: 'pPhoto' }, p.avatar_url ? 'Changer la photo' : 'Ajouter une photo'), file,
        p.avatar_url ? h('button', { type: 'button', class: 'btn ghost', onclick: function () {
          removePhoto = true; newPhoto = null; preview.classList.add('phero-ini'); fill(preview, initials(p));
        } }, 'Retirer') : null),
      st.admin ? h('label', null, 'Prénom *', h('input', { id: 'pFirst', maxlength: '40', value: p.first_name })) : null,
      st.admin ? h('label', null, 'Nom', h('input', { id: 'pLast', maxlength: '60', value: p.last_name || '' })) : null,
      h('label', { class: 'full' }, 'Ta petite phrase', h('textarea', { id: 'pBio', maxlength: '200', rows: '2', placeholder: 'Ex. « Toujours partant pour une sortie qui grimpe. »' }, p.bio || ''),
        h('small', { class: 'hint' }, 'Visible par les membres de ton pôle. Pas d\'information de santé, d\'adresse ni de téléphone.')),
      h('label', null, 'Ville ou secteur', h('input', { id: 'pLoc', maxlength: '60', value: p.location || '', placeholder: 'Brest (29)' })),
      h('label', null, 'Arrivée dans l\'association', h('input', { type: 'date', id: 'pJoined', value: p.joined_on || '' })),
      sportsOf(p).map(function (sp) {
        return h('fieldset', { class: 'full psport', 'data-sport': sp }, h('legend', null, SPORT[sp].name),
          h('div', { class: 'sec-t' }, 'Disciplines'), chooser(sp, 'disc', discs),
          h('div', { class: 'sec-t' }, sp === 'velo' ? 'Spécialité' : 'Distances / formats préférés'), chooser(sp, 'spec', specs));
      }),
      h('div', { class: 'err full', id: 'pErr', role: 'alert' }));
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var picked = function (kind) { return [].slice.call(f.querySelectorAll('input[data-kind=' + kind + ']:checked')).map(function (i) { return i.value; }); };
      // Les choix d'un sport que le membre n'a plus (pôle retiré) sont conservés tels quels.
      var keep = function (list) { return list.filter(function (v) { return sportsOf(p).indexOf(v.split(':')[0]) < 0; }); };
      var row = {
        location: $('#pLoc').value.trim() || null, joined_on: $('#pJoined').value || null, bio: $('#pBio').value.trim() || null,
        disciplines: keep(discs).concat(picked('disc')), specialties: keep(specs).concat(picked('spec'))
      };
      if (st.admin) {
        row.first_name = $('#pFirst').value.trim(); row.last_name = $('#pLast').value.trim() || null;
        if (!row.first_name) { $('#pErr').textContent = 'Le prénom est obligatoire.'; return; }
      }
      $('#pSave').disabled = true;
      var old = p.avatar_url, path = null, upload = Promise.resolve();
      if (newPhoto) {
        path = p.id + '/' + Date.now() + '.jpg';
        upload = sb.storage.from('avatars').upload(path, newPhoto, { contentType: 'image/jpeg' })
          .then(function (r) { if (r.error) { console.error(r.error); throw err('Envoi de la photo impossible, réessaie.'); } });
      }
      upload.then(function () {
        if (path) row.avatar_url = path; else if (removePhoto) row.avatar_url = null;
        return sb.from('profiles').update(row).eq('id', p.id).select('id').then(chk);
      }).then(function (rows) {
        if (!rows.length) throw err('Modification refusée.', 403);
        if (old && (path || removePhoto)) sb.storage.from('avatars').remove([old]); // ancienne photo, sans attendre
        toast('Profil enregistré');
        return load().then(function () { openProfile(p.id); });
      }).catch(function (e2) { $('#pErr').textContent = e2.message; $('#pSave').disabled = false; });
    });
    fill($('#profileBody'), phero(p, preview), f);
    fill($('#profileFoot'),
      h('button', { type: 'button', class: 'btn', onclick: function () { openProfile(p.id); } }, 'Annuler'),
      h('button', { type: 'submit', class: 'btn primary', form: 'profileForm', id: 'pSave' }, 'Enregistrer'));
  }

  /* -------------------------------------------------------------------
     MESSAGE DU LUNDI (14 prochains jours)
     ----------------------------------------------------------------- */
  function link(c) { return location.origin + location.pathname + '#course=' + c.id; }

  /* -------------------------------------------------------------------
     EMOJIS STYLE APPLE sur Windows / Linux / Android : les emojis connus
     sont remplacés à l'affichage par l'image Apple hébergée sur le site
     (img/emoji/, aucune requête externe). Le texte d'origine reste
     intact (copie, WhatsApp) ; si l'image ne charge pas, l'emoji texte revient.
     ----------------------------------------------------------------- */
  var EMO = { '🚴‍♂️': '1f6b4-200d-2642-fe0f', '🏃‍♂️': '1f3c3-200d-2642-fe0f', '🚴': '1f6b4', '🏃': '1f3c3', '⚡': '26a1', '✅': '2705', '⚠️': '26a0-fe0f',
    '🏁': '1f3c1', '🏷️': '1f3f7-fe0f', '👇': '1f447', '👉': '1f449', '💬': '1f4ac', '📅': '1f4c5', '📍': '1f4cd', '🔔': '1f514', '🗓️': '1f5d3-fe0f', '🙋': '1f64b', '🚗': '1f697' };
  var EMO_RE = new RegExp(Object.keys(EMO).sort(function (a, b) { return b.length - a.length; }).join('|'), 'g');
  var SKIP = { TEXTAREA: 1, INPUT: 1, OPTION: 1, SCRIPT: 1, STYLE: 1, TITLE: 1 };
  function emojify(root) {
    var tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), list = [], n;
    while ((n = tw.nextNode())) { EMO_RE.lastIndex = 0; if (EMO_RE.test(n.data) && !SKIP[n.parentNode.nodeName]) list.push(n); }
    list.forEach(function (t) {
      var frag = document.createDocumentFragment(), s = t.data, last = 0;
      s.replace(EMO_RE, function (m, at) {
        if (at > last) frag.appendChild(document.createTextNode(s.slice(last, at)));
        var img = document.createElement('img');
        img.className = 'emo'; img.alt = m; img.draggable = false; img.decoding = 'async'; img.src = '/img/emoji/' + EMO[m] + '.png';
        img.onerror = function () { img.replaceWith(document.createTextNode(m)); };
        frag.appendChild(img); last = at + m.length; return m;
      });
      if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
      t.replaceWith(frag);
    });
  }
  // Les appareils Apple affichent déjà ces emojis nativement : rien à charger.
  if (!/Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent) && 'MutationObserver' in window) {
    emojify(document.body);
    new MutationObserver(function (ms) {
      ms.forEach(function (m) { m.addedNodes.forEach(function (x) { if (x.nodeType === 1) emojify(x); else if (x.nodeType === 3 && x.parentNode) emojify(x.parentNode); }); });
    }).observe(document.body, { childList: true, subtree: true });
  }

  /* -------------------------------------------------------------------
     PONT WHATSAPP : message prêt à envoyer et carte bilan en image.
     Tout est fabriqué sur le téléphone (aucun serveur, aucune requête).
     ----------------------------------------------------------------- */
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function waText(c) {
    var sx = c.kind === 'sortie', g = going(c).map(function (r) { return r.prenom; });
    return [(sx ? '⚡' : '') + (c.pole === 'velo' ? '🚴‍♂️' : '🏃‍♂️') + ' *' + (sx ? 'Sortie · ' : '') + c.nom + '*',
      '📅 ' + cap(fmt(c.date_debut, { weekday: 'long', day: 'numeric', month: 'long' })) + (c.heure_depart ? (sx ? ' · RDV ' : ' · départ ') + c.heure_depart.replace(':', 'h') : ''),
      c.lieu ? '📍 ' + c.lieu : null,
      c.categorie ? (sx ? '⚡ ' : '🏷️ ') + c.categorie : null,
      '✅ ' + (sx ? 'Présents' : 'Partants') + ' (' + g.length + ') : ' + (g.length ? g.join(', ') : 'personne pour l’instant'),
      seats(c) ? '🚗 ' + plural(seats(c), 'place') + ' en covoiturage' : null,
      '', (sx ? 'Tu en es ? 👉 ' : 'Réponds dans le calendrier 👉 ') + link(c),
      '', '_Si tu veux connaître toutes les prochaines courses et sorties, rends-toi sur le calendrier de la Team SMAL & CO : https://smal-co-web.pages.dev/calendrier_'].filter(function (x) { return x !== null; }).join('\n');
  }
  // Téléphone : feuille de partage du système (WhatsApp, groupes…) ; ordinateur : WhatsApp Web.
  function shareWa(c) {
    var text = waText(c);
    if (navigator.share && matchMedia('(pointer:coarse)').matches) { navigator.share({ text: text }).catch(function () {}); return; }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
  }
  function loadImg(src) { return new Promise(function (ok, ko) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = ko; i.src = src; }); }
  function wrapTxt(g, text, max) {
    var lines = [], cur = '';
    text.split(' ').forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (g.measureText(t).width > max && cur) { lines.push(cur); cur = w; } else cur = t; });
    if (cur) lines.push(cur); return lines;
  }
  // Carte bilan 1080 x 1350 (format 4:5, WhatsApp / Instagram) dessinée en Canvas.
  function bilanCard(c) {
    var W = 1080, H = 1350, X = 72, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var g = cv.getContext('2d'), acc = c.pole === 'velo' ? '#a66bff' : '#ff5e14', SANS = '-apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    var ph = c.image ? privImg('course-photos', c.image).then(loadImg).catch(function () { return null; }) : Promise.resolve(null);
    var cp = EMO[c.pole === 'velo' ? '🚴‍♂️' : '🏃‍♂️'];
    return Promise.all([ph, loadImg('/logos/smal-co-blanc.png').catch(function () { return null; }), loadImg('/img/emoji/' + cp + '.png').catch(function () { return null; })]).then(function (r) {
      var img = r[0], logo = r[1], em = r[2], y;
      var bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#17171e'); bg.addColorStop(1, '#060608');
      g.fillStyle = bg; g.fillRect(0, 0, W, H);
      var halo = g.createRadialGradient(W * .85, H * .12, 0, W * .85, H * .12, W * .9); halo.addColorStop(0, acc + '55'); halo.addColorStop(1, acc + '00');
      g.fillStyle = halo; g.fillRect(0, 0, W, H);
      if (img) {
        var PH = 760, s = Math.max(W / img.width, PH / img.height), w = img.width * s, hh = img.height * s;
        g.drawImage(img, (W - w) / 2, (PH - hh) * .3, w, hh);
        var f = g.createLinearGradient(0, PH * .3, 0, PH); f.addColorStop(0, 'rgba(12,12,16,0)'); f.addColorStop(1, '#0d0d12');
        g.fillStyle = f; g.fillRect(0, 0, W, PH); y = PH - 190;
      } else y = 300;
      if (logo) g.drawImage(logo, X, X, 300, 300 * logo.height / logo.width);
      g.fillStyle = acc; g.font = '700 30px ' + SANS;
      if (em) g.drawImage(em, X, y - 36, 44, 44); else g.fillText(c.pole === 'velo' ? '🚴‍♂️' : '🏃‍♂️', X, y);
      g.fillText(((c.kind === 'sortie' ? 'Sortie' : 'Bilan') + ' · Team ' + (c.pole === 'velo' ? 'Vélo' : 'Trail')).toUpperCase(), X + 60, y);
      g.fillStyle = '#fff'; g.font = '400 112px Impact, "Arial Black", ' + SANS;
      wrapTxt(g, c.nom.toUpperCase(), W - 2 * X).slice(0, 3).forEach(function (l) { y += 110; g.fillText(l, X, y); });
      g.fillStyle = 'rgba(255,255,255,.82)'; g.font = '500 38px ' + SANS;
      y += 66; g.fillText(wrapTxt(g, cap(fmt(c.date_debut, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + (c.lieu ? ' · ' + c.lieu : ''), W - 2 * X)[0], X, y);
      var names = going(c).map(function (x) { return x.prenom; });
      y += 92; g.fillStyle = acc; g.font = '700 30px ' + SANS;
      g.fillText(names.length ? (names.length + (names.length > 1 ? ' membres au départ' : ' membre au départ')).toUpperCase() : 'LA TEAM SMAL & CO', X, y);
      g.fillStyle = '#fff'; g.font = '600 46px ' + SANS;
      var room = Math.max(1, Math.floor((H - 150 - y) / 60));
      wrapTxt(g, names.join('  ·  ') || 'Toujours ensemble.', W - 2 * X).slice(0, room).forEach(function (l) { y += 60; g.fillText(l, X, y); });
      g.fillStyle = 'rgba(255,255,255,.45)'; g.font = '600 26px ' + SANS; g.fillText('SMAL & CO · smal-co-web.pages.dev', X, H - 64);
      g.fillStyle = acc; g.fillRect(0, H - 12, W, 12);
      return cv.toDataURL('image/jpeg', 0.92);
    });
  }
  function openBilan(c, btn) {
    btn.disabled = true;
    bilanCard(c).then(function (src) {
      var name = 'smal-bilan-' + normalize(c.nom).slice(0, 30) + '.jpg';
      $('#cardImg').src = src; $('#cardDl').href = src; $('#cardDl').download = name;
      var bin = atob(src.split(',')[1]), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var file = typeof File === 'function' ? new File([bytes], name, { type: 'image/jpeg' }) : null;
      var can = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
      $('#cardShare').hidden = !can;
      $('#cardShare').onclick = function () { navigator.share({ files: [file], text: c.nom + ' — SMAL & CO' }).catch(function () {}); };
      $('#cardModal').classList.add('on');
    }).catch(function () { toast('Carte impossible à générer, réessaie.'); }).then(function () { btn.disabled = false; });
  }
  function weekMessage() {
    var t = iso(today()); var lim = new Date(today()); lim.setDate(lim.getDate() + 14); var L = iso(lim);
    var list = visible();
    var soon = list.filter(function (c) { return c.date_debut >= t && c.date_debut <= L; });
    var dls = list.filter(function (c) { return c.cloture_inscriptions && c.cloture_inscriptions >= t && c.cloture_inscriptions <= L && soon.indexOf(c) < 0; });
    var label = { velo: 'TEAM VÉLO', trail: 'TEAM TRAIL', all: 'TEAM SMAL & CO' }[st.disc];
    var out = '🗓️ ' + label + ' — LE POINT DU LUNDI\n\n';
    if (!soon.length && !dls.length) out += 'Rien au programme sur les 14 prochains jours. Ajoutez vos courses dans le calendrier 👇\n';
    if (soon.length) {
      out += '🏁 COURSES À VENIR\n';
      soon.forEach(function (c) {
        var n = going(c).map(function (r) { return r.prenom; });
        out += '\n• ' + fmt(c.date_debut, { weekday: 'long', day: 'numeric', month: 'long' }) + ' — ' + c.nom + (c.lieu ? ' (' + c.lieu + ')' : '') + (c.categorie ? ' · ' + c.categorie : '') + '\n';
        out += '  ✅ ' + (n.length ? n.join(', ') : 'personne pour l’instant') + '\n';
        if (c.engagement_equipe && c.min_coureurs && n.length < c.min_coureurs) out += '  ⚠️ Il manque ' + (c.min_coureurs - n.length) + ' coureur(s) pour engager l’équipe\n';
        if (c.staff_requis && !staffers(c).length) out += '  🙋 Staff recherché' + (c.roles_staff ? ' : ' + c.roles_staff : '') + '\n';
        if (seekers(c).length) out += '  🚗 ' + plural(seekers(c).length, 'personne') + ' cherche(nt) une place · ' + seats(c) + ' place(s) proposée(s)\n';
        if (c.cloture_inscriptions && c.cloture_inscriptions >= t) out += '  ⏳ Inscriptions jusqu’au ' + fmt(c.cloture_inscriptions, { day: 'numeric', month: 'long' }) + '\n';
        out += '  👉 ' + link(c) + '\n';
      });
    }
    if (dls.length) {
      out += '\n⏳ INSCRIPTIONS QUI FERMENT\n';
      dls.forEach(function (c) { out += '• ' + c.nom + ' (' + fmt(c.date_debut, { day: 'numeric', month: 'short' }) + ') — clôture le ' + fmt(c.cloture_inscriptions, { weekday: 'long', day: 'numeric', month: 'long' }) + '\n  👉 ' + link(c) + '\n'; });
    }
    out += '\nSondage juste en dessous. Pensez à répondre dans le calendrier.';
    return out;
  }
  $('#weekBtn').addEventListener('click', function () {
    var txt = weekMessage(); $('#weekText').value = txt;
    $('#waLink').href = 'https://wa.me/?text=' + encodeURIComponent(txt);
    $('#weekModal').classList.add('on');
  });
  $('#copyWeek').addEventListener('click', function () { copy($('#weekText').value, 'Message copié'); });
  function copy(text, ok) {
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast(ok); }, function () { toast('Copie impossible : sélectionne le texte'); });
    else toast('Copie impossible : sélectionne le texte');
  }

  /* -------------------------------------------------------------------
     8. ÉVÉNEMENTS
     ----------------------------------------------------------------- */
  // Onglets et liens directs : #velo, #trail, #all, #course=<id>
  document.querySelectorAll('.tabs button').forEach(function (b) { b.addEventListener('click', function () { location.hash = b.dataset.d; }); });
  function canView(v) { var ps = (session && session.poles) || ['velo', 'trail']; return v === 'all' ? ps.length > 1 : ps.indexOf(v) >= 0; }
  function applyHash() {
    var hsh = location.hash.slice(1);
    var mc = /^course=([0-9a-f-]{36}|c_[a-f0-9]+)$/.exec(hsh);
    if (mc) { st.open = mc[1]; var c = course(mc[1]); if (c && st.disc !== 'all' && c.pole !== st.disc) st.disc = c.pole; }
    else if (['velo', 'trail', 'all'].indexOf(hsh) >= 0) st.disc = hsh;
    else if (session && !st.ready) st.disc = session.pole;
    if (session && !canView(st.disc)) st.disc = session.pole;
    if (st.ready) render(); else renderHead();
  }
  window.addEventListener('hashchange', applyHash);

  $('#prev').addEventListener('click', function () { goMonth(-1); });
  $('#next').addEventListener('click', function () { goMonth(1); });
  $('#todayBtn').addEventListener('click', function () {
    var n = (today().getFullYear() - st.month.getFullYear()) * 12 + today().getMonth() - st.month.getMonth();
    st.day = iso(today()); goMonth(n, true);
  });
  // Glisser le doigt sur la grille : mois suivant / précédent (comme le Calendrier de l'iPhone).
  var touch0 = null;
  $('#grid').addEventListener('touchstart', function (e) { var p = e.touches[0]; touch0 = { x: p.clientX, y: p.clientY }; }, { passive: true });
  $('#grid').addEventListener('touchend', function (e) {
    if (!touch0) return; var p = e.changedTouches[0], dx = p.clientX - touch0.x, dy = p.clientY - touch0.y; touch0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) goMonth(dx < 0 ? 1 : -1);
  }, { passive: true });
  $('#addBtn').addEventListener('click', function () { openForm(null); });
  $('#sortieBtn').addEventListener('click', function () { openForm(null, 'sortie'); });
  $('#trashBtn').addEventListener('click', openTrash);
  $('#listSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { st.past = b.dataset.past === '1'; renderList(); } });

  // Un seul écouteur pour tous les boutons créés dynamiquement.
  document.addEventListener('click', function (e) {
    var t = e.target;
    var who = t.closest('[data-profile]'); if (who && who.dataset.profile) { st.fromTeam = !!who.closest('#teamModal'); openProfile(who.dataset.profile); return; }
    var opener = t.closest('[data-id]'); if (opener) { closeModals(); openCourse(opener.dataset.id); return; }
    var day = t.closest('[data-day]'); if (day) { st.day = st.day === day.dataset.day ? null : day.dataset.day; renderGrid(); return; }
    if (t.closest('[data-x]') || t.id === 'scrim') { closeCourse(); return; }
    if (t.closest('[data-close]') || t.classList.contains('modal')) { document.querySelectorAll('.modal').forEach(function (m) { m.classList.remove('on'); }); return; }
    var c = st.open && course(st.open); if (!c) return;
    var sb = t.closest('[data-st]'); if (sb) { respond(c, { statut: sb.dataset.st }); return; }
    var cvb = t.closest('[data-cv]');
    if (cvb) {
      var mm = mine(c) || {};
      st.covoitDraft = { covoit: cvb.dataset.cv, places: Number(($('#cvPlaces') || {}).value) || mm.covoit_places || 3, ville: ($('#cvVille') || {}).value || mm.covoit_ville || '' };
      renderDrawer(); var vi = $('#cvVille'); if (vi) vi.focus(); return;
    }
    if (t.closest('[data-cvsave]')) {
      var d = st.covoitDraft || { covoit: '' };
      var ville = ($('#cvVille') || {}).value || '';
      if (d.covoit && !ville.trim()) { toast('Indique ta ville de départ'); return; }
      respond(c, { covoit: d.covoit, covoit_places: d.covoit === 'propose' ? Number(($('#cvPlaces') || {}).value) || 1 : 0, covoit_ville: ville.trim() });
      return;
    }
    if (t.closest('[data-edit]')) { openForm(c); return; }
    if (t.closest('[data-share]')) { copy(link(c), 'Lien copié'); return; }
    if (t.closest('[data-wa]')) { shareWa(c); return; }
    var bil = t.closest('[data-bilan]'); if (bil) { openBilan(c, bil); return; }
    var cdel = t.closest('[data-cdel]'); if (cdel) { deleteComment(cdel); return; }
    var del = t.closest('[data-del]');
    if (del) {
      if (!del.dataset.confirm) { del.dataset.confirm = '1'; del.textContent = 'Confirmer : envoyer à la corbeille ?'; return; }
      var id = c.id; closeCourse();
      api('deleteCourse', { id: id }).then(function () { toast('Course envoyée à la corbeille'); return load(); }).catch(function (err) { toast(err.message); });
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    closeCourse(); document.querySelectorAll('.modal').forEach(function (m) { m.classList.remove('on'); });
  });

  // Rafraîchissement : toutes les 60 s quand la page est visible et qu'aucune
  // fenêtre n'est ouverte, et à chaque retour sur l'onglet ou l'appli.
  // Pas de rechargement pendant une saisie (fenêtre ouverte, covoiturage, message en cours d'écriture).
  function quiet() { var a = document.activeElement; return !document.querySelector('.modal.on') && !st.covoitDraft && !(a && a.id === 'cmtText' && a.value); }
  // Économie de requêtes : le temps réel prévient des changements ; on ne relit tout (4 requêtes) que s'il est coupé
  // (toutes les 5 min) ou au retour sur l'appli (écran d'accueil, onglet, page restaurée), au plus toutes les 15 s.
  setInterval(function () { if (!rtOk && document.visibilityState === 'visible' && quiet() && Date.now() - lastLoad > 290000) load(); }, 60000);
  function backToApp() { if (document.visibilityState === 'visible' && Date.now() - lastLoad > 15000) load(); }
  document.addEventListener('visibilitychange', backToApp);
  window.addEventListener('pageshow', function (e) { if (e.persisted) backToApp(); });

  /* -------------------------------------------------------------------
     APPLI INSTALLABLE (PWA)
     Chrome / Edge / Android : vraie fenêtre d'installation (beforeinstallprompt).
     iPhone / iPad / Safari Mac : Apple ne la propose pas, on affiche un petit guide.
     ----------------------------------------------------------------- */
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    var hadSW = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(function (reg) {
      // L'appli installée reste ouverte des jours : on vérifie s'il y a une nouvelle version à chaque retour dessus.
      function check() { if (!document.hidden) reg.update().catch(function () {}); }
      document.addEventListener('visibilitychange', check);
      window.addEventListener('pageshow', check);
    }).catch(function () {});
    // Nouvelle version active : on propose de recharger au lieu de couper l'écran en pleine saisie.
    // Sur l'écran de connexion (rien en cours de saisie), on recharge tout de suite.
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadSW && !$('#gate').hidden && !session) { location.reload(); return; }
      if (hadSW) $('#updateBar').hidden = false; hadSW = true;
    });
  }
  $('#updateBtn').addEventListener('click', function () { location.reload(); });
  // Réseau : bandeau hors connexion, puis rechargement des données au retour.
  function netState() {
    var off = !navigator.onLine, snap = off && readOffline();
    document.body.classList.toggle('offline', off);
    $('#netWhen').textContent = snap ? 'Données du ' + new Date(snap.at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '. ' : '';
    $('#netBar').hidden = !off;
  }
  window.addEventListener('offline', netState);
  window.addEventListener('online', function () {
    netState();
    if (!sb) { location.reload(); return; } // ouverte sans réseau : on redémarre normalement
    if (session) { load(); loadNotifs(); }
  });
  netState();
  var installEvt = null;
  var ua = navigator.userAgent;
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var isAndroid = /Android/.test(ua);
  var isMacSafari = !isIOS && /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(ua);
  // Navigateur intégré d'une appli (WhatsApp, Messenger, Instagram, Google…) : l'installation y est impossible.
  // shortcut: WhatsApp iPhone ouvre souvent les liens dans une vue Safari impossible à distinguer ; la note « Pas de barre Safari » du guide couvre ce cas.
  var inApp = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|TikTok|musical_ly/.test(ua) ||
    (isIOS && (/GSA\//.test(ua) || !/Safari\//.test(ua))) || (isAndroid && /; wv\)/.test(ua));
  var iosOther = isIOS && /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(ua);
  // Guide affiché : un seul bloc data-os du #installModal (Chrome ordinateur sans invite → étapes du menu, comme Android).
  var installOS = inApp ? 'inapp' : iosOther ? 'ios-other' : isIOS ? 'ios' : isMacSafari ? 'mac' : 'android';
  var installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function showInstall(on) { document.querySelectorAll('[data-install]').forEach(function (b) { b.hidden = !on; }); }
  if (!installed && (isIOS || isAndroid || isMacSafari)) showInstall(true);
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; showInstall(true); });
  window.addEventListener('appinstalled', function () { installEvt = null; showInstall(false); toast('Appli installée'); });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('[data-install]')) return;
    if (installEvt) {
      installEvt.prompt();
      // L'invite ne sert qu'une fois : si on la refuse, le bouton reste et ouvre le guide manuel.
      installEvt.userChoice.then(function (r) { installEvt = null; if (r.outcome === 'accepted') showInstall(false); });
      return;
    }
    document.querySelectorAll('#installModal [data-os]').forEach(function (l) { l.hidden = l.dataset.os !== installOS; });
    $('#safariHint').hidden = installOS !== 'ios';
    $('#installModal').classList.add('on');
  });
  // Écouteur posé directement sur le bouton (plus fiable au toucher sur Safari iPhone que l'écouteur global).
  $('#installClose').addEventListener('click', function () { $('#installModal').classList.remove('on'); });
  document.querySelectorAll('[data-copy-link]').forEach(function (b) {
    b.addEventListener('click', function () { copy(location.origin + '/calendrier', 'Lien copié : colle-le dans Safari ou Chrome'); });
  });

  /* -------------------------------------------------------------------
     DÉMARRAGE
     ----------------------------------------------------------------- */
  // Lien reçu par e-mail : invitation ou mot de passe oublié (#…type=invite|recovery), ou lien expiré (#error=…).
  var authHash = /(?:^|[#&])type=(invite|recovery)(?:&|$)/.exec(location.hash);
  var authError = /error_description=([^&]+)/.exec(location.hash);
  if (!navigator.onLine && bootOffline()) { /* ouverte en mode avion : dernière copie, lecture seule */ }
  else fetch('/api/config', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (cfg) {
    if (!cfg.ok) throw err(cfg.error);
    vapidKey = cfg.vapidKey || null;
    sb = supabase.createClient(cfg.url, cfg.anonKey, { auth: { flowType: 'implicit', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    sb.auth.onAuthStateChange(function (ev) {
      if (ev === 'PASSWORD_RECOVERY') showGate('pass');
      if (ev === 'SIGNED_OUT' && session) { session = null; showGate(); }
    });
    return sb.auth.getSession();
  }).then(function (r) {
    var s = r.data.session;
    if (s && authHash) { showGate('pass'); return; }
    if (s) return afterLogin().catch(function (e) { showGate(); pickView('all'); $('#loginErr').textContent = e.message; });
    showGate(); gateHash();
    if (authError) {
      history.replaceState(null, '', location.pathname);
      pickView('all'); $('#loginErr').textContent = 'Ce lien a expiré ou a déjà servi. Demande un nouveau lien (« Mot de passe oublié ? ») ou une nouvelle invitation.';
    }
  }).catch(function () {
    if (!navigator.onLine && bootOffline()) return;
    showGate(); pickView('all');
    if (!navigator.onLine) {
      $('#loginErr').textContent = 'Pas de connexion internet : le calendrier a besoin du réseau. Il se rouvrira tout seul dès le retour de la connexion.';
      window.addEventListener('online', function () { location.reload(); }, { once: true });
    } else $('#loginErr').textContent = 'Le calendrier est momentanément indisponible. Réessaie dans un instant.';
  });
  // Lien direct #velo / #trail / #all (ou onglet du haut) avant connexion : la carte correspondante est choisie.
  function gateHash() { var hv = location.hash.slice(1); if (!session && ['velo', 'trail', 'all'].indexOf(hv) >= 0) pickView(hv); }
  window.addEventListener('hashchange', gateHash);
})();
