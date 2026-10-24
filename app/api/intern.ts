// De interne pagina op de server: inloggen (D19) en de interne cijfers (D18).
//
// Twee ingangen in één functie, want het Hobby-plan van Vercel staat hooguit twaalf functies per
// deploy toe en we zaten er met losse routes boven. De URL's blijven wel los: vercel.json schrijft
// /api/intern/login en /api/intern/forecast naar deze route met ?action=.
//
//   POST /api/intern/login      { code } -> { token, ttlHours }
//     Wat er mis was: de code stond als ongezouten SHA-256 in de app-bundel. Een korte code is dan
//     offline te kraken zonder dat wij er iets van merken. Nu staat de hash alleen op de server
//     (INTERN_CODE_SHA256), wordt hij in constante tijd vergeleken, mag je het hooguit vijf keer per
//     minuut per IP proberen, en krijg je daarna een ondertekende sessie van 12 uur.
//
//   GET  /api/intern/forecast   -> het interne deel van de voorspelling
//     De meting tegenover WattWanneer (hun voorwaarden verbieden doorlevering), de volledige
//     gezondheidscontroles en de details van de trefzekerheid. Staat niet in dist/.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { internForecast } from './_lib/forecast';
import { LIMITS, limited } from './_lib/ratelimit';
import { codeMatches, issue, requireIntern, tokensEnabled } from './_lib/token';
import { report, withErrors } from './_lib/report';

export default withErrors('api/intern', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const action = String(req.query.action ?? '');

  if (action === 'login') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    if (limited(req, res, LIMITS.internLogin)) {
      await report('api/intern/login', new Error('te veel inlogpogingen'), { path: '/api/intern/login' });
      return undefined;
    }
    if (!tokensEnabled()) {
      return res.status(503).json({ error: 'De server kan geen sessies ondertekenen: zet DEVICE_TOKEN_SECRET in de Vercel-omgeving (zie docs/draaiboek.md).' });
    }
    if (!codeMatches((req.body ?? {}).code)) return res.status(401).json({ error: 'Die code klopt niet.' });
    return res.status(200).json({ token: issue('i'), ttlHours: 12 });
  }

  if (action === 'forecast') {
    if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
    if (limited(req, res, LIMITS.intern)) return undefined;
    if (!requireIntern(req, res)) return undefined;
    return res.status(200).json(internForecast());
  }

  return res.status(404).json({ error: 'onbekende interne route' });
});
