// Kenteken opzoeken bij de RDW. D30: was een open doorgeefluik; nu met een rate limit per IP en een
// korte cache, zodat één script ons niet bij de RDW laat opvallen of de Vercel-rekening opdrijft.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { lookupPlate } from './_lib/rdw';
import { LIMITS, limited } from './_lib/ratelimit';
import { withErrors } from './_lib/report';

type Cached = { at: number; info: Awaited<ReturnType<typeof lookupPlate>> };
const cache = new Map<string, Cached>();
const CACHE_MS = 6 * 3600_000; // voertuiggegevens veranderen zelden
const MAX_KEYS = 500;

export default withErrors('api/car', async (req: VercelRequest, res: VercelResponse) => {
  const k = String(req.query.kenteken ?? '');
  if (!/^[A-Za-z0-9-]{6,8}$/.test(k)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Een Nederlands kenteken heeft 6 tekens.' });
  }
  if (limited(req, res, LIMITS.car)) return undefined;
  const key = k.replace(/-/g, '').toUpperCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).json(hit.info);
  }
  try {
    const info = await lookupPlate(k);
    if (cache.size > MAX_KEYS) cache.clear();
    cache.set(key, { at: Date.now(), info });
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.status(200).json(info);
  } catch (e: any) {
    const msg: string = e?.message ?? 'Ophalen mislukt.';
    const status = /niet gevonden|6 tekens/.test(msg) ? 404 : 502;
    res.setHeader('Cache-Control', 'no-store');
    return res.status(status).json({ error: status === 502 ? 'RDW is nu niet bereikbaar. Probeer het later of vul de velden zelf in.' : msg });
  }
});
