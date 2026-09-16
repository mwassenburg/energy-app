// Vangnet voor de dagelijkse run: GitHub voert cron-schema's soms uren te laat uit (zie daily.yml).
// Deze Vercel-cron kijkt of de live forecast vers genoeg is en start anders zelf "Daily forecast".
// Hobby-plan: één cron per dag met tot 59 minuten speling, dus dit is een vangnet, geen planner.
import type { VercelRequest, VercelResponse } from '@vercel/node';

const OWNER = 'mwassenburg';
const REPO = 'energy-app';
const WORKFLOW = 'daily.yml';
const MAX_AGE_HOURS = 6;

// Ankerdag die we verwachten: de dag van morgen in NL-tijd (de run publiceert morgenprijzen).
function tomorrowNL(now: Date): string {
  const nl = new Date(now.getTime() + 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(nl);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
  const fr = await fetch(`https://${host}/forecast.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!fr.ok) return res.status(502).json({ error: `forecast ${fr.status}` });
  const fc = await fr.json();

  const now = new Date();
  const ageH = (now.getTime() - new Date(fc.meta.generated_at).getTime()) / 3600000;
  const anchor = String(fc.meta.anchor_day ?? '');
  const wanted = tomorrowNL(now);
  const stale = ageH > MAX_AGE_HOURS || anchor !== wanted;
  const state = { generated_at: fc.meta.generated_at, age_hours: Math.round(ageH * 10) / 10, anchor_day: anchor, expected_anchor_day: wanted };

  if (!stale) return res.status(200).json({ dispatched: false, reason: 'forecast is vers', ...state });

  const token = process.env.GH_WORKFLOW_TOKEN;
  if (!token) return res.status(500).json({ error: 'GH_WORKFLOW_TOKEN ontbreekt', ...state });

  const gh = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
    },
    // send_push blijft uit: de meldingen horen bij de eigen 12:53-run, niet bij dit vangnet.
    body: JSON.stringify({ ref: 'main', inputs: { send_push: 'false' } }),
  });
  if (gh.status !== 204) return res.status(502).json({ error: `workflow dispatch ${gh.status}`, detail: await gh.text(), ...state });
  return res.status(200).json({ dispatched: true, reason: 'forecast verouderd, Daily forecast gestart', ...state });
}
