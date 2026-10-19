// Backlog 57: besparing uit kilometers. Draaien: cd app && npx tsx tests/terugblik.test.ts
import { terugblik, byLocalDay } from '../api/_lib/terugblik';

let fails = 0;
const ok = (l: string, c: boolean, x?: unknown) => { if (!c) { fails++; console.error('FAIL', l, x ?? ''); } };
// 60 dagen: avond 18-21 duur (0,30), nacht 0-5 goedkoop (0,05), rest 0,10 (EUR/kWh ex btw)
const day = Array.from({ length: 24 }, (_, h) => (h >= 18 && h < 21 ? 0.3 : h < 5 ? 0.05 : 0.1));
const prices = new Map<string, number[]>();
for (let d = 0; d < 60; d++) prices.set(new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10), day);

const r = terugblik(prices, { kmPerYear: 12000, kwhPer100km: 18, marginPct: 10, chargeKw: 11, usableKwh: 60 })!;
ok('kWh per jaar', Math.abs(r.kwhPerYear - 2376) < 0.01, r.kwhPerYear);
// weekbehoefte 45,7 kWh past niet in één laadbeurt (max 36 kWh = 20 naar 80%): twee laadbeurten van 22,8 kWh
ok('twee laadbeurten per week', Math.abs(r.sessionKwh - 2376 / 104) < 1e-9, r.sessionKwh);
// 22,8 kWh op 11 kW: meteen = alles in de dure uren 18-21 (0,30); slim = nacht (0,05)
const naive = 0.3;
ok('meteen laden', Math.abs(r.naiveBeursPerKwh - naive) < 1e-3, r.naiveBeursPerKwh);
ok('slim laden', Math.abs(r.smartBeursPerKwh - 0.05) < 1e-9, r.smartBeursPerKwh);
ok('besparing incl btw', Math.abs(r.savingPerKwh - (naive - 0.05) * 1.21) < 1e-3 && Math.abs(r.savingPerYear - r.savingPerKwh * r.kwhPerYear) < 1e-6, r);
ok('vlakke prijs: niets', terugblik(new Map([...prices.keys()].map((k) => [k, Array(24).fill(0.1)])), { kmPerYear: 12000, kwhPer100km: 18, marginPct: 10, chargeKw: 11, usableKwh: 60 })!.savingPerYear < 1e-9);
ok('te weinig dagen', terugblik(new Map([...prices].slice(0, 10)), { kmPerYear: 12000, kwhPer100km: 18, marginPct: 10, chargeKw: 11, usableKwh: 60 }) === null);
// plug-in hybride: kleine accu, sessie begrensd op 60% van de accu
const p = terugblik(prices, { kmPerYear: 15000, kwhPer100km: 20, marginPct: 10, chargeKw: 3.7, usableKwh: 12 })!;
ok('phev sessie 7,2 kWh', Math.abs(p.sessionKwh - 7.2) < 1e-9, p.sessionKwh);
// byLocalDay: uren in de juiste lokale dag
const h = new Map<number, number>(); for (let i = 0; i < 48; i++) h.set(Date.UTC(2026, 9, 18, 22) + i * 3600_000, i);
const d = byLocalDay(h);
ok('lokale dag begint om 00:00 NL', d.get('2026-10-19')?.[0] === 0 && d.get('2026-10-19')?.length === 24, [...d.entries()].map(([k, v]) => [k, v.length]));

// stopcontact (2,3 kW): kortere laadbeurten, zodat er nog te kiezen valt
const sc = terugblik(prices, { kmPerYear: 16000, kwhPer100km: 18, marginPct: 10, chargeKw: 2.3, usableKwh: 60 })!;
ok('stopcontact: laadbeurt hooguit halve nacht', sc.sessionKwh <= 0.5 * 13 * 2.3 + 1e-9 && sc.savingPerKwh > 0.1, sc);

if (fails) { console.error(`${fails} fout(en)`); process.exit(1); }
console.log('terugblik: alles goed');
