/* =====================================================================
   SMAL & CO · Calendrier des courses (page calendrier.html)
   ---------------------------------------------------------------------
   Rôle : afficher le calendrier partagé et envoyer les actions des
   coureurs à l'API /api/calendrier (fonction Cloudflare + base D1).

   Organisation du fichier :
     1. Outils (dates, création d'éléments HTML sans innerHTML)
     2. Mémoire du téléphone (code team + prénom choisi)
     3. Appels à l'API
     4. Écran de connexion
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
  var API = '/api/calendrier';
  var STORE = 'smal-calendrier-v1';
  var MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  var DOW = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  var COLOR = { velo: 'var(--velo)', trail: 'var(--trail)' };
  var STATUTS = [['partant', 'Partant'], ['inscrit', 'Inscrit'], ['peut-etre', 'Peut-être'], ['pas-dispo', 'Pas dispo']];
  var LABEL = {}; STATUTS.forEach(function (s) { LABEL[s[0]] = s[1]; });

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
     2. MÉMOIRE DU TÉLÉPHONE
     On garde le code team, le pôle et le prénom choisi dans le
     navigateur (localStorage). Aucun cookie, rien d'autre.
     ----------------------------------------------------------------- */
  var session = null;
  try { session = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { session = null; }
  function saveSession(s) { session = s; try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) {} }
  function clearSession() { session = null; try { localStorage.removeItem(STORE); } catch (e) {} }

  /* -------------------------------------------------------------------
     3. APPELS À L'API
     Toutes les actions passent par api('nom', {paramètres}).
     ----------------------------------------------------------------- */
  function api(action, params, codeOverride) {
    var body = { action: action, code: codeOverride || (session && session.code), membre: session && session.membre, ...(params || {}) };
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return { ok: false, error: 'Réponse illisible du serveur.' }; }).then(function (d) {
          if (d.ok) return d;
          var err = new Error(d.error || 'Erreur inconnue.'); err.status = r.status; throw err;
        });
      }, function () { throw new Error('Pas de connexion. Vérifie ton réseau.'); });
  }

  /* -------------------------------------------------------------------
     ÉTAT DE LA PAGE
     ----------------------------------------------------------------- */
  var st = {
    disc: 'velo',                                   // onglet : velo, trail ou all
    month: new Date(today().getFullYear(), today().getMonth(), 1),
    courses: [], corbeille: [], membres: [], moi: null,
    ready: false, open: null, edit: null, covoitDraft: null
  };

  /* -------------------------------------------------------------------
     4. ÉCRAN DE CONNEXION
     ----------------------------------------------------------------- */
  var pendingCode = null;
  var gateView = null; // carte choisie : velo, trail ou all (vue ouverte après connexion)
  function showGate() {
    $('#app').hidden = true; $('#gate').hidden = false;
    $('#codeForm').hidden = false; $('#pickBox').hidden = true;
    $('#codeErr').textContent = ''; $('#codeInput').value = '';
    pickView(null);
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
      if (!$('#codeForm').hidden) $('#codeInput').focus({ preventScroll: true });
    }, calm ? 0 : 280);
  }
  $('#poles').addEventListener('click', function (e) { var b = e.target.closest('.pole'); if (b) pickView(b.dataset.v); });
  function showApp() { $('#gate').hidden = true; $('#app').hidden = false; }

  $('#codeForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('#codeInput').value.trim();
    if (!code) { $('#codeErr').textContent = 'Tape le code team.'; return; }
    $('#codeBtn').disabled = true; $('#codeErr').textContent = '';
    api('init', {}, code).then(function (d) {
      pendingCode = { code: code, pole: d.pole };
      document.body.dataset.disc = d.pole;
      fill($('#pickList'), d.membres.map(function (m) {
        return h('button', { type: 'button', onclick: function () { choose(m); } }, m.prenom);
      }));
      $('#codeForm').hidden = true; $('#pickBox').hidden = false;
    }).catch(function (err) { $('#codeErr').textContent = err.message; })
      .then(function () { $('#codeBtn').disabled = false; });
  });
  function choose(m) {
    saveSession({ code: pendingCode.code, pole: pendingCode.pole, membre: m.id, prenom: m.prenom });
    // Vue = carte choisie (« Les deux » ouvre Tout), sinon le pôle du code.
    var v = gateView || pendingCode.pole; pendingCode = null;
    history.replaceState(null, '', '#' + v);
    showApp(); applyHash(); load();
  }
  $('#pickBack').addEventListener('click', showGate);
  // Retour aux 3 cartes (efface aussi #velo/#trail/#all de l'adresse)
  $('#gateBack').addEventListener('click', function () {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    showGate(); $('#poles .pole').focus();
  });
  $('#logoutBtn').addEventListener('click', function () { clearSession(); showGate(); });

  /* -------------------------------------------------------------------
     CHARGEMENT DES DONNÉES (un seul appel pour tout l'écran)
     ----------------------------------------------------------------- */
  var loading = null;
  function load() {
    if (!session) return Promise.resolve();
    if (loading) return loading;
    loading = api('list').then(function (d) {
      st.courses = d.courses; st.corbeille = d.corbeille; st.membres = d.membres; st.moi = d.moi;
      st.ready = true; notice(''); render();
    }).catch(function (err) {
      if (err.status === 401 || err.status === 403) { clearSession(); showGate(); $('#codeErr').textContent = err.message; return; }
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
  function course(id) { return st.courses.find(function (c) { return c.id === id; }); }
  function mine(c) { return c.reponses.find(function (r) { return r.membre_id === st.moi; }); }
  function going(c) { return c.reponses.filter(function (r) { return r.statut === 'partant' || r.statut === 'inscrit'; }); }
  function iGo(c) { var m = mine(c); return !!m && (m.statut === 'partant' || m.statut === 'inscrit'); }
  // « Pas dispo » = je ne cours pas ; on peut quand même aider en staff (blessé, repos…).
  function staffers(c) { return c.reponses.filter(function (r) { return r.dispo_staff; }); }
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
    $('#meName').textContent = session ? session.prenom : '–';
    $('#trashBtn').textContent = 'Corbeille' + (st.corbeille.length ? ' (' + st.corbeille.length + ')' : '');
  }

  // Grille du mois, semaine du lundi au dimanche.
  function renderGrid() {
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
      var cls = ['day', d.getMonth() !== m.getMonth() && 'out', (i % 7) >= 5 && 'we', k === t && 'today'].filter(Boolean).join(' ');
      var chips = list.filter(function (c) { return k >= c.date_debut && k <= (c.date_fin || c.date_debut); }).map(function (c) {
        var g = going(c).length;
        return h('button', { type: 'button', class: 'chip' + (iGo(c) ? ' mine' : ''), style: '--c:' + COLOR[c.pole], 'data-id': c.id, title: c.nom + (c.lieu ? ' — ' + c.lieu : '') },
          c.nom, h('span', { class: 'who' }, g ? g + '✓' : ''));
      });
      var dls = list.filter(function (c) { return c.cloture_inscriptions === k; }).map(function (c) {
        return h('button', { type: 'button', class: 'dl', 'data-id': c.id, title: 'Clôture des inscriptions : ' + c.nom }, '⏳ ' + c.nom);
      });
      cells.push(h('div', { class: cls }, h('span', { class: 'n' }, d.getDate()), chips, dls));
    }
    fill($('#grid'), cells);
  }

  // Liste « À venir » avec les badges.
  function badges(c) {
    var g = going(c).length; var m = mine(c); var tags = [];
    if (m && m.statut !== 'pas-dispo') tags.push(h('span', { class: 'tag me' }, LABEL[m.statut] + (m.dispo_staff ? ' + staff' : '')));
    else if (m && m.dispo_staff) tags.push(h('span', { class: 'tag me' }, 'Staff'));
    tags.push(h('span', { class: 'tag' + (g ? ' go' : '') }, plural(g, 'partant')));
    if (c.engagement_equipe && c.min_coureurs && g < c.min_coureurs) tags.push(h('span', { class: 'tag need' }, 'Équipe ' + g + '/' + c.min_coureurs));
    if (c.staff_requis && !staffers(c).length) tags.push(h('span', { class: 'tag need' }, 'Staff recherché'));
    if (seekers(c).length) tags.push(h('span', { class: 'tag need' }, plural(seekers(c).length, 'cherche') + ' une place'));
    var dl = c.cloture_inscriptions ? daysTo(c.cloture_inscriptions) : null;
    if (dl !== null && dl >= 0 && dl <= 14) tags.push(h('span', { class: 'tag need' }, 'Inscr. J-' + dl));
    return tags;
  }
  function renderList() {
    if (!st.ready) return;
    var up = upcoming().slice(0, 15);
    if (!up.length) {
      fill($('#list'), h('div', { class: 'empty' }, h('b', null, 'Aucune course pour l\'instant'), 'Ajoute la première : date, lieu, lien d\'inscription. Toute la team la verra.'));
      return;
    }
    fill($('#list'), up.map(function (c) {
      var d = parse(c.date_debut);
      return h('button', { type: 'button', class: 'item', style: '--c:' + COLOR[c.pole], 'data-id': c.id },
        h('div', { class: 'date' }, h('b', null, d.getDate()), h('span', null, fmt(c.date_debut, { month: 'short' }))),
        h('div', null, h('h4', null, c.nom),
          h('div', { class: 'meta' }, [c.lieu, c.heure_depart && 'départ ' + c.heure_depart.replace(':', 'h'), c.categorie].filter(Boolean).join(' · ')),
          h('div', { class: 'tags' }, badges(c))));
    }));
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
        ? h('div', { class: 'ppl' }, list.map(function (r) { return h('span', { class: 'p' + (r.membre_id === st.moi ? ' me' : '') }, r.prenom + (extra ? extra(r) : '')); }))
        : h('div', { class: 'none' }, 'Personne pour l\'instant');
    };
    var cv = st.covoitDraft || { covoit: m.covoit || '', places: m.covoit_places || 3, ville: m.covoit_ville || '' };

    dr.style.setProperty('--c', COLOR[c.pole]);
    fill(dr,
      h('div', { class: 'dhead' },
        h('button', { type: 'button', class: 'close', 'data-x': true, 'aria-label': 'Fermer' }, '✕'),
        h('div', { class: 'eyebrow' }, (c.pole === 'velo' ? 'Vélo' : 'Trail') + ' · ' + (days > 0 ? 'J-' + days : days === 0 ? 'Aujourd\'hui' : 'Passée')),
        h('h2', { class: 'disp' }, c.nom),
        h('div', { class: 'meta' }, fmt(c.date_debut, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
          + (c.date_fin && c.date_fin !== c.date_debut ? ' → ' + fmt(c.date_fin, { day: 'numeric', month: 'long' }) : '')
          + (c.heure_depart ? ' · départ ' + c.heure_depart.replace(':', 'h') : ''))),
      h('div', { class: 'dbody' },
        h('div', { class: 'facts' },
          h('div', null, h('span', null, 'Lieu'), h('b', null, c.lieu || '—')),
          h('div', null, h('span', null, 'Catégorie'), h('b', null, c.categorie || '—')),
          h('div', null, h('span', null, 'Inscriptions'), h('b', null, c.cloture_inscriptions ? 'Clôture ' + fmt(c.cloture_inscriptions) : '—')),
          h('div', null, h('span', null, 'Partants'), h('b', null, going(c).length + (c.engagement_equipe && c.min_coureurs ? ' / ' + c.min_coureurs + ' mini' : ''))),
          h('div', { class: 'full' }, h('span', null, 'Besoins'), h('b', null, [c.engagement_equipe ? 'Engagement en équipe' : 'Individuel', c.staff_requis ? 'Staff : ' + (c.roles_staff || 'oui') : 'Pas de staff requis'].join(' · ')))),

        // Ma réponse
        h('div', null, h('div', { class: 'sec-t' }, 'Ma réponse'),
          h('div', { class: 'rsvp' }, STATUTS.map(function (s) {
            return h('button', { type: 'button', 'data-st': s[0], 'aria-pressed': String(m.statut === s[0]) }, s[1]);
          }))),
        h('div', { class: 'box' },
          h('div', null, h('b', { style: 'font-size:14px' }, 'Dispo en staff'), h('div', { class: 'meta' }, 'Voiture, ravito, assistance…')),
          h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!m.dispo_staff), 'data-staff': true, 'aria-label': 'Dispo en staff' })),

        // Covoiturage
        m.statut && m.statut !== 'pas-dispo' ? h('div', { class: 'covoit' },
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
        h('div', { class: 'people' },
          h('h5', null, 'Inscrits (' + by('inscrit').length + ')'), ppl(by('inscrit')),
          h('h5', null, 'Partants (' + by('partant').length + ')'), ppl(by('partant')),
          h('h5', null, 'Peut-être (' + by('peut-etre').length + ')'), ppl(by('peut-etre')),
          h('h5', null, 'Staff (' + staffers(c).length + ')'), ppl(staffers(c)),
          h('h5', null, 'Places en voiture (' + seats(c) + ')'), ppl(c.reponses.filter(function (r) { return r.covoit === 'propose'; }), function (r) { return ' · ' + r.covoit_places + ' pl.' + (r.covoit_ville ? ' depuis ' + r.covoit_ville : ''); }),
          h('h5', null, 'Cherchent une place (' + seekers(c).length + ')'), ppl(seekers(c), function (r) { return r.covoit_ville ? ' · ' + r.covoit_ville : ''; })),

        c.infos ? h('div', null, h('div', { class: 'sec-t' }, 'Infos'), h('div', { class: 'notes' }, c.infos)) : null,
        h('div', { class: 'links' },
          url ? h('a', { class: 'btn primary', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'S\'inscrire ↗') : null,
          h('a', { class: 'btn', href: gcalUrl(c), target: '_blank', rel: 'noopener noreferrer' }, '+ Mon agenda'),
          h('button', { type: 'button', class: 'btn', 'data-edit': true }, 'Modifier'),
          h('button', { type: 'button', class: 'btn', 'data-share': true }, 'Copier le lien')),
        h('div', { class: 'meta' }, 'Ajoutée par ' + (c.cree_par || '?') + (c.modifie_par && c.modifie_par !== c.cree_par ? ' · modifiée par ' + c.modifie_par : '')),
        h('button', { type: 'button', class: 'danger', 'data-del': true }, 'Supprimer la course')));
    dr.classList.add('on'); $('#scrim').classList.add('on'); dr.setAttribute('aria-hidden', 'false');
  }

  function openCourse(id) { st.open = id; st.covoitDraft = null; renderDrawer(); }
  function closeCourse() { st.open = null; st.covoitDraft = null; renderDrawer(); if (/^#course=/.test(location.hash)) history.replaceState(null, '', '#' + st.disc); }

  /* -------------------------------------------------------------------
     RÉPONSES (statut, staff, covoiturage)
     Affichage immédiat (optimiste), puis enregistrement ; en cas d'échec
     on recharge pour revenir à l'état réel.
     ----------------------------------------------------------------- */
  function respond(c, patch) {
    var m = mine(c) || {};
    var rep = Object.assign({ statut: m.statut, dispo_staff: !!m.dispo_staff, covoit: m.covoit || '', covoit_places: m.covoit_places || 0, covoit_ville: m.covoit_ville || '' }, patch);
    if (!rep.statut) { toast('Choisis d\'abord Partant, Inscrit, Peut-être ou Pas dispo'); return; }
    if (rep.statut === 'pas-dispo') { rep.covoit = ''; rep.covoit_places = 0; rep.covoit_ville = ''; }
    var local = { membre_id: st.moi, prenom: session.prenom, ...rep };
    c.reponses = c.reponses.filter(function (r) { return r.membre_id !== st.moi; }).concat([local]);
    st.covoitDraft = null; render();
    api('respond', { course_id: c.id, reponse: rep }).then(function () { toast('Réponse enregistrée'); })
      .catch(function (err) { toast(err.message); load(); });
  }

  /* -------------------------------------------------------------------
     7. FORMULAIRE COURSE
     ----------------------------------------------------------------- */
  var fDisc = 'velo';
  function setFormDisc(v) {
    fDisc = v;
    document.querySelectorAll('#fDisc button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === v)); });
    $('#fCat').placeholder = v === 'velo' ? 'Open 2-3 · 95 km' : 'Trail 32 km · 1 200 D+';
  }
  function openForm(c) {
    st.edit = c ? c.id : null;
    $('#formTitle').textContent = c ? 'Modifier la course' : 'Ajouter une course';
    $('#formEyebrow').textContent = c ? 'Édition' : 'Nouvelle course';
    setFormDisc(c ? c.pole : (st.disc === 'all' ? (session.pole || 'velo') : st.disc));
    var v = function (id, val) { $(id).value = val || ''; };
    v('#fName', c && c.nom); v('#fDate', c && c.date_debut); v('#fEnd', c && c.date_fin); v('#fPlace', c && c.lieu);
    v('#fTime', c && c.heure_depart); v('#fCat', c && c.categorie); v('#fDeadline', c && c.cloture_inscriptions);
    v('#fUrl', c && c.lien_inscription); v('#fTeamMin', c && c.min_coureurs); v('#fStaffRoles', c && c.roles_staff); v('#fNotes', c && c.infos);
    $('#fTeam').checked = !!(c && c.engagement_equipe); $('#fStaff').checked = !!(c && c.staff_requis);
    $('#fErr').textContent = ''; $('#fForce').hidden = true;
    // Détails facultatifs : ouverts seulement si la course en contient déjà.
    $('#fMore').open = !!(c && (c.heure_depart || c.date_fin || c.categorie || c.cloture_inscriptions || c.engagement_equipe || c.staff_requis || c.infos));
    syncChecks();
    $('#formModal').classList.add('on'); setTimeout(function () { $('#fName').focus(); }, 50);
  }
  function readForm() {
    var g = function (id) { return $(id).value.trim(); };
    return {
      id: st.edit || undefined, pole: fDisc, nom: g('#fName'), date_debut: g('#fDate'), date_fin: g('#fEnd'), lieu: g('#fPlace'),
      heure_depart: g('#fTime'), categorie: g('#fCat'), cloture_inscriptions: g('#fDeadline'), lien_inscription: g('#fUrl'),
      engagement_equipe: $('#fTeam').checked, min_coureurs: Number(g('#fTeamMin')) || 0,
      staff_requis: $('#fStaff').checked, roles_staff: g('#fStaffRoles'), infos: g('#fNotes')
    };
  }
  function saveForm(forcer) {
    var c = readForm();
    // Contrôles rapides côté téléphone (l'API revérifie tout de son côté).
    if (!c.nom || !c.date_debut) { $('#fErr').textContent = 'Le nom et la date sont obligatoires.'; return; }
    if (c.date_fin && c.date_fin < c.date_debut) { $('#fErr').textContent = 'La date de fin est avant la date de début.'; return; }
    if (c.lien_inscription && !safeUrl(c.lien_inscription)) { $('#fErr').textContent = 'Le lien doit commencer par https://'; return; }
    if (c.engagement_equipe && !c.min_coureurs) { $('#fErr').textContent = 'Indique le nombre minimum de coureurs pour l\'équipe.'; return; }
    var old = st.edit && course(st.edit);
    $('#fSave').disabled = true; $('#fErr').textContent = '';
    api('saveCourse', { course: c, version: old ? old.modifie_le : undefined, forcer: !!forcer }).then(function (d) {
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
        h('button', { type: 'button', class: 'btn', onclick: function (e) { restore(t.id, e.currentTarget); } }, 'Restaurer'));
    }) : h('div', { class: 'empty' }, h('b', null, 'Corbeille vide'), 'Une course supprimée reste ici 30 jours, puis disparaît.'));
    $('#trashModal').classList.add('on');
  }
  function restore(id, btn) {
    btn.disabled = true;
    api('restoreCourse', { id: id }).then(function () { toast('Course restaurée'); return load(); }).then(openTrash)
      .catch(function (err) { toast(err.message); btn.disabled = false; });
  }

  /* -------------------------------------------------------------------
     MESSAGE DU LUNDI (14 prochains jours)
     ----------------------------------------------------------------- */
  function link(c) { return location.origin + location.pathname + '#course=' + c.id; }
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
  function applyHash() {
    var hsh = location.hash.slice(1);
    var mc = /^course=(c_[a-f0-9]+)$/.exec(hsh);
    if (mc) { st.open = mc[1]; var c = course(mc[1]); if (c && st.disc !== 'all' && c.pole !== st.disc) st.disc = c.pole; }
    else if (['velo', 'trail', 'all'].indexOf(hsh) >= 0) st.disc = hsh;
    else if (session && !st.ready) st.disc = session.pole;
    if (st.ready) render(); else renderHead();
  }
  window.addEventListener('hashchange', applyHash);

  $('#prev').addEventListener('click', function () { st.month = new Date(st.month.getFullYear(), st.month.getMonth() - 1, 1); renderGrid(); });
  $('#next').addEventListener('click', function () { st.month = new Date(st.month.getFullYear(), st.month.getMonth() + 1, 1); renderGrid(); });
  $('#todayBtn').addEventListener('click', function () { st.month = new Date(today().getFullYear(), today().getMonth(), 1); renderGrid(); });
  $('#addBtn').addEventListener('click', function () { openForm(null); });
  $('#trashBtn').addEventListener('click', openTrash);

  // Un seul écouteur pour tous les boutons créés dynamiquement.
  document.addEventListener('click', function (e) {
    var t = e.target;
    var opener = t.closest('[data-id]'); if (opener) { openCourse(opener.dataset.id); return; }
    if (t.closest('[data-x]') || t.id === 'scrim') { closeCourse(); return; }
    if (t.closest('[data-close]') || t.classList.contains('modal')) { document.querySelectorAll('.modal').forEach(function (m) { m.classList.remove('on'); }); return; }
    var c = st.open && course(st.open); if (!c) return;
    var sb = t.closest('[data-st]'); if (sb) { respond(c, { statut: sb.dataset.st }); return; }
    if (t.closest('[data-staff]')) { var m = mine(c); respond(c, { dispo_staff: !(m && m.dispo_staff) }); return; }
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
  setInterval(function () { if (document.visibilityState === 'visible' && !document.querySelector('.modal.on') && !st.covoitDraft) load(); }, 60000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });

  /* -------------------------------------------------------------------
     APPLI INSTALLABLE (PWA)
     Chrome / Edge / Android : vraie fenêtre d'installation (beforeinstallprompt).
     iPhone / iPad / Safari Mac : Apple ne la propose pas, on affiche un petit guide.
     ----------------------------------------------------------------- */
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(function () {});
  var installEvt = null;
  var ua = navigator.userAgent;
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var isMacSafari = !isIOS && /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(ua);
  var installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function showInstall(on) { document.querySelectorAll('[data-install]').forEach(function (b) { b.hidden = !on; }); }
  if (!installed && (isIOS || isMacSafari)) showInstall(true);
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; showInstall(true); });
  window.addEventListener('appinstalled', function () { installEvt = null; showInstall(false); toast('Appli installée'); });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('[data-install]')) return;
    if (installEvt) {
      installEvt.prompt();
      installEvt.userChoice.then(function () { installEvt = null; showInstall(false); });
      return;
    }
    document.querySelectorAll('#installModal [data-os]').forEach(function (l) { l.hidden = l.dataset.os !== (isIOS ? 'ios' : 'mac'); });
    // iPhone : le bouton mauve ouvre la feuille de partage (où se trouve « Sur l'écran d'accueil ») ; « Fermer » devient discret.
    var canShare = isIOS && !!navigator.share, cl = $('#installClose');
    $('#installShare').hidden = !canShare;
    cl.className = canShare ? 'btn ghost' : 'btn primary'; cl.textContent = canShare ? 'Fermer' : 'Compris';
    $('#installModal').classList.add('on');
  });
  // Écouteurs posés directement sur les boutons (plus fiable au toucher sur Safari iPhone que l'écouteur global).
  $('#installShare').addEventListener('click', function () {
    navigator.share({ title: 'SMAL & CO — Calendrier', url: location.href }).catch(function () {});
  });
  $('#installClose').addEventListener('click', function () { $('#installModal').classList.remove('on'); });

  /* -------------------------------------------------------------------
     DÉMARRAGE
     ----------------------------------------------------------------- */
  if (session) { showApp(); applyHash(); load().then(applyHash); }
  else { showGate(); gateHash(); }
  // Lien direct #velo / #trail / #all (ou onglet du haut) avant connexion : la carte correspondante est choisie.
  function gateHash() { var hv = location.hash.slice(1); if (!session && ['velo', 'trail', 'all'].indexOf(hv) >= 0) pickView(hv); }
  window.addEventListener('hashchange', gateHash);
})();
