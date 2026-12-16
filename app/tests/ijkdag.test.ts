// IJkdag: zonnestand, inlezen van Open-Meteo en de ijking zelf. Draaien: cd app && npx tsx tests/ijkdag.test.ts
// Fixture: gemeten instraling De Bilt 25 mei 2026 (ECMWF IFS via het Open-Meteo-archief), heldere dag.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sunPos, parseHourly, fitCalib, applyCalib, calibActive, poa, parseDate, type SolarCalib, type IrrHour } from '../src/ijkdag';

let fails = 0;
const ok = (label: string, cond: boolean, extra = '') => { if (!cond) { fails++; console.error(`FAIL ${label} ${extra}`); } else console.log(`ok   ${label} ${extra}`); };
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

// 1. Zonnestand tegen pvlib (De Bilt).
let s = sunPos(Date.parse('2026-06-21T11:40:00Z'), 52.1, 5.18);
ok('zon 21 juni 13:40', near(s.el, 61.34, 0.5) && near(s.az, 179.5, 1.5), `el ${s.el.toFixed(2)} az ${s.az.toFixed(1)}`);
s = sunPos(Date.parse('2026-05-25T06:30:00Z'), 52.1, 5.18);
ok('zon 25 mei 08:30', near(s.el, 24.56, 0.5) && near(s.az, 86.95, 1.5), `el ${s.el.toFixed(2)} az ${s.az.toFixed(1)}`);

// 2. Open-Meteo: de waarde van 13:00 hoort bij het uur 12:00-13:00 (zomertijd, UTC+2).
const here = dirname(fileURLToPath(import.meta.url));
const j = JSON.parse(readFileSync(join(here, 'fixtures/openmeteo-2026-05-25-debilt.json'), 'utf8'));
const irr = parseHourly(j);
ok('24 uren', irr.length === 24);
ok('uur 12 is de waarde van 13:00', irr[12]?.ghi === j.hourly.shortwave_radiation[13]);
ok('midden van uur 12 is 10:30 UTC', irr[12]?.ms === Date.parse('2026-05-25T10:30:00Z'));
ok('uur 23 ontbreekt (valt op de volgende dag)', irr[23] === null);
// 2b. Dezelfde soort dag, maar in december opgevraagd: Open-Meteo geeft dan GMT+1 (utc_offset 3600), niet de zomertijd.
const jw = JSON.parse(readFileSync(join(here, 'fixtures/openmeteo-2026-05-24-bunnik-gmt1.json'), 'utf8'));
const irrW = parseHourly(jw);
ok('GMT+1-reeks: offset is 3600', jw.utc_offset_seconds === 3600);
ok('GMT+1-reeks: uur 12 (NL) is de waarde van 12:00 GMT+1', irrW[12]?.ghi === jw.hourly.shortwave_radiation[12]);
ok('GMT+1-reeks: midden van uur 12 is 10:30 UTC', irrW[12]?.ms === Date.parse('2026-05-24T10:30:00Z'));
ok('GMT+1-reeks: alle 24 NL-uren gevuld', irrW.every((h) => h != null));

// 3. Datum invoeren.
ok('datum 25-6-2026', parseDate('25-6-2026') === '2026-06-25');
ok('datum iso', parseDate('2026-06-25') === '2026-06-25');
ok('datum 31-6 bestaat niet', parseDate('31-06-2026') === null);

// 4. IJking: een verborgen installatie (zuidwest 225°, helling 25°, 4,5 kWp, verliesfactor 0,76,
//    omvormer 2,7 kW). De gebruiker vulde zuid, 35° in. Ruis van 5% op elk uur, afgerond op 0,1 kWh.
const truth = (h: IrrHour | null) => {
  if (!h) return null;
  const g = poa(h, 52.1, 5.18, 25, 225);
  return Math.min(2.7, 4.5 * 0.76 * (g / 1000) * (1 - 0.004 * (h.t + 0.03 * g - 25)));
};
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
const obs = irr.map((h, i) => { const t = truth(h); return t == null || i < 5 || i > 21 ? null : Math.round(t * (1 + 0.05 * rnd()) * 10) / 10; });
const fit = fitCalib({ irr, lat: 52.1, lon: 5.18, planes: [{ wp: 4500, azimuth: 180, tilt: 35 }], maxKw: 0, obs });
console.log('     gevonden', JSON.stringify({ factor: fit.factor, az: fit.azimuth, tilt: fit.tilt, maxKw: fit.maxKw, voor: fit.fitPctBefore, na: fit.fitPct }));
ok('verliesfactor', near(fit.factor, 0.76, 0.05));
ok('richting', fit.azimuth != null && near(fit.azimuth, 225, 15));
ok('helling', fit.tilt != null && near(fit.tilt, 25, 15));
ok('plafond gevonden', fit.maxKw != null && near(fit.maxKw, 2.7, 0.15));
ok('fit beter dan vooraf', fit.fitPct < fit.fitPctBefore && fit.fitPct <= 8, `${fit.fitPctBefore}% -> ${fit.fitPct}%`);

// 4b. Zonder plafond: geen plafond verzinnen.
const obsFree = irr.map((h, i) => { if (!h || i < 5 || i > 21) return null; const g = poa(h, 52.1, 5.18, 35, 180); return Math.round(5 * 0.82 * (g / 1000) * (1 + 0.05 * rnd()) * 10) / 10; });
const fitFree = fitCalib({ irr, lat: 52.1, lon: 5.18, planes: [{ wp: 5000, azimuth: 180, tilt: 35 }], maxKw: 0, obs: obsFree });
ok('geen vals plafond', fitFree.maxKw === undefined, JSON.stringify({ f: fitFree.factor, az: fitFree.azimuth, t: fitFree.tilt }));

// 5. Meerdere richtingen: alleen verliesfactor, richting blijft.
const fit2 = fitCalib({ irr, lat: 52.1, lon: 5.18, planes: [{ wp: 2000, azimuth: 90, tilt: 15 }, { wp: 2000, azimuth: 270, tilt: 15 }], maxKw: 0, obs });
ok('oost-west: geen richting', fit2.azimuth === undefined && fit2.factor > 0);

// 6. Toepassen: alleen bij hetzelfde vermogen en als hij aan staat.
const c: SolarCalib = { ...fit, date: '2026-05-25', wp: 4500, hours: obs, use: true, at: '' };
const a = applyCalib([{ wp: 4500, azimuth: 180, tilt: 35 }], 0, c);
ok('toegepast', a.pr === fit.factor && a.planes[0].azimuth === fit.azimuth && a.maxKw === fit.maxKw);
ok('ander vermogen: niet toegepast', applyCalib([{ wp: 5000, azimuth: 180, tilt: 35 }], 0, c).pr === 0.85);
ok('uit: niet toegepast', !calibActive({ ...c, use: false }, 4500));

// 7. Te weinig uren.
let threw = false; try { fitCalib({ irr, lat: 52.1, lon: 5.18, planes: [{ wp: 4500, azimuth: 180, tilt: 35 }], maxKw: 0, obs: obs.map((v, i) => (i === 12 ? v : null)) }); } catch { threw = true; }
ok('te weinig uren geeft een melding', threw);

if (fails) { console.error(`${fails} gefaald`); process.exit(1); }
