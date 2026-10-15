// Probe voor de gemeten besparing (src/realised.ts): haalt de echte laadsessies op, bouwt hetzelfde
// rapport als api/zaptec.ts en zet daar laadplannen naast. De plannen maken we uit de gemeten uren
// zelf: voor elke nacht/dag met laadstroom één plan dat op die uren mikte, met een naïeve prijs van
// het duurste uur van die dag — zo is te zien of de besparing, de verdeelde uren en de filtering op
// naam kloppen tegen echte data.
//   npx tsx tests/realised-probe.ts [dagen] [leverancier] [naam]
import fs from 'node:fs';
import path from 'node:path';
import { chargers, sessions, slices, hourly, amsterdamIso } from '../api/_lib/zaptec';
import { hourlyPrices } from '../api/_lib/history';
import { allIn, SUPPLIERS } from '../api/_lib/pricing';
import { reconcile, applyRealised, spanOf } from '../src/realised';
import type { ZaptecHour, ZaptecReport } from '../src/zaptec';
import type { LedgerEntry } from '../src/store';

const envFile = path.join(__dirname, '..', '.env.zaptec');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const days = Number(process.argv[2] ?? 30);
const supplier = process.argv[3] ?? 'generic';
const H = 3600_000;
const eur = (v: number) => `€${v.toFixed(2)}`;

/** Hetzelfde rapport dat api/zaptec.ts teruggeeft, maar hier rechtstreeks uit de Zaptec-API. */
async function report(fromMs: number, toMs: number, wantUser: string): Promise<ZaptecReport> {
  const list = await chargers();
  const pick = process.env.ZAPTEC_CHARGER_ID ?? (list.length === 1 ? list[0].id : undefined);
  const all = await sessions(fromMs, toMs, pick);
  const users = [...all.reduce((m, s) => {
    const name = (s.user ?? '').trim() || null;
    const cur = m.get(name) ?? { name, kwh: 0, sessions: 0 };
    m.set(name, { name, kwh: cur.kwh + s.energy, sessions: cur.sessions + 1 });
    return m;
  }, new Map<string | null, { name: string | null; kwh: number; sessions: number }>()).values()].sort((a, b) => b.kwh - a.kwh);
  const ss = wantUser ? all.filter((s) => (s.user ?? '').trim() === wantUser) : all;
  const kwhByHour = hourly(ss.flatMap(slices));
  const prices = await hourlyPrices(fromMs, toMs).catch((e) => { console.error('prijzen:', e.message); return new Map<number, number>(); });
  const hours: ZaptecHour[] = [...kwhByHour.entries()]
    .filter(([h, v]) => h >= fromMs && h < toMs && v.kwh > 0.0005)
    .sort((a, b) => a[0] - b[0])
    .map(([h, v]) => {
      const price = prices.get(h) ?? null;
      const a = price == null ? null : allIn(price, supplier);
      const row: ZaptecHour = { time: amsterdamIso(h), kwh: v.kwh, price, allIn: a, cost: a == null ? null : a * v.kwh };
      if (v.est > v.kwh * 0.05) row.est = true;
      return row;
    });
  return {
    charger: list[0]?.name ?? null, from: amsterdamIso(fromMs), to: amsterdamIso(toMs), days,
    fromMs, toMs, supplier, supplierName: SUPPLIERS[supplier]?.name ?? supplier,
    user: wantUser || null, users, hours,
    sessions: all.map((s) => ({ id: s.id, start: amsterdamIso(s.startMs), end: s.endMs > s.startMs ? amsterdamIso(s.endMs) : null, kwh: s.energy, user: s.user, detailPoints: s.details.length })),
    totals: { kwh: 0, cost: 0, avgAllIn: null, hours: hours.length, estKwh: 0 },
    priceError: null,
  };
}

/**
 * Plannen uit de gemeten uren: per aaneengesloten reeks laaduren één plan dat op die uren mikte.
 * De naïeve prijs is het duurste uur van dezelfde dag — zoals meteen laden bij aankomst vaak uitpakt.
 */
