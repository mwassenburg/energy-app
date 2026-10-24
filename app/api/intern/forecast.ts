// Het interne deel van de voorspelling (D18): de meting tegenover WattWanneer, de volledige
// gezondheidscontroles en de details van de trefzekerheid. Staat niet in dist/ en dus niet
// openbaar; alleen met een geldige sessie van /api/intern/login (D19).
//
// Waarom achter de server: de voorwaarden van WattWanneer verbieden doorlevering, en wij
// publiceerden hun cijfers in een open bestand dat iedereen kon ophalen.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { internForecast } from '../_lib/forecast';
import { LIMITS, limited } from '../_lib/ratelimit';
import { requireIntern } from '../_lib/token';
import { withErrors } from '../_lib/report';

export default withErrors('api/intern/forecast', (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  if (limited(req, res, LIMITS.intern)) return undefined;
  if (!requireIntern(req, res)) return undefined;
  return res.status(200).json(internForecast());
});
