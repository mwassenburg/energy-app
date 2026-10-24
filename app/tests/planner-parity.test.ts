// Pariteitstest: de behoefteberekening in de app (src/planner.ts) en op de server (api/_lib/planner.ts)
// moet hetzelfde rekenen, en het plan dat de server maakt moet die behoefte gebruiken.
//
// D20: sinds de planner alleen nog op de server staat komen beide kanten uit src/need.ts, dus de
// pariteit is per constructie goed. Deze test blijft staan als wacht: hij valt zodra iemand ergens
// weer een eigen kopie van de berekening maakt, en hij controleert nog steeds dat makePlan precies
// de behoefte plant die needKwh zegt.
// Draaien: cd app && npx tsx tests/planner-parity.test.ts
import * as appP from '../src/planner';
import * as apiP from '../api/_lib/planner';
import * as need from '../src/need';
import type { Hour } from '../api/_lib/planner';

// Eén bron: beide modules exporteren letterlijk de functies uit src/need.ts.
for (const fn of ['usableKwh', 'fullRangeKm', 'rawNeedKwh', 'needKwh', 'defaultChargeKw'] as const) {
  if ((appP as any)[fn] !== (need as any)[fn] || (apiP as any)[fn] !== (need as any)[fn]) {
    console.error(`FAIL ${fn} is geen verwijzing naar src/need.ts meer`);
    process.exit(1);
  }
}

let fails = 0;
function eq(label: string, a: number | boolean, b: number | boolean) {
  const ok = typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-9 : a === b;
  if (!ok) { fails++; console.error(`FAIL ${label}: app=${a} api=${b}`); }
}

const profiles: appP.Profile[] = [
  { ...appP.DEFAULT_PROFILE },
  { ...appP.DEFAULT_PROFILE, batteryKwh: 64, kwhPer100km: 16.5, sohPct: 90, marginPct: 5, chargeKw: 11 },
  // plug-in hybride met kleine accu
  { ...appP.DEFAULT_PROFILE, batteryKwh: 12, kwhPer100km: 20, chargeKw: 3.7, sohPct: 100, marginPct: 10 },
  // profiel zonder soh/marge (oude opslag)
  { supplier: 'generic', batteryKwh: 40, kwhPer100km: 17, chargeKw: 7.4, connectionKw: 8, householdKw: 1, hasSolar: false },
];
const needs: appP.Need[] = [
  { mode: 'target', socNow: 40, socTarget: 80, km: 0, kwh: 0 },
  { mode: 'target', socNow: 90, socTarget: 80, km: 0, kwh: 0 }, // niets nodig
  { mode: 'full', socNow: 25, socTarget: 80, km: 0, kwh: 0 },
  { mode: 'km', socNow: 0, socTarget: 0, km: 100, kwh: 0 },
  { mode: 'km', socNow: 0, socTarget: 0, km: 900, kwh: 0 }, // meer dan de accu kan
  { mode: 'kwh', socNow: 0, socTarget: 0, km: 0, kwh: 30 },
  { mode: 'kwh', socNow: 0, socTarget: 0, km: 0, kwh: 500 }, // meer dan de accu kan
];

// 48 uur prijzen vanaf "nu", vandaag EPEX, morgen voorspeld
const base = new Date('2026-10-15T18:00:00+02:00');
const hours: Hour[] = Array.from({ length: 48 }, (_, i) => {
  const t = new Date(base.getTime() + i * 3600000);
  const iso = new Date(t.getTime() + 2 * 3600000).toISOString().replace('Z', '+02:00').slice(0, 25);
  const price = 0.08 + 0.06 * Math.sin(i / 3) + (i % 7) * 0.004;
  return { time: iso, price, source: i < 6 ? 'epex' : 'forecast', horizon: Math.floor(i / 24), low: price - 0.02, high: price + 0.02 };
});
const nowIso = '2026-10-15T18:05';
const deadline = '2026-10-17T07:00';

let n = 0;
for (const p of profiles) for (const need of needs) {
  n++;
  eq(`usableKwh #${n}`, appP.usableKwh(p), apiP.usableKwh(p));
  eq(`fullRangeKm #${n}`, appP.fullRangeKm(p), apiP.fullRangeKm(p));
  const ra = appP.rawNeedKwh(need, p), rb = apiP.rawNeedKwh(need, p);
  eq(`rawNeedKwh.kwh #${n}`, ra.kwh, rb.kwh);
  eq(`rawNeedKwh.capped #${n}`, ra.capped, rb.capped);
  eq(`needKwh #${n}`, appP.needKwh(need, p), apiP.needKwh(need, p));
  // het plan van de server gebruikt dezelfde behoefte
  const plan = apiP.makePlan(hours, nowIso, deadline, need, p);
  eq(`plan.needKwh #${n}`, plan.needKwh, appP.needKwh(need, p));
  // begrenzing: nooit meer dan de accu kan (plus marge)
  const margin = 1 + (p.marginPct ?? 10) / 100;
  if (plan.needKwh > appP.usableKwh(p) * margin + 1e-9) { fails++; console.error(`FAIL cap #${n}: ${plan.needKwh} > ${appP.usableKwh(p) * margin}`); }
  // een haalbaar plan bespaart nooit minder dan nul tegenover meteen laden
  if (plan.feasible && plan.saving < -1e-9) { fails++; console.error(`FAIL saving #${n}: ${plan.saving}`); }
}

// Gericht: km boven de actieradius wordt op een volle accu begrensd
const phev = profiles[2];
const capped = appP.rawNeedKwh({ mode: 'km', socNow: 0, socTarget: 0, km: 80, kwh: 0 }, phev);
if (!capped.capped || Math.abs(capped.kwh - 12) > 1e-9) { fails++; console.error('FAIL phev cap', capped); }
// Standaard laadvermogen: kleine accu is 3,7 kW, grote 11 kW
eq('defaultChargeKw phev', appP.defaultChargeKw(12), 3.7);
eq('defaultChargeKw ev', appP.defaultChargeKw(60), 11);

console.log(`${n} combinaties getest, ${fails} fouten`);
process.exit(fails ? 1 : 0);
