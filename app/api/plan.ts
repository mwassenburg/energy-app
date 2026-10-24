// De laadplanner (D20): één bron, alleen hier. De kopie in de app-bundel is er niet meer; de app
// stuurt deadline, behoefte en profiel hierheen en krijgt het plan terug. Rate limit per apparaat,
// zodat de planner geen gratis API wordt. Gevolg: plannen werkt niet offline; voor deze app
// acceptabel.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { makePlan, type Hour, type Need, type Profile } from './_lib/planner';
import { LIMITS, clientIp, limited } from './_lib/ratelimit';
import { limitKey, requireDevice } from './_lib/token';
import { withErrors } from './_lib/report';

const MAX_HOURS = 24 * 10;
const MAX_QUARTERS = 4 * 24 * 3;

export default withErrors('api/plan', (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (limited(req, res, LIMITS.plan, limitKey(req, clientIp(req)))) return undefined;
  if (!requireDevice(req, res)) return undefined;
  const b = req.body ?? {};
  const hours = b.hours as Hour[] | undefined, need = b.need as Need | undefined, profile = b.profile as Profile | undefined;
  if (!Array.isArray(hours) || hours.length > MAX_HOURS || !need || !profile || typeof b.now !== 'string' || typeof b.deadline !== 'string') {
    return res.status(400).json({ error: 'bad request' });
  }
  const quarters = Array.isArray(b.quarters) ? (b.quarters as { time: string; price: number }[]).slice(0, MAX_QUARTERS) : undefined;
  return res.status(200).json(makePlan(hours, b.now, b.deadline, need, profile, quarters));
});
