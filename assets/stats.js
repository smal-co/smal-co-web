// Tableau de bord /stats.html : lit /api/stats avec la clé saisie, dessine la courbe et remplit les tableaux.
// Les textes venant des visiteurs (pages, éléments cliqués) sont insérés en texte brut (textContent), jamais en HTML.
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var KEY = 'smal-stats-key', days = 7, chart, sVues, sClics, totals = { vue: 0, clic: 0 };
  var C_VUES = '#9d6cf5', C_CLICS = '#b8862a'; // palette validée sur fond sombre (daltonisme compris)
  var OFFSET = -new Date().getTimezoneOffset() * 60; // secondes : la courbe horaire affiche l'heure locale
  var fmtFull = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'medium' });
  var fmtHour = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  var fmtDay = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  var nf = new Intl.NumberFormat('fr-FR');
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var pageName = function (p) { return p === '/' ? 'Accueil' : p; };

  function load() {
    var key = sessionStorage.getItem(KEY);
    $('#login').hidden = !!key; $('#board').hidden = !key;
    if (!key) return;
    $('#status').textContent = 'Chargement…';
    fetch('/api/stats?jours=' + days, { headers: { Authorization: 'Bearer ' + key } })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { d.status = r.status; throw d; } return d; }); })
      .then(render)
      .catch(function (e) {
        if (e && e.status === 401) { sessionStorage.removeItem(KEY); $('#login-error').hidden = false; load(); return; }
        $('#status').textContent = (e && e.error) || 'Impossible de charger les statistiques.';
      });
  }

  // regroupe par heure (24 h) ou par jour (heure locale), en comblant les périodes sans activité par des zéros
  function buckets(d) {
    var hourly = d.jours <= 1, now = Date.now(), pts = {}, keys = [];
    function key(ms) {
      if (hourly) return Math.floor(ms / 36e5) * 3600 + OFFSET;
      var x = new Date(ms); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
    }
    for (var ms = now - d.jours * 864e5; ms <= now; ms += 36e5) add(key(ms));
    add(key(now));
    function add(k) { if (!pts[k]) { pts[k] = { vue: 0, clic: 0 }; keys.push(k); } }
    d.series.forEach(function (r) { var k = key(r.h * 1000); if (pts[k]) pts[k][r.type] += r.n; });
    return {
      hourly: hourly,
      vues: keys.map(function (k) { return { time: k, value: pts[k].vue }; }),
      clics: keys.map(function (k) { return { time: k, value: pts[k].clic }; })
    };
  }

  function timeLabel(t) {
    if (typeof t === 'number') return fmtHour.format(new Date(t * 1000));
    if (typeof t === 'string') t = { year: +t.slice(0, 4), month: +t.slice(5, 7), day: +t.slice(8, 10) };
    return fmtDay.format(new Date(Date.UTC(t.year, t.month - 1, t.day)));
  }

  function legend(p) {
    var v = p && p.time !== undefined && p.seriesData.get(sVues), c = p && p.time !== undefined && p.seriesData.get(sClics);
    $('#lg-date').textContent = v ? timeLabel(p.time) : 'Total de la période';
    $('#lg-vues').textContent = nf.format(v ? v.value : totals.vue);
    $('#lg-clics').textContent = nf.format(c ? c.value : totals.clic);
  }

  function draw(b) {
    var LC = window.LightweightCharts;
    if (!LC) { $('#chart').textContent = 'Graphique indisponible (bibliothèque non chargée) : voir les tableaux.'; return; }
    if (!chart) {
      chart = LC.createChart($('#chart'), {
        autoSize: true,
        layout: { background: { color: 'transparent' }, textColor: '#cbd5e1', fontFamily: getComputedStyle(document.body).fontFamily },
        grid: { vertLines: { color: 'rgba(255,255,255,.04)' }, horzLines: { color: 'rgba(255,255,255,.07)' } },
        rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0 } },
        timeScale: { borderVisible: false },
        crosshair: { mode: LC.CrosshairMode.Magnet },
        localization: { locale: 'fr-FR', priceFormatter: function (x) { return nf.format(Math.round(x)); } }
      });
      var fmt = { type: 'price', precision: 0, minMove: 1 };
      sVues = chart.addSeries(LC.AreaSeries, { lineColor: C_VUES, topColor: 'rgba(157,108,245,.35)', bottomColor: 'rgba(157,108,245,0)', lineWidth: 2, priceFormat: fmt, priceLineVisible: false, lastValueVisible: false, title: 'Vues' });
      sClics = chart.addSeries(LC.LineSeries, { color: C_CLICS, lineWidth: 2, priceFormat: fmt, priceLineVisible: false, lastValueVisible: false, title: 'Clics' });
      chart.subscribeCrosshairMove(legend);
    }
    chart.applyOptions({ timeScale: { timeVisible: b.hourly, secondsVisible: false } });
    sVues.setData(b.vues); sClics.setData(b.clics);
    chart.timeScale().fitContent();
  }

  function fill(id, rows, cells) {
    var tb = $(id); tb.textContent = '';
    if (!rows.length) { var tr = tb.insertRow(), td = tr.insertCell(); td.colSpan = 4; td.textContent = 'Aucune donnée sur cette période.'; return; }
    rows.forEach(function (r) {
      var tr = tb.insertRow();
      cells(r).forEach(function (c) { var td = tr.insertCell(); td.textContent = c[0]; if (c[1]) td.className = c[1]; });
    });
  }

  function render(d) {
    totals = { vue: 0, clic: 0 };
    d.series.forEach(function (r) { totals[r.type] += r.n; });
    $('#k-vues').textContent = nf.format(totals.vue);
    $('#k-clics').textContent = nf.format(totals.clic);
    $('#k-top').textContent = d.pages.length ? pageName(d.pages[0].page) : '–';
    draw(buckets(d)); legend();
    fill('#t-pages', d.pages, function (r) { return [[pageName(r.page)], [nf.format(r.n), 'n']]; });
    fill('#t-cibles', d.cibles, function (r) { return [[pageName(r.page)], [r.target || '(sans texte)'], [nf.format(r.n), 'n']]; });
    fill('#t-recents', d.recents, function (r) { return [[fmtFull.format(new Date(r.ts)), 'd'], [r.type === 'vue' ? 'Vue' : 'Clic'], [pageName(r.page)], [r.target || '']]; });
    $('#status').textContent = 'Mis à jour à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  $('#login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    sessionStorage.setItem(KEY, $('#key').value.trim()); $('#key').value = ''; $('#login-error').hidden = true;
    load();
  });
  $('#logout').addEventListener('click', function () { sessionStorage.removeItem(KEY); load(); });
  document.querySelectorAll('[data-days]').forEach(function (b) {
    b.addEventListener('click', function () {
      days = +b.getAttribute('data-days');
      document.querySelectorAll('[data-days]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      load();
    });
  });
  load();
})();
