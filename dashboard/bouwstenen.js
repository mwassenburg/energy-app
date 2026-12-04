const S = window.ss, H = 3600e3, DAY = 24 * H;
const SRC = {kern: ['Kern', '#8e6bbf'], kolen: ['Kolen', '#5b6770'], gas: ['Gas (met WKK)', '#e08a3c'], overig: ['Overig', '#a98467'], wind_zee: ['Wind op zee', '#2f6fb7'], wind_land: ['Wind op land', '#6fb3e0'], zon: ['Zon', '#e6c229'], interconnectie: ['Interconnectie (import)', '#3aa39a']};
const ORDER = ['kern', 'kolen', 'gas', 'overig', 'wind_zee', 'wind_land', 'zon', 'interconnectie'];
const bstate = {land: 'NL'};
const rowsOf = (id) => { const g = dash.data(id); return g.status === 'ok' ? g.data : null; };
const doc = (id) => { const g = dash.data(id); const d = Array.isArray(g.data) ? g.data[0] : g.data; return g.status === 'ok' && d ? d : null; };
function wait(el, id) { const g = dash.data(id); el.classList.toggle('dash-skeleton', g.status === 'loading'); el.replaceChildren(); el.textContent = g.status === 'error' ? 'Deze grafiek kon niet geladen worden.' : ''; }
function base(el, o) {
  el.classList.remove('dash-skeleton'); el.replaceChildren();
  const W = el.clientWidth || 600, Ht = o.height || 320, mg = {t: 24, r: 14, b: 26, l: 40};
  const x = (o.time ? d3.scaleUtc() : d3.scaleLinear()).domain([o.x0, o.x1]).range([mg.l, W - mg.r]);
  const y = d3.scaleLinear().domain([o.y0, o.y1]).nice().range([Ht - mg.b, mg.t]);
  const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${Ht}`).attr('height', Ht).attr('role', 'img').attr('aria-label', o.label);
  svg.append('g').attr('class', 'ss-grid').selectAll('line').data(y.ticks(5)).join('line').attr('x1', mg.l).attr('x2', W - mg.r).attr('y1', y).attr('y2', y);
  const ax = d3.axisBottom(x).ticks(Math.max(2, Math.floor(W / 110))).tickSizeOuter(0);
  svg.append('g').attr('class', 'ss-axis').attr('transform', `translate(0,${Ht - mg.b})`).call(o.time ? ax.tickFormat(S.fTick) : ax);
  svg.append('g').attr('class', 'ss-axis').attr('transform', `translate(${mg.l},0)`).call(d3.axisLeft(y).ticks(5).tickSize(0).tickPadding(6)).call((g) => g.select('.domain').remove());
  svg.append('text').attr('x', 4).attr('y', 10).style('fill', 'var(--cds-text-secondary)').style('font-size', 'var(--cds-font-size-caption)').text(o.unit);
  if (o.xUnit) svg.append('text').attr('x', W - mg.r).attr('y', Ht - mg.b - 6).attr('text-anchor', 'end').style('fill', 'var(--cds-text-secondary)').style('font-size', 'var(--cds-font-size-caption)').text(o.xUnit);
  return {svg, x, y, W, Ht, mg};
}
function hover(c, el, xs, title, lines) {
  const cursor = c.svg.append('line').attr('y1', c.mg.t).attr('y2', c.Ht - c.mg.b).style('stroke', 'var(--cds-chart-axis)').attr('visibility', 'hidden');
  const tip = d3.select(el).append('div').attr('class', 'ss-tip').attr('hidden', true);
  c.svg.on('pointermove', (ev) => {
    const v = +c.x.invert(d3.pointer(ev)[0]), i = d3.bisector((d) => d).center(xs, v), cx = c.x(xs[i]);
    cursor.attr('x1', cx).attr('x2', cx).attr('visibility', 'visible');
    tip.attr('hidden', null).selectAll('*').remove();
    tip.append('b').text(title(i));
    for (const [name, value, color] of lines(i)) { const r = tip.append('div'); r.append('span').text(name).style('color', color || null); r.append('i').style('font-style', 'normal').text(value); }
    tip.style('left', Math.max(0, Math.min(c.W - 200, cx > c.W / 2 ? cx - 210 : cx + 12)) + 'px');
  }).on('pointerleave', () => { cursor.attr('visibility', 'hidden'); tip.attr('hidden', true); });
}
function refLine(c, yv, text) {
  c.svg.append('line').attr('x1', c.mg.l).attr('x2', c.W - c.mg.r).attr('y1', c.y(yv)).attr('y2', c.y(yv)).style('stroke', 'var(--cds-chart-status-critical)').attr('stroke-dasharray', '5 3');
  c.svg.append('text').attr('x', c.W - c.mg.r).attr('y', c.y(yv) - 4).attr('text-anchor', 'end').style('fill', 'var(--cds-chart-status-critical)').style('font-size', 'var(--cds-font-size-caption)').text(text);
}
// Per land: uur -> reeks -> {gw, soort}. Wat ontbreekt, ontbreekt ook hier.
let blockMemo = {src: null};
function blocks() {
  const rows = rowsOf('bouwstenen_uur');
  if (!rows) return null;
  if (blockMemo.src !== rows) {
    const by = {NL: new Map(), DE: new Map()};
    for (const r of rows) { const t = Date.parse(r.tijd), m = by[r.land]; if (!m) continue; if (!m.has(t)) m.set(t, {}); m.get(t)[r.reeks] = {gw: S.num(r.gw), soort: r.soort}; }
    blockMemo = {src: rows, by};
  }
  return blockMemo.by;
}
dash.draw('grafiek3', (el) => {
  const by = blocks();
  if (!by) return wait(el, 'bouwstenen_uur');
  // Tot en met het laatste uur met een verwachte vraag: daarna staan er alleen nog losse schattingen.
  const m = by[bstate.land], all = [...m.keys()].sort((a, b) => a - b), lastDemand = d3.max(all.filter((t) => m.get(t).vraag && m.get(t).vraag.gw != null)) ?? -1, ts = all.filter((t) => t <= lastDemand);
  if (!ts.length) { el.classList.remove('dash-skeleton'); el.textContent = 'Geen data voor dit land.'; return; }
  const val = (t, k) => { const v = m.get(t)[k]; return v && v.gw != null ? (k === 'interconnectie' ? Math.max(0, v.gw) : v.gw) : null; };
  const stack = ts.map((t) => { let acc = 0; const o = {}; for (const k of ORDER) { const v = val(t, k); o[k] = v == null ? null : [acc, acc += v]; } o.top = acc; return o; });
  const top = Math.max(d3.max(stack, (d) => d.top), d3.max(ts, (t) => val(t, 'vraag') ?? 0));
  const c = base(el, {time: true, x0: S.wall(ts[0]), x1: S.wall(ts[ts.length - 1]), y0: 0, y1: top, unit: 'GW', label: 'Vraag en aanbod per bron in GW voor de komende week, ' + bstate.land});
  for (const k of ORDER) {
    for (const soort of ['externe verwachting', 'geschat', 'meting']) {
      const ok = (i) => stack[i][k] != null && m.get(ts[i])[k].soort === soort;
      const area = d3.area().defined((d, i) => ok(i)).x((d, i) => c.x(S.wall(ts[i]))).y0((d, i) => c.y(stack[i][k][0])).y1((d, i) => c.y(stack[i][k][1]));
      c.svg.append('path').attr('d', area(ts)).style('fill', SRC[k][1]).attr('fill-opacity', soort === 'geschat' ? 0.45 : 0.9);
    }
  }
  c.svg.append('path').attr('d', d3.line().defined((t) => val(t, 'vraag') != null).x((t) => c.x(S.wall(t))).y((t) => c.y(val(t, 'vraag')))(ts)).attr('fill', 'none').style('stroke', 'var(--color-fg)').attr('stroke-width', 2);
  hover(c, el, ts.map(S.wall), (i) => S.fHour(new Date(S.wall(ts[i]))), (i) => [['Vraag', S.fmt(val(ts[i], 'vraag'))]].concat([...ORDER].reverse().map((k) => { const v = m.get(ts[i])[k]; return [SRC[k][0], v && v.gw != null ? S.fmt(v.gw) + (v.soort === 'geschat' ? ' geschat' : '') : 'geen data', SRC[k][1]]; })));
});
dash.draw('legenda3', (el) => {
  const by = blocks();
  el.replaceChildren();
  if (!by) return;
  const m = by[bstate.land], kinds = {};
  for (const o of m.values()) for (const k in o) (kinds[k] = kinds[k] || new Set()).add(o[k].soort);
  const add = (name, color, k) => { const l = document.createElement('span'); const sw = document.createElement('span'); sw.className = 'ss-sw'; sw.style.background = color; sw.style.height = '8px'; const kind = kinds[k] ? [...kinds[k]].sort().join(', daarna ') : 'geen data'; l.append(sw, ` ${name}: ${kind}`); el.append(l); };
  add('Vraag', 'var(--color-fg)', 'vraag');
  for (const k of ORDER) add(SRC[k][0], SRC[k][1], k);
});
dash.draw('grafiek3-rl', (el) => {
  const by = blocks();
  if (!by) return wait(el, 'bouwstenen_uur');
  const m = by.DE, ts = [...m.keys()].sort((a, b) => a - b), get = (t) => m.get(t).residuele_last;
  const have = ts.filter((t) => get(t) && get(t).gw != null);
  if (!have.length) { el.classList.remove('dash-skeleton'); el.textContent = 'Geen residuele last in de bron.'; return; }
  const c = base(el, {time: true, x0: S.wall(ts[0]), x1: S.wall(ts[ts.length - 1]), y0: Math.min(20, d3.min(have, (t) => get(t).gw)), y1: Math.max(62, d3.max(have, (t) => get(t).gw)), unit: 'GW', height: 260, label: 'Duitse residuele last in GW voor de komende week met de knik bij 57 GW'});
  refLine(c, 57, 'knik 57 GW');
  for (const [soort, dashArr] of [['externe verwachting', null], ['geschat', '5 4']]) {
    const line = d3.line().defined((t) => get(t) && get(t).gw != null && get(t).soort === soort).x((t) => c.x(S.wall(t))).y((t) => c.y(get(t).gw));
    c.svg.append('path').attr('d', line(ts)).attr('fill', 'none').style('stroke', dash.colors[0]).attr('stroke-width', 2).attr('stroke-dasharray', dashArr);
  }
  hover(c, el, ts.map(S.wall), (i) => S.fHour(new Date(S.wall(ts[i]))), (i) => { const v = get(ts[i]); return [['Residuele last', v && v.gw != null ? S.fmt(v.gw) + ' GW' : 'geen data'], ['Soort', v ? v.soort : 'geen data']]; });
});

function fuelPanel(col, unit, forward) {
  dash.draw('brandstof-' + col.split('_')[0], (el) => {
    const rows = rowsOf('brandstof_dag');
    if (!rows) return wait(el, 'brandstof_dag');
    const pts = rows.map((r) => [Date.parse(r.dag + 'T12:00:00Z'), S.num(r[col])]).filter((p) => p[1] != null && p[0] > Date.now() - 31 * DAY);
    el.classList.remove('dash-skeleton');
    if (!pts.length) { el.replaceChildren(); el.textContent = 'Geen data in de bron.'; return; }
    const last = pts[pts.length - 1], end = last[0] + 7 * DAY;
    const c = base(el, {time: true, x0: Date.now() - 30 * DAY, x1: end, y0: d3.min(pts, (p) => p[1]) * 0.97, y1: d3.max(pts, (p) => p[1]) * 1.03, unit, height: 220, label: col + ' per dag, laatste 30 dagen'});
    c.svg.append('path').attr('d', d3.line().x((p) => c.x(p[0])).y((p) => c.y(p[1]))(pts)).attr('fill', 'none').style('stroke', dash.colors[0]).attr('stroke-width', 2);
    c.svg.append('line').attr('x1', c.x(last[0])).attr('x2', c.x(end)).attr('y1', c.y(last[1])).attr('y2', c.y(last[1])).style('stroke', dash.colors[0]).attr('stroke-dasharray', '4 4');
    c.svg.append('text').attr('x', c.x(end)).attr('y', c.y(last[1]) - 5).attr('text-anchor', 'end').style('fill', 'var(--cds-text-secondary)').style('font-size', 'var(--cds-font-size-caption)').text(forward);
    hover(c, el, pts.map((p) => p[0]), (i) => S.fTick(new Date(pts[i][0])), (i) => [['Slotkoers', S.fmt(pts[i][1]) + ' ' + unit]]);
  });
  dash.draw('laatste-' + col.split('_')[0], (el) => {
    const rows = rowsOf('brandstof_dag'), vals = (rows || []).map((r) => S.num(r[col])).filter((v) => v != null);
    el.textContent = vals.length ? S.fmt(vals[vals.length - 1]) : '—';
  });
}
fuelPanel('ttf_eur_mwh', '€/MWh', 'termijnprijs volgende maand');
fuelPanel('eua_eur_ton', '€/ton', 'laatste slotkoers');
fuelPanel('kolen_eur_ton', '€/ton', 'laatste slotkoers');

// Merit order. De aannames staan in de invoervelden; de formule staat in de toelichting op de pagina.
const GAS_EF = 0.202, COAL_EF = 0.341, COAL_MWH_PER_TON = 6.98, NUCLEAR_CT = 1.0;
const inp = (k) => { const el = document.querySelector(`[data-m="${k}"]`); const v = el ? parseFloat(el.value) : NaN; return isNaN(v) ? null : v; };
function stackFor(day, md) {
  const a = {ttf: inp('ttf'), eua: inp('eua'), kolen: inp('kolen')}, cap = (k) => (md.opgesteld_nl[k] ? md.opgesteld_nl[k].gw : 0);
  if (a.ttf == null || a.eua == null || a.kolen == null) return null;
  const gas = (eff) => (a.ttf / eff + a.eua * GAS_EF / eff) / 10, coalEff = (inp('k') || 40) / 100;
  const b = [['Wind en zon', day.wind_gw + day.zon_gw, 0], ['Afval en biomassa', cap('afval') + cap('biomassa'), 0], ['Kern', cap('kern') * (inp('bn') || 0) / 100, NUCLEAR_CT],
    ['Kolen', cap('kolen') * (inp('bk') || 0) / 100, (a.kolen / COAL_MWH_PER_TON / coalEff + a.eua * COAL_EF / coalEff) / 10]];
  [['Gas nieuw', 'g1', 0.4], ['Gas midden', 'g2', 0.4], ['Gas oud en piek', 'g3', 0.2]].forEach(([n, k, share]) => b.push([n, cap('gas') * share * (inp('bg') || 0) / 100, gas((inp(k) || 50) / 100)]));
  b.sort((p, q) => p[2] - q[2]);
  let x = 0, marginal = null; const pts = [];
  for (const [name, gw, cost] of b) { pts.push([x, cost, name], [x + gw, cost, name]); if (marginal == null && day.vraag_gw <= x + gw) marginal = cost; x += gw; }
  return {pts, total: x, marginal};
}
const dayLabel = (d) => S.fTick(new Date(Date.parse(d + 'T12:00:00Z')));
dash.draw('merit', (el) => {
  const md = doc('merit');
  if (!md) return wait(el, 'merit');
  const days = md.krapste_uur_per_dag || [], stacks = days.map((d) => stackFor(d, md));
  el.classList.remove('dash-skeleton');
  if (!days.length || stacks.some((s) => !s)) { el.replaceChildren(); el.textContent = days.length ? 'Vul TTF, EUA en kolen in om de merit order te tekenen.' : 'Geen verwachte vraag in de bron.'; return; }
  const c = base(el, {x0: 0, x1: Math.max(d3.max(stacks, (s) => s.total), d3.max(days, (d) => d.vraag_gw)) * 1.03, y0: 0, y1: d3.max(stacks, (s) => d3.max(s.pts, (p) => p[1])) * 1.1, unit: 'ct/kWh', xUnit: 'GW beschikbaar', label: 'Merit order per dag: marginale kosten tegen beschikbaar vermogen'});
  days.forEach((d, i) => {
    const s = stacks[i], color = S.ramp(i / 6);
    c.svg.append('path').attr('d', d3.line().x((p) => c.x(p[0])).y((p) => c.y(p[1]))(s.pts)).attr('fill', 'none').style('stroke', color).attr('stroke-width', 1.6);
    c.svg.append('circle').attr('cx', c.x(d.vraag_gw)).attr('cy', c.y(s.marginal ?? s.pts[s.pts.length - 1][1])).attr('r', 4.5).style('fill', color).style('stroke', 'var(--color-panel)');
  });
  const xs = d3.range(0, c.x.domain()[1], 0.25);
  hover(c, el, xs, (i) => S.fmt(xs[i]) + ' GW', (i) => days.map((d, j) => { const p = stacks[j].pts.find((q, n) => n % 2 === 1 && q[0] >= xs[i]); return [dayLabel(d.dag), p ? S.fmt(p[1]) + ' ct, ' + p[2] : 'voorbij het aanbod', S.ramp(j / 6)]; }));
});
dash.draw('merit-rijen', (tb) => {
  const md = doc('merit');
  tb.replaceChildren();
  for (const d of md ? md.krapste_uur_per_dag || [] : []) {
    const s = stackFor(d, md), tr = document.createElement('tr');
    const cells = [dayLabel(d.dag), S.fHour(new Date(S.wall(Date.parse(d.uur)))).slice(-5), S.fmt(d.vraag_gw), S.fmt(d.wind_gw + d.zon_gw), !s ? '—' : s.marginal == null ? 'import nodig' : S.fmt(s.marginal)];
    cells.forEach((t) => { const td = document.createElement('td'); td.textContent = t; tr.append(td); });
    const sw = document.createElement('span'); sw.className = 'ss-sw'; sw.style.background = S.ramp(tb.children.length / 6); sw.style.marginRight = '6px'; tr.firstChild.prepend(sw);
    tb.append(tr);
  }
});
dash.draw('curve-ijk', (el) => { const md = doc('merit'); el.textContent = md ? md.schaarstecurve.geijkt_op : '—'; });
dash.draw('schaarste', (el) => {
  const md = doc('merit'), mrows = rowsOf('model_uur');
  if (!md || !mrows) return wait(el, md ? 'model_uur' : 'merit');
  const k = md.schaarstecurve, f = (rl) => k.niveau + k.helling * (rl - k.ijkpunt_gw) + k.extra * Math.max(rl - k.knik, 0);
  const pts = mrows.map((r) => [S.num(r.residuele_last_de_gw), S.num(r.werkelijk), Date.parse(r.tijd)]).filter((p) => p[0] != null && p[1] != null);
  const recent = pts.filter((p) => p[2] > (pts.length ? pts[pts.length - 1][2] : 0) - 14 * DAY);
  const c = base(el, {x0: 20, x1: 75, y0: 0, y1: Math.max(f(75), d3.max(recent, (p) => p[1]) || 0), unit: 'ct/kWh', xUnit: 'Duitse residuele last (GW)', label: 'Geijkte schaarstecurve: prijs tegen Duitse residuele last'});
  c.svg.append('g').selectAll('circle').data(recent.filter((p) => p[0] >= 20 && p[0] <= 75)).join('circle').attr('cx', (p) => c.x(p[0])).attr('cy', (p) => c.y(p[1])).attr('r', 2).style('fill', 'var(--cds-chart-muted)').attr('fill-opacity', 0.6);
  const xs = d3.range(20, 75.01, 0.5);
  c.svg.append('path').attr('d', d3.line().x((v) => c.x(v)).y((v) => c.y(f(v)))(xs)).attr('fill', 'none').style('stroke', dash.colors[0]).attr('stroke-width', 2.2);
  for (const r of md.residuele_last_de || []) if (r.gw >= 20 && r.gw <= 75) c.svg.append('line').attr('x1', c.x(r.gw)).attr('x2', c.x(r.gw)).attr('y1', c.Ht - c.mg.b).attr('y2', c.Ht - c.mg.b - 10).style('stroke', r.soort === 'geschat' ? '#f0a202' : '#e4572e').attr('stroke-opacity', 0.7);
  hover(c, el, xs, (i) => S.fmt(xs[i]) + ' GW', (i) => [['Curve', S.fmt(f(xs[i])) + ' ct/kWh']]);
});
for (const [name, key, extra] of [['bron3', 'bouwstenen', (s) => (s.bronnen.bouwstenen.ned_snapshot ? `, NED-snapshot ${S.when(s.bronnen.bouwstenen.ned_snapshot)}` : '')], ['bron4', 'brandstof', (s) => { const t = (s.bronnen.brandstof.laatste_slot || {}).ttf_eur_mwh; return t ? `, laatste slotkoers ${t.dag}` : ''; }], ['bron5', 'merit', () => '']]) {
  dash.draw(name, (el) => { const s = S.statusDoc(); el.textContent = s && s.bronnen[key] ? `Bron: ${s.bronnen[key].bron}${extra(s)}. Dashboard bijgewerkt ${S.when(s.generated_at)}.` : '—'; });
}
document.querySelectorAll('[data-b="land"]').forEach((el) => el.addEventListener('change', () => { bstate.land = el.value; dash.draw('grafiek3'); dash.draw('legenda3'); }));
document.querySelectorAll('[data-m]').forEach((el) => el.addEventListener('input', () => { el.dataset.touched = '1'; dash.draw('merit'); dash.draw('merit-rijen'); }));
dash.onData(() => {
  const md = doc('merit');
  if (!md) return;
  for (const [k, f] of [['ttf', 'ttf_eur_mwh'], ['eua', 'eua_eur_ton']]) document.querySelectorAll(`[data-m="${k}"]`).forEach((el) => { const v = md.brandstof[f]; if (!el.dataset.touched && v && el.value === '') el.value = v.waarde; });
});
