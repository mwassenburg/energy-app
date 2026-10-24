// Laadgeschiedenis van de Zaptec-laadpaal, per klokuur, met de echte beursprijs van dat uur
// en wat het uur kostte bij de ingestelde leverancier. Alleen voor de interne pagina: de aanroep
// moet een geldige sessie van /api/intern/login meesturen (D19), niet meer de code zelf. De laadpaal
// is gedeeld; met ?user=<naam> tellen alleen de sessies van die persoon mee in de uren en totalen.
// Omgeving op Vercel: ZAPTEC_USERNAME, ZAPTEC_PASSWORD, eventueel ZAPTEC_CHARGER_ID.
//
// Nog te doen (D19, bij 51 en D25): een laadpaalkoppeling voor gebruikers krijgt een eigen sleutel
// per gebruiker, los van de interne sessie. Zolang dit alleen de laadpaal van Joris op /intern is,
// hangt het aan dezelfde sessie.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { chargers, sessions, slices, hourly, amsterdamIso } from './_lib/zaptec';
import { hourlyPrices } from './_lib/history';
import { allInAt, SUPPLIERS } from './_lib/pricing';
import { LIMITS, limited } from './_lib/ratelimit';
import { requireIntern } from './_lib/token';
import { withErrors } from './_lib/report';

const H = 3600_000;

export type ZaptecHour = {
  time: string;      // ISO met Amsterdam-offset, begin van het uur
  kwh: number;       // naar de auto in dat uur
  price: number | null;    // kale beursprijs, EUR/kWh
  allIn: number | null;    // jouw prijs incl. belasting, opslag en btw
  cost: number | null;     // EUR voor dat uur
  est?: true;        // uit een samengevouwen interval: verdeeld, geen harde uurmeting
};

export default withErrors('api/zaptec', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store'); // persoonlijke gegevens: niet cachen
  if (limited(req, res, LIMITS.zaptec)) return undefined;
  if (!requireIntern(req, res)) return undefined;

  const days = Math.min(Math.max(parseInt(String(req.query.days ?? '7'), 10) || 7, 1), 60);
  const supplier = String(req.query.supplier ?? 'generic');
  // De laadpaal is gedeeld: met ?user=<naam> gaan alleen de sessies van die persoon in de uren mee.
  const wantUser = String(req.query.user ?? '').trim();
  const toMs = Math.ceil(Date.now() / H) * H;
  const fromMs = toMs - days * 24 * H;

  try {
    const list = await chargers().catch(() => []);
    const pick = process.env.ZAPTEC_CHARGER_ID ?? (list.length === 1 ? list[0].id : undefined);
    const all = await sessions(fromMs, toMs, pick);
    const users = [...all.reduce((m, s) => {
      const name = (s.user ?? '').trim() || null;
      const cur = m.get(name) ?? { name, kwh: 0, sessions: 0 };
      m.set(name, { name, kwh: cur.kwh + s.energy, sessions: cur.sessions + 1 });
      return m;
    }, new Map<string | null, { name: string | null; kwh: number; sessions: number }>()).values()]
      .map((u) => ({ ...u, kwh: round(u.kwh, 2) }))
      .sort((a, b) => b.kwh - a.kwh);
    const ss = wantUser ? all.filter((s) => (s.user ?? '').trim() === wantUser) : all;
    const kwhByHour = hourly(ss.flatMap(slices));

    let prices = new Map<number, number>();
    let priceError: string | null = null;
    try { prices = await hourlyPrices(fromMs, toMs); } catch (e: any) { priceError = String(e?.message ?? e); }

    const hours: ZaptecHour[] = [...kwhByHour.entries()]
      .filter(([h, v]) => h >= fromMs && h < toMs && v.kwh > 0.0005)
      .sort((a, b) => a[0] - b[0])
      .map(([h, v]) => {
        const price = prices.get(h) ?? null;
        const all = price == null ? null : allInAt(price, supplier, h); // D14: opslag die op dat moment gold
        const row: ZaptecHour = {
          time: amsterdamIso(h), kwh: round(v.kwh, 3), price,
          allIn: all == null ? null : round(all, 5), cost: all == null ? null : round(all * v.kwh, 4),
        };
        if (v.est > v.kwh * 0.05) row.est = true; // grotendeels uit een samengevouwen interval
        return row;
      });

    const kwh = hours.reduce((a, r) => a + r.kwh, 0);
    const cost = hours.reduce((a, r) => a + (r.cost ?? 0), 0);
    const paid = hours.filter((r) => r.cost != null).reduce((a, r) => a + r.kwh, 0);
    const estKwh = [...kwhByHour.entries()].filter(([h]) => h >= fromMs && h < toMs).reduce((a, [, v]) => a + v.est, 0);

    return res.status(200).json({
      charger: pick ? (list.find((c) => c.id === pick)?.name ?? pick) : list.map((c) => c.name).join(', ') || null,
      chargers: list,
      from: amsterdamIso(fromMs), to: amsterdamIso(toMs), days,
      fromMs, toMs,
      supplier, supplierName: SUPPLIERS[supplier]?.name ?? supplier,
      user: wantUser || null, users,
      hours,
      sessions: all // altijd alle sessies: zo blijft te zien wie er nog laadt, ook met een filter
        .filter((s) => s.endMs >= fromMs)
        .sort((a, b) => b.startMs - a.startMs)
        .map((s) => ({
          id: s.id, start: amsterdamIso(s.startMs), end: s.endMs > s.startMs ? amsterdamIso(s.endMs) : null,
          kwh: round(s.energy, 3), user: s.user, detailPoints: s.details.length,
        })),
      totals: {
        kwh: round(kwh, 3), cost: round(cost, 2), avgAllIn: paid > 0 ? round(cost / paid, 5) : null,
        hours: hours.length, estKwh: round(estKwh, 3),
      },
      priceError, // prijzen misten: kWh staan er dan wel, kosten niet
    });
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    const status = /ontbreekt in de omgeving/.test(msg) ? 503 : /inloggen mislukt|401/.test(msg) ? 502 : 502;
    return res.status(status).json({ error: msg });
  }
});

function round(v: number, n: number): number {
  const f = 10 ** n;
  return Math.round(v * f) / f;
}
