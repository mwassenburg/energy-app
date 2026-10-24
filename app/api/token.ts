// Apparaattoken uitgeven (D21). Anoniem, zonder inloggen: de app vraagt er bij de eerste start een
// aan en bewaart hem op het toestel. Daarna gaat hij mee naar /api/forecast en /api/plan, zodat het
// rate limit per apparaat telt en de voorspelling niet meer met één verzoek in bulk op te halen is.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { LIMITS, limited } from './_lib/ratelimit';
import { issue, tokensEnabled } from './_lib/token';
import { withErrors } from './_lib/report';

export default withErrors('api/token', (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'POST of GET' });
  if (limited(req, res, LIMITS.token)) return undefined;
  if (!tokensEnabled()) return res.status(200).json({ token: null, required: false });
  const token = issue('d');
  return res.status(200).json({ token, required: true, ttlDays: 30 });
});
