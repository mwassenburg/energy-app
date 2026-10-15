// Probe voor de Zaptec-koppeling: logt in, laat de laadpalen zien en zet de laadsessies van de
// laatste dagen om in uren met kWh, beursprijs en kosten — hetzelfde als api/zaptec.ts doet.
// Inloggegevens komen uit app/.env.zaptec (zie .env.zaptec.example) of uit de omgeving.
//   npx tsx tests/zaptec-probe.ts [dagen] [leverancier]
import fs from 'node:fs';
import path from 'node:path';
import { chargers, sessions, slices, hourly, amsterdamIso } from '../api/_lib/zaptec';
import { hourlyPrices } from '../api/_lib/history';
import { allIn, SUPPLIERS } from '../api/_lib/pricing';

const envFile = path.join(__dirname, '..', '.env.zaptec');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const days = Number(process.argv[2] ?? 7);
const supplier = process.argv[3] ?? 'generic';
const H = 3600_000;

async function main() {
  if (!process.env.ZAPTEC_USERNAME || !process.env.ZAPTEC_PASSWORD) {
    console.error('Zet ZAPTEC_USERNAME en ZAPTEC_PASSWORD in app/.env.zaptec (zie .env.zaptec.example).');
    process.exit(2);
  }
  const list = await chargers();
  console.log(`Laadpalen (${list.length}):`);
  for (const c of list) console.log(`  ${c.name}  ${c.id}  ${c.online === null ? '' : c.online ? 'online' : 'offline'}`);

  const to = Math.ceil(Date.now() / H) * H;
  const from = to - days * 24 * H;
  const pick = process.env.ZAPTEC_CHARGER_ID ?? (list.length === 1 ? list[0].id : undefined);
  const ss = await sessions(from, to, pick);
  console.log(`\nSessies in ${days} dagen: ${ss.length}`);
  for (const s of ss.slice(0, 10)) {
    console.log(`  ${amsterdamIso(s.startMs).slice(0, 16)}  ${s.energy.toFixed(2)} kWh  ${s.details.length} punten  ${s.user ?? '-'}`);
  }

  const kwhByHour = hourly(ss.flatMap(slices));
  const prices = await hourlyPrices(from, to).catch((e) => { console.error('prijzen:', e.message); return new Map<number, number>(); });

  let kwh = 0, cost = 0;
  console.log('\nuur                        kWh    beurs      jouw prijs   kosten');
  let est = 0;
  for (const [h, v] of [...kwhByHour.entries()].filter(([h, v]) => h >= from && v.kwh > 0.0005).sort((a, b) => a[0] - b[0])) {
    const k = v.kwh;
    const p = prices.get(h);
    const a = p == null ? null : allIn(p, supplier);
    kwh += k; cost += a == null ? 0 : a * k; est += v.est;
    console.log(`${amsterdamIso(h).slice(0, 16)}  ${k.toFixed(3).padStart(8)}  ${p == null ? '     -' : (p * 100).toFixed(1).padStart(6)} ct  ${a == null ? '     -' : (a * 100).toFixed(1).padStart(6)} ct  ${a == null ? '    -' : `€${(a * k).toFixed(2)}`.padStart(8)}${v.est > k * 0.05 ? '  ~ verdeeld' : ''}`);
  }
  const sessieTotaal = ss.filter((s) => s.startMs >= from).reduce((t, s) => t + s.energy, 0);
  console.log(`\nTotaal uren: ${kwh.toFixed(2)} kWh, €${cost.toFixed(2)} (${SUPPLIERS[supplier]?.name ?? supplier}); ${est.toFixed(2)} kWh daarvan uit samengevouwen intervallen.`);
  console.log(`Controle: som van de sessies ${sessieTotaal.toFixed(2)} kWh — grote afwijking betekent dat de energiepunten anders gelezen moeten worden.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