function plansFromHours(r: ZaptecReport): LedgerEntry[] {
  const blocks: { hours: ZaptecHour[]; ms: number[] }[] = [];
  for (const h of r.hours) {
    const ms = Date.parse(h.time);
    const last = blocks[blocks.length - 1];
    if (last && ms - last.ms[last.ms.length - 1] <= 2 * H) { last.hours.push(h); last.ms.push(ms); }
    else blocks.push({ hours: [h], ms: [ms] });
  }
  const dearest = new Map<string, number>();
  for (const h of r.hours) {
    const day = h.time.slice(0, 10);
    if (h.allIn != null) dearest.set(day, Math.max(dearest.get(day) ?? 0, h.allIn));
  }
  return blocks
    .filter((b) => b.hours.reduce((a, h) => a + h.kwh, 0) > 1)
    .map((b, i) => {
      const kwh = b.hours.reduce((a, h) => a + h.kwh, 0);
      const naivePerKwh = dearest.get(b.hours[0].time.slice(0, 10)) ?? 0.3;
      const start = b.ms[0], end = b.ms[b.ms.length - 1] + H;
      const cost = b.hours.reduce((a, h) => a + (h.cost ?? 0), 0);
      return {
        id: `p${i}`, createdAt: new Date(start - 3 * H).toISOString(),
        deadlineMs: end + H, needKwh: kwh, supplier,
        plannedCost: cost, naiveCost: kwh * naivePerKwh, plannedSaving: kwh * naivePerKwh - cost,
        containsForecast: false,
        windows: [{ startMs: start, endMs: end, kwh }],
        status: 'charged', realisedSaving: null,
      } satisfies LedgerEntry;
    });
}

