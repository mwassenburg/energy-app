// D27: klokwissel. Draaien: cd app && npx tsx tests/dst.test.ts
// 25 okt 2026 heeft 25 uur (02:00 tot 03:00 twee keer), 28 mrt 2027 heeft er 23.
import { amsLocalToMs, amsOffsetMin, hourKey } from '../src/time';
import { makePlan, buildSlots, type Hour } from '../api/_lib/planner';
import { DEFAULT_PROFILE } from '../src/planner';

let fails = 0;
const ok = (label: string, cond: boolean, extra = '') => { if (!cond) { fails++; console.error(`FAIL ${label} ${extra}`); } };

// 1. Wandkloktijd naar ms: de offset hoort bij het uur zelf, niet bij het eerste uur van die dag.
ok('25 okt 07:00 is wintertijd', amsLocalToMs('2026-10-25T07') === Date.parse('2026-10-25T07:00:00+01:00'));
ok('25 okt 01:00 is nog zomertijd', amsLocalToMs('2026-10-25T01:00') === Date.parse('2026-10-25T01:00:00+02:00'));
ok('25 okt 23:00', amsLocalToMs('2026-10-25T23:00') === Date.parse('2026-10-25T23:00:00+01:00'));
ok('24 okt 22:00', amsLocalToMs('2026-10-24T22') === Date.parse('2026-10-24T22:00:00+02:00'));
ok('28 mrt 07:00 is zomertijd', amsLocalToMs('2027-03-28T07') === Date.parse('2027-03-28T07:00:00+02:00'));
ok('28 mrt 01:00 is nog wintertijd', amsLocalToMs('2027-03-28T01') === Date.parse('2027-03-28T01:00:00+01:00'));
ok('offset winter', amsOffsetMin(Date.parse('2026-12-01T12:00:00Z')) === 60);
ok('offset zomer', amsOffsetMin(Date.parse('2026-07-01T12:00:00Z')) === 120);

// 2. Uurlijst zoals forecast.json die levert, over de nacht van 24 op 25 okt.
const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const isoAms = (ms: number) => fmt.format(new Date(ms)).replace(' ', 'T') + (amsOffsetMin(ms) === 60 ? '+01:00' : '+02:00');
const start = Date.parse('2026-10-24T18:00:00+02:00');
const hours: Hour[] = [];
for (let i = 0; i < 20; i++) {
  const ms = start + i * 3600_000;
  const t = isoAms(ms);
  // nacht goedkoop, met het goedkoopste rond de dubbele 02:00
  const local = parseInt(t.slice(11, 13), 10);
  const price = local >= 1 && local <= 4 ? 0.01 + Math.abs(local - 2) / 100 : 0.2;
  hours.push({ time: t, price, source: i < 10 ? 'epex' : 'forecast', horizon: i < 10 ? 0 : 1 });
}
ok('testdata heeft twee keer 02:00', hours.filter((h) => h.time.slice(11, 13) === '02').length === 2);
ok('hourKey houdt ze uit elkaar', new Set(hours.map((h) => hourKey(h.time))).size === hours.length);

// 3. Plan over de nacht, klaar om 07:00: vensters op volgorde in de tijd, geen overlap, juiste lengte.
const p = makePlan(hours, '2026-10-24T18:00', '2026-10-25T07', { mode: 'kwh', socNow: 0, socTarget: 0, km: 0, kwh: 33 }, { ...DEFAULT_PROFILE, chargeKw: 11, marginPct: 0, sohPct: 100 });
ok('plan haalbaar', p.feasible, p.reason ?? '');
const ws = p.windows;
for (let i = 1; i < ws.length; i++) ok(`venster ${i} na venster ${i - 1}`, ws[i].startMs >= ws[i - 1].endMs);
const hoursCharged = ws.reduce((s, w) => s + (w.endMs - w.startMs) / 3600_000, 0);
ok('drie uur laden', Math.abs(hoursCharged - 3) < 1e-9, String(hoursCharged));
ok('laden vóór 07:00 wintertijd', ws.every((w) => w.endMs <= Date.parse('2026-10-25T07:00:00+01:00')));
ok('één aaneengesloten venster rond 02:00', ws.length === 1, JSON.stringify(ws.map((w) => [new Date(w.startMs).toISOString(), new Date(w.endMs).toISOString()])));

// 4. Kwartieren van de twee uren 02:00 vallen elk bij hun eigen uur.
const quarters: { time: string; price: number }[] = [];
for (const h of hours.filter((x) => x.source === 'epex')) for (let q = 0; q < 4; q++) quarters.push({ time: isoAms(Date.parse(h.time) + q * 900_000), price: h.price });
const slots = buildSlots(hours.filter((x) => x.source === 'epex'), quarters, true, 'generic');
ok('vier kwartieren per uur', slots.length === hours.filter((x) => x.source === 'epex').length * 4, String(slots.length));
ok('geen dubbele kwartieren', new Set(slots.map((s) => Date.parse(s.time))).size === slots.length);

if (fails) { console.error(`${fails} fout(en)`); process.exit(1); }
console.log('dst: alles goed');

// ---------------------------------------------------------------------------------------------
// Kalenderdagen rond de klokwissel (gevonden 25 okt 2026 op productie).
// "Morgen" werd uitgerekend als nu plus 24 uur. Op een dag van 25 uur komt 24 uur na middernacht
// uit op 23:00 diezelfde dag, en op een dag van 23 uur slaat het er juist een over.
// ---------------------------------------------------------------------------------------------
import { amsDayKey } from '../src/time';

const dagTests: [string, string, number, string][] = [
  // [omschrijving, moment (UTC), offset, verwachte dag]
  ['gewone dag, vandaag', '2026-10-20T10:00:00Z', 0, '2026-10-20'],
  ['gewone dag, morgen', '2026-10-20T10:00:00Z', 1, '2026-10-21'],
  ['gewone dag, gisteren', '2026-10-20T10:00:00Z', -1, '2026-10-19'],
  // 25 okt 2026 duurt 25 uur. Om 00:30 NL (22:30 UTC op de 24e) gaf nu+24u nog steeds 25 okt.
  ['25-uursdag, net na middernacht', '2026-10-24T22:30:00Z', 0, '2026-10-25'],
  ['25-uursdag, net na middernacht, morgen', '2026-10-24T22:30:00Z', 1, '2026-10-26'],
  ['25-uursdag, overdag, morgen', '2026-10-25T10:00:00Z', 1, '2026-10-26'],
  ['25-uursdag, overdag, gisteren', '2026-10-25T10:00:00Z', -1, '2026-10-24'],
  // 28 mrt 2027 duurt 23 uur. Om 23:30 NL op de 27e sloeg nu+24u de 28e over.
  ['23-uursdag, avond ervoor, morgen', '2027-03-27T22:30:00Z', 1, '2027-03-28'],
  ['23-uursdag, overdag, morgen', '2027-03-28T10:00:00Z', 1, '2027-03-29'],
  ['23-uursdag, overdag, gisteren', '2027-03-28T10:00:00Z', -1, '2027-03-27'],
  // maand- en jaargrens
  ['maandgrens', '2026-10-31T12:00:00Z', 1, '2026-11-01'],
  ['jaargrens', '2026-12-31T12:00:00Z', 1, '2027-01-01'],
];
for (const [wat, moment, offset, verwacht] of dagTests) {
  const got = amsDayKey(offset, new Date(moment));
  ok(`amsDayKey ${wat}`, got === verwacht, `${got} (verwacht ${verwacht})`);
}

if (fails) { console.error(`${fails} fout(en)`); process.exit(1); }
console.log('dst: kalenderdagen ook goed');
