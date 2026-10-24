// De voorspelling voor de app (D21). Vervangt het openbare forecast.json: dat was met één verzoek
// in bulk op te halen, terwijl onze waarde juist in dag +2 tot +7 zit. Nu achter een anoniem
// apparaattoken (/api/token) en een rate limit per apparaat.
//
// Scrapen blijft mogelijk — wat je toont kun je altijd kopiëren — maar het wordt handwerk per
// apparaat in plaats van één curl. Wat het scherm toont gaat er onverkort door: de exacte uren
// waarderen testers juist (daarom geen dagdelen in plaats van uren).
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { forecast } from './_lib/forecast';
import { LIMITS, clientIp, limited } from './_lib/ratelimit';
import { limitKey, requireDevice } from './_lib/token';
import { withErrors } from './_lib/report';

const LICENSE = 'Beursprijzen: Bundesnetzagentur | SMARD.de (CC BY 4.0), via Energy-Charts (Fraunhofer ISE). '
  + 'De voorspelling (source "forecast") is eigen werk van WattNu; overnemen of doorleveren alleen met toestemming.';

export default withErrors('api/forecast', (req: VercelRequest, res: VercelResponse) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ error: 'GET only' });
  }
  if (limited(req, res, LIMITS.forecast, limitKey(req, clientIp(req)))) return undefined;
  if (!requireDevice(req, res)) return undefined;
  const doc = forecast();
  // Geen CDN-cache: het antwoord hangt aan het apparaattoken en de edge-cache kijkt niet naar de
  // Authorization-header. De app bewaart het antwoord zelf op het toestel (zie src/lib.ts), dus dit
  // kost één functieaanroep per keer dat de app opengaat, niet per scherm.
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-License', LICENSE);
  return res.status(200).json({ ...doc, license: LICENSE });
});