async function main() {
  if (!process.env.ZAPTEC_USERNAME || !process.env.ZAPTEC_PASSWORD) {
    console.error('Zet ZAPTEC_USERNAME en ZAPTEC_PASSWORD in app/.env.zaptec (zie .env.zaptec.example).');
    process.exit(2);
  }
  const to = Math.ceil(Date.now() / H) * H;
  const from = to - days * 24 * H;

  const alles = await report(from, to, '');
  console.log(`Gebruikers op de laadpaal in ${days} dagen:`);
  for (const u of alles.users) console.log(`  ${(u.name ?? 'onbekend').padEnd(20)} ${u.kwh.toFixed(1).padStart(7)} kWh  ${u.sessions} sessies`);

  const wantUser = process.argv[4] ?? alles.users[0]?.name ?? '';
  const mijn = await report(from, to, wantUser);
  console.log(`\nGefilterd op "${wantUser}": ${mijn.hours.length} uren met laadstroom (ongefilterd ${alles.hours.length}).`);

  // De plannen maken we uit de gefilterde uren, dus ze horen bij deze persoon.
  const ledger = plansFromHours(mijn);
  console.log(`\n${ledger.length} testplannen uit die uren. Besparing volgens src/realised.ts:\n`);

  const r = reconcile(ledger, mijn);
  let som = 0, somEst = 0;
  for (const x of r) {
    const dl = amsterdamIso(x.entry.deadlineMs).slice(0, 16);
    if (x.state !== 'measured' && x.state !== 'nothing') { console.log(`  ${dl}  ${x.state}`); continue; }
    const span = spanOf(x.entry);
    const saving = x.state === 'measured' ? x.saving : 0;
    som += saving; somEst += x.m.estSaving;
    console.log(
      `  ${dl}  plan ${x.entry.needKwh.toFixed(1).padStart(6)} kWh  gemeten ${x.m.kwh.toFixed(1).padStart(6)} kWh in ${String(x.m.hours).padStart(2)} uur` +
      `  kosten ${eur(x.m.cost).padStart(7)}  meteen ${eur(x.m.kwh * x.m.naivePerKwh).padStart(7)}` +
      `  besparing ${eur(saving).padStart(7)} (vooraf ${eur(x.entry.plannedSaving).padStart(7)})` +
      (x.m.estKwh > 0.05 ? `  + ${x.m.estKwh.toFixed(1)} kWh verdeeld (${eur(x.m.estSaving)})` : '') +
      (x.state === 'nothing' ? '  NIETS GEMETEN' : '') +
      `\n      periode ${amsterdamIso(span.from).slice(0, 16)} tot ${amsterdamIso(span.to).slice(0, 16)}`,
    );
  }
  console.log(`\nTotaal gemeten besparing: ${eur(som)}; de verdeelde uren zouden daar ${eur(somEst)} bij doen (apart gehouden).`);

  // Controle 1: geen uur telt bij twee plannen mee.
  const geteld = r.reduce((a, x) => a + (x.state === 'measured' || x.state === 'nothing' ? x.m.kwh + x.m.estKwh : 0), 0);
  const inSpans = mijn.hours.filter((h) => r.some((x) => {
    const s = spanOf(x.entry); const ms = Date.parse(h.time); return ms >= s.from && ms < s.to;
  })).reduce((a, h) => a + h.kwh, 0);
  console.log(`Controle dubbeltelling: ${geteld.toFixed(2)} kWh toegewezen, ${inSpans.toFixed(2)} kWh ligt binnen een planperiode${Math.abs(geteld - inSpans) < 0.01 ? ' — gelijk, dus geen uur dubbel' : ' — LET OP: verschil'}.`);

  // Controle 2: een overgeslagen plan en een onbevestigd plan blijven ongemoeid.
  const extra: LedgerEntry[] = [
    { ...ledger[0], id: 'over', status: 'skipped', realisedSaving: 0 },
    { ...ledger[0], id: 'open', status: 'planned', realisedSaving: null },
  ];
  const na = applyRealised([...ledger, ...extra], mijn);
  const over = na.find((e) => e.id === 'over')!, open = na.find((e) => e.id === 'open')!;
  console.log(`Controle status: overgeslagen blijft ${over.realisedSaving} zonder meting (${!over.realised}); onbevestigd blijft ${open.realisedSaving} zonder meting (${!open.realised}).`);
  console.log(`Controle stabiliteit: twee keer toepassen geeft ${applyRealised(na, mijn) === na ? 'dezelfde lijst (geen nieuwe render)' : 'een NIEUWE lijst — LET OP'}.`);

  // Controle 3: een plan rond de sessie van iemand anders. Op jouw naam hoort daar niets gemeten te
  // worden; zonder filter zouden de kWh van die ander in jouw besparing terechtkomen.
  const ander = alles.sessions.find((x) => (x.user ?? '').trim() && (x.user ?? '').trim() !== wantUser);
  if (!ander) console.log('Controle filter: geen sessie van iemand anders in deze periode om tegen te testen.');
  else {
    const start = Date.parse(ander.start), eind = Date.parse(ander.end ?? ander.start) + H;
    const nep: LedgerEntry = {
      ...ledger[0], id: 'ander', createdAt: new Date(start - H).toISOString(), deadlineMs: eind + H,
      needKwh: ander.kwh, naiveCost: ander.kwh * 0.4, plannedCost: ander.kwh * 0.3, plannedSaving: ander.kwh * 0.1,
      windows: [{ startMs: start, endMs: eind, kwh: ander.kwh }],
    };
    const opNaam = reconcile([nep], mijn).find((x) => x.entry.id === 'ander')!;
    const zonder = reconcile([nep], alles).find((x) => x.entry.id === 'ander')!;
    const kwhVan = (x: typeof opNaam) => (x.state === 'measured' || x.state === 'nothing' ? x.m.kwh + x.m.estKwh : NaN);
    console.log(
      `Controle filter: sessie van ${(ander.user ?? '').trim()} (${ander.kwh.toFixed(1)} kWh, ${ander.start.slice(0, 16)}).` +
      ` Plan daarrond op jouw naam: ${opNaam.state}, ${kwhVan(opNaam).toFixed(2)} kWh toegewezen` +
      ` — zonder filter zou het ${kwhVan(zonder).toFixed(2)} kWh zijn.`,
    );
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
