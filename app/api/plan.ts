import type { VercelRequest, VercelResponse } from '@vercel/node';
import { makePlan, type Hour, type Need, type Profile } from './_lib/planner';

const MAX_HOURS = 24 * 10;
const MAX_QUARTERS = 4 * 24 * 3;

export default function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const b = req.body ?? {};
  const hours = b.hours as Hour[] | undefined, need = b.need as Need | undefined, profile = b.profile as Profile | undefined;
  if (!Array.isArray(hours) || hours.length > MAX_HOURS || !need || !profile || typeof b.now !== 'string' || typeof b.deadline !== 'string') {
    return res.status(400).json({ error: 'bad request' });
  }
  const quarters = Array.isArray(b.quarters) ? (b.quarters as { time: string; price: number }[]).slice(0, MAX_QUARTERS) : undefined;
  try {
    return res.status(200).json(makePlan(hours, b.now, b.deadline, need, profile, quarters));
  } catch (e: any) {
    return res.status(500).json({ error: e?.message ?? 'plan failed' });
  }
}
