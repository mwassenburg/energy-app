// 1. Houdt 'nu' actueel tussen twee builds door.
// 2. 'Mijn energiemaatschappij': kiezen (zoals in de app), bewaren in deze browser, en tonen in het blok
//    bovenaan Start, Vandaag, Morgen en Verwachting. Zonder keuze toont het blok een oproep om te kiezen.
(function () {
  var D = window.SP;
  if (!D) return;
  var KEY = 'sp-sup';
  var root = document.documentElement;
  var DAYS = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];

  function band(p) { var c = D.bands[0]; D.bands.forEach(function (b) { if (p >= b[0]) c = b; }); return c; }
  function eur(x) { return (x < 0 ? '−' : '') + '€' + Math.abs(x).toFixed(3).replace('.', ','); }
  function allin(beurs, markup) { return (beurs + markup + D.tax) * D.vat; }
  function hourOf(k) { return parseInt(k.slice(11, 13), 10) + ':00'; }

  // Huidig uur in Nederlandse tijd als 'YYYY-MM-DDTHH'; valt terug op het uur van de build.
  var parts = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
  var key = parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour;
  var live = D.hours[key] !== undefined;
  if (!live) key = D.now;
  var beurs = D.hours[key];
  var today = key.slice(0, 10);
  var keys = Object.keys(D.hours).sort();
  var days = [];
  keys.forEach(function (k) { var d = k.slice(0, 10); if (days.indexOf(d) < 0) days.push(d); });
  var tomorrow = days[days.indexOf(today) + 1];

  function dayName(d) {
    if (d === today) return 'vandaag';
    if (d === tomorrow) return 'morgen';
    var dt = new Date(d + 'T12:00:00Z');
    return DAYS[dt.getUTCDay()] + ' ' + dt.getUTCDate() + '/' + (dt.getUTCMonth() + 1);
  }
  function when(k) {
    var d = k.slice(0, 10), n = dayName(d);
    return (d === today || d === tomorrow ? n : 'op ' + n) + ' om ' + hourOf(k);
  }
  function stats(list, markup) {
    var lo = null, hi = null, sum = 0;
    list.forEach(function (k) {
      var p = allin(D.hours[k], markup);
      sum += p;
      if (!lo || p < lo.p) lo = { k: k, p: p };
      if (!hi || p > hi.p) hi = { k: k, p: p };
    });
    return { lo: lo, hi: hi, mean: list.length ? sum / list.length : 0 };
  }
  function dayKeys(d) { return keys.filter(function (k) { return k.slice(0, 10) === d; }); }

  function fillBadge(el, slug) {
    var s = D.sup[slug];
    if (!s || beurs === undefined) return;
    var p = allin(beurs, s[1]), c = band(p);
    el.setAttribute('data-sp-now', slug);
    el.style.setProperty('--sp-color', c[2]);
    el.querySelector('.js-price').textContent = eur(p);
    el.querySelector('.js-label').textContent = c[1];
    el.querySelector('.js-advice').textContent = c[3];
    el.querySelector('.js-time').textContent = hourOf(key);
    el.querySelector('.js-beurs').textContent = eur(beurs);
  }

  function getSaved() {
    var v = null;
    try { v = localStorage.getItem(KEY); } catch (e) {}
    return v && D.sup[v] ? v : null;
  }
  function save(slug) {
    try { localStorage.setItem(KEY, slug); } catch (e) {}
    root.classList.add('sp-has-sup');
    render();
  }

  // Het blok 'mijn energiemaatschappij'
  function renderMine(block, slug) {
    var picker = block.querySelector('.sp-picker');
    block.querySelectorAll('.sp-choice').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-sup') === slug ? 'true' : 'false');
    });
    if (!slug) { root.classList.remove('sp-has-sup'); return; }
    var s = D.sup[slug], generic = slug === 'generic';
    block.querySelector('.js-mine-name').textContent = generic ? 'een gemiddelde dynamische leverancier' : s[0];
    var a = block.querySelector('.js-mine-link');
    a.href = generic ? D.base + '/leveranciers' : s[2];
    a.innerHTML = generic ? 'Bekijk alle leveranciers &rarr;' : 'Bekijk ' + s[0] + ' &rarr;';
    fillBadge(block.querySelector('[data-sp-now]'), slug);

    var where = block.getAttribute('data-where'), out = block.querySelector('.js-mine-extra'), k = block.querySelector('.js-mine-k');
    var txt = '';
    if (where === 'now' || where === 'today' || where === 'tomorrow') {
      var d = where === 'tomorrow' ? tomorrow : today;
      if (d) {
        var st = stats(dayKeys(d), s[1]);
        k.textContent = (d === today ? 'Vandaag' : 'Morgen') + (D.final.indexOf(d) < 0 ? ' (verwachting)' : '');
        txt = (where === 'now' ? '' : 'Gemiddeld <strong>' + eur(st.mean) + '</strong> · ') +
          'Laagste <strong>' + eur(st.lo.p) + '</strong> om ' + hourOf(st.lo.k) + ' · Hoogste ' + eur(st.hi.p) + ' om ' + hourOf(st.hi.k);
      }
    } else if (where === 'forecast') {
      var week = days.slice(0, 7); // zelfde venster als de lijst op /verwachting
      var ahead = keys.filter(function (x) { return x >= key && week.indexOf(x.slice(0, 10)) >= 0; });
      var f = stats(ahead, s[1]);
      txt = 'Goedkoopste uur: <strong>' + eur(f.lo.p) + '</strong> ' + when(f.lo.k) + ' · Duurste: ' + eur(f.hi.p) + ' ' + when(f.hi.k);
    }
    out.innerHTML = txt;
    if (picker) picker.hidden = true;
    block.querySelectorAll('.js-pick-open').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
  }

  function render() {
    var slug = getSaved();
    document.querySelectorAll('[data-sp-mine]').forEach(function (b) { renderMine(b, slug); });
    // Eigen leverancier markeren in de lijsten
    document.querySelectorAll('[data-sp-row]').forEach(function (r) {
      r.classList.toggle('is-mine', r.getAttribute('data-sp-row') === slug);
    });
    // Leverancierspagina: knop 'maak dit mijn energiemaatschappij'
    document.querySelectorAll('.js-make-mine').forEach(function (b) {
      var mine = b.getAttribute('data-sup') === slug;
      b.hidden = mine;
      b.parentNode.querySelector('.sp-is-mine').hidden = !mine;
    });
  }

  document.querySelectorAll('[data-sp-mine]').forEach(function (block) {
    var picker = block.querySelector('.sp-picker');
    block.querySelectorAll('.js-pick-open').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        picker.hidden = !picker.hidden;
        btn.setAttribute('aria-expanded', picker.hidden ? 'false' : 'true');
        if (!picker.hidden) { var first = picker.querySelector('[aria-pressed=true]') || picker.querySelector('.sp-choice'); first.focus(); }
      });
    });
    block.querySelectorAll('.sp-choice').forEach(function (b) {
      b.addEventListener('click', function () { save(b.getAttribute('data-sup')); });
    });
  });
  document.querySelectorAll('.js-make-mine').forEach(function (b) {
    b.addEventListener('click', function () { save(b.getAttribute('data-sup')); });
  });

  // 'Nu' bijwerken op leverancierspagina's en in de lijsten
  if (live) {
    document.querySelectorAll('.highlight-panel [data-sp-now]').forEach(function (el) { fillBadge(el, el.getAttribute('data-sp-now')); });
    document.querySelectorAll('.js-beurs-2').forEach(function (el) { el.textContent = eur(beurs); });
    document.querySelectorAll('[data-sp-pill]').forEach(function (el) {
      var slug = el.getAttribute('data-sp-pill'), s = D.sup[slug];
      if (!s) return;
      var p = allin(beurs, s[1]), c = band(p);
      el.textContent = eur(p);
      el.style.background = c[2];
      var l = document.querySelector('[data-sp-label="' + slug + '"]');
      if (l) l.textContent = c[1];
    });
    var hourly = document.querySelector('.sp-hourly');
    if (hourly && hourly.getAttribute('data-day') === today) {
      var bars = hourly.querySelectorAll('.sp-bar');
      bars.forEach(function (el) { el.classList.remove('is-now'); });
      var i = parseInt(key.slice(11, 13), 10);
      if (bars[i]) bars[i].classList.add('is-now');
    }
  }
  render();
})();
