// Houdt 'nu' actueel tussen twee builds door, en onthoudt de laatst bekeken leverancier voor de startpagina.
(function () {
  var D = window.SP;
  if (!D) return;

  function band(p) { var c = D.bands[0]; D.bands.forEach(function (b) { if (p >= b[0]) c = b; }); return c; }
  function eur(x) { return (x < 0 ? '−' : '') + '€' + Math.abs(x).toFixed(3).replace('.', ','); }
  function allin(beurs, markup) { return (beurs + markup + D.tax) * D.vat; }

  // Huidig uur in Nederlandse tijd, als sleutel 'YYYY-MM-DDTHH'.
  var parts = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
  var key = parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour;
  var beurs = D.hours[key];

  // Startpagina: toon de leverancier die je het laatst bekeek.
  var hero = document.querySelector('[data-sp-hero]');
  var saved = null;
  try { saved = localStorage.getItem('sp-sup'); } catch (e) {}
  if (hero && saved && D.sup[saved]) {
    var b = hero.querySelector('[data-sp-now]');
    b.setAttribute('data-sp-now', saved);
    hero.querySelector('.js-hero-name').textContent = D.sup[saved][0];
    var a = hero.querySelector('.js-hero-link');
    a.href = D.sup[saved][2];
    a.innerHTML = 'Bekijk ' + D.sup[saved][0] + ' &rarr;';
  } else if (!hero) {
    var own = document.querySelector('[data-sp-now]');
    if (own) { try { localStorage.setItem('sp-sup', own.getAttribute('data-sp-now')); } catch (e) {} }
  }

  if (beurs === undefined) return; // data verouderd of nog niet zo ver: laat de buildwaarden staan

  document.querySelectorAll('[data-sp-now]').forEach(function (el) {
    var s = D.sup[el.getAttribute('data-sp-now')];
    if (!s) return;
    var p = allin(beurs, s[1]), c = band(p);
    el.style.setProperty('--sp-color', c[2]);
    el.querySelector('.js-price').textContent = eur(p);
    el.querySelector('.js-label').textContent = c[1];
    el.querySelector('.js-advice').textContent = c[3];
    el.querySelector('.js-time').textContent = parseInt(parts.hour, 10) + ':00';
    el.querySelector('.js-beurs').textContent = eur(beurs);
  });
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
  document.querySelectorAll('.sp-bar').forEach(function (el) { el.classList.remove('is-now'); });
  var bars = document.querySelectorAll('.sp-bar');
  var idx = parseInt(parts.hour, 10);
  var today = document.querySelector('.sp-hourly');
  if (today && bars[idx] && today.getAttribute('data-day') === key.slice(0, 10)) bars[idx].classList.add('is-now');
})();
