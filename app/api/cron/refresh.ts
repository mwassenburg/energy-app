// Start "Daily forecast" via workflow_dispatch. GitHub voert cron-schema's 3 tot 8 uur te laat uit,
// een dispatch start binnen seconden. Twee aanroepers:
//  * cron-job.org (de planner), met ?slot=weather of ?slot=prices
//      weather: na de nieuwe weermodelruns (00z en 12z), start altijd, behalve als er net al een run was
//      prices:  na de EPEX day-ahead uitslag, start alleen als de prijzen van morgen nog ontbreken
//               (dezelfde URL dient als herkansing een uur later)
//  * de Vercel-cron (vangnet, zonder slot): start alleen als de forecast verouderd is
// Authorization: Bearer CRON_SECRET (Vercel) of Bearer CRONJOB_ORG_SECRET (cron-job.org).
import type { VercelRequest, VercelResponse } from '@vercel/node';

const OWNER = 'mwassenburg';
const REPO = 'energy-app';
const WORKFLOW = 'daily.yml';
const MAX_AGE_HOURS = 6;
const RECENT_MINUTES = 30;

// Ankerdag die we verwachten na de EPEX-publicatie: de dag van morgen in NL-tijd.
function tomorrowNL(now: Date): string {
  const nl = new Date(now.getTime() + 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(nl);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  // CRON_SECRET stuurt Vercel zelf mee (vangnet-cron); CRONJOB_ORG_SECRET is de eigen sleutel van cron-job.org.
  const secrets = [process.env.CRON_SECRET, process.env.CRONJOB_ORG_SECRET].filter((s): s is string => !!s);
  if (secrets.length && !secrets.some((s) => req.headers.authorization === `Bearer ${s}`)) return res.status(401).json({ error: 'unauthorized' });

  const slotParam = String(req.query.slot ?? '');
  const slot = slotParam === 'weather' || slotParam === 'prices' ? slotParam : 'safety-net';

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
  const fr = await fetch(`https://${host}/forecast.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!fr.ok) return res.status(502).json({ error: `forecast ${fr.status}` });
  const fc = await fr.json();

  const now = new Date();
  const ageH = (now.getTime() - new Date(fc.meta.generated_at).getTime()) / 3600000;
  const anchor = String(fc.meta.anchor_day ?? '');
  const wanted = tomorrowNL(now);
  const hasTomorrow = anchor === wanted;
  const state = { slot, generated_at: fc.meta.generated_at, age_hours: Math.round(ageH * 10) / 10, anchor_day: anchor, expected_anchor_day: wanted };

  let reason: string | null = null;
  if (slot === 'weather') {
    if (ageH * 60 > RECENT_MINUTES) reason = 'nieuwe weermodelrun';
  } else if (slot === 'prices') {
    if (!hasTomorrow) reason = 'prijzen van morgen ontbreken nog';
  } else if (ageH > MAX_AGE_HOURS || !hasTomorrow) {
    reason = 'forecast verouderd';
  }
  if (!reason) return res.status(200).json({ dispatched: false, reason: 'niet nodig, forecast is vers', ...state });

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
    // Pushmeldingen regelt de workflow zelf: die gaan uit zodra een run voor het eerst de prijzen van morgen heeft.
    body: JSON.stringify({ ref: 'main', inputs: { send_push: 'false', slot } }),
  });
  if (gh.status !== 204) return res.status(502).json({ error: `workflow dispatch ${gh.status}`, detail: await gh.text(), ...state });
  return res.status(200).json({ dispatched: true, reason, ...state });
}
