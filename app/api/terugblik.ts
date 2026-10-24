// Backlog 57: GET /api/terugblik?km=12000&kwh100=18&margin=10&kw=11&usable=60[&phev=1]
// Rekent met de echte uurprijzen van de afgelopen 12 maanden (EnergyZero, dezelfde bron als de laadpaal).
// D30: rate limit per IP en de prijsreeks één keer per dag ophalen (Vercel Blob), in plaats van per
// aanroep een jaar prijzen bij EnergyZero.
// Backlog 58: met phev=1 (kleine accu) hooguit één laadbeurt per dag, zodat het bedrag niet hoger
// uitvalt dan wat echt te besparen is.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { hourlyPricesParallel } from './_lib/history';
import { terugblik, byLocalDay } from './_lib/terugblik';
import { pricesForDay } from './_lib/pricecache';
import { LIMITS, limited } from './_lib/ratelimit';
import { withErrors } from './_lib/report';

export const config = { maxDuration: 60 };

export default withErrors('api/terugblik', async (req: VercelRequest, res: VercelResponse) => {
  const num = (k: string, lo: number, hi: number) => { const v = parseFloat(String(req.query[k] ?? '')); return Number.isFinite(v) && v >= lo && v <= hi ? v : null; };
  const km = num('km', 0, 200000), kwh100 = num('kwh100', 5, 60), margin = num('margin', 0, 50) ?? 10, kw = num('kw', 1, 50), usable = num('usable', 5, 200);
  if (km == null || kwh100 == null || kw == null || usable == null) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'bad request' });
  }
  if (limited(req, res, LIMITS.terugblik)) return undefined;
  const oncePerDay = String(req.query.phev ?? '') === '1';
  try {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const prices = await pricesForDay(today, async () => {
      const to = Date.parse(today + 'T00:00:00+02:00');
      const from = to - 366 * 24 * 3600_000;
      return byLocalDay(await hourlyPricesParallel(from, to));
    });
    const r = terugblik(prices, { kmPerYear: km, kwhPer100km: kwh100, marginPct: margin, chargeKw: kw, usableKwh: usable, oncePerDay });
    if (!r) return res.status(422).json({ error: 'Te weinig prijsdata om terug te rekenen.' });
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400');
    return res.status(200).json(r);
  } catch (e: any) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: e?.message ?? 'prijzen niet bereikbaar' });
  }
});
