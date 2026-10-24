// Toegangscode van /intern op de server controleren (D19).
//
// Wat er mis was: de code stond als ongezouten SHA-256 in de app-bundel. Een korte code is dan
// offline te kraken, zonder dat wij er iets van merken. Nu staat de hash alleen op de server
// (INTERN_CODE_SHA256), wordt hij in constante tijd vergeleken, mag je het hooguit vijf keer per
// minuut per IP proberen, en krijg je daarna een kortlevende ondertekende sessie van 12 uur.
// De code zelf gaat na het inloggen nergens meer mee; /api/zaptec en /api/intern/forecast kijken
// naar de sessie.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { LIMITS, limited } from '../_lib/ratelimit';
import { codeMatches, issue, tokensEnabled } from '../_lib/token';
import { report, withErrors } from '../_lib/report';

export default withErrors('api/intern/login', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (limited(req, res, LIMITS.internLogin)) {
    await report('api/intern/login', new Error('te veel inlogpogingen'), { path: '/api/intern/login' });
    return undefined;
  }
  if (!tokensEnabled()) {
    return res.status(503).json({ error: 'De server kan geen sessies ondertekenen: zet DEVICE_TOKEN_SECRET in de Vercel-omgeving (zie docs/draaiboek.md).' });
  }
  const code = (req.body ?? {}).code;
  if (!codeMatches(code)) return res.status(401).json({ error: 'Die code klopt niet.' });
  return res.status(200).json({ token: issue('i'), ttlHours: 12 });
});
