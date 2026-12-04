// Start "Daily forecast" via workflow_dispatch. GitHub voert cron-schema's 3 tot 8 uur te laat uit,
// een dispatch start binnen seconden. Twee aanroepers:
//  * cron-job.org (de planner), met ?slot=weather of ?slot=prices
//      weather: na de nieuwe weermodelruns (00z en 12z), start altijd, behalve als er net al een run was
//      prices:  na de EPEX day-ahead uitslag, start alleen als de prijzen van morgen nog ontbreken
//               (dezelfde URL dient als herkansing een uur later)
//  * de Vercel-cron (vangnet, zonder slot): start alleen als de forecast verouderd is
// Authorization: Bearer CRON_SECRET (Vercel) of Bearer CRONJOB_ORG_SECRET (cron-job.org).
//
// Tweede taak in deze functie: ?job=backup-subs maakt de wekelijkse back-up van de pushabonnees
// (D32). Samen in één functie omdat het Hobby-plan van Vercel hooguit twaalf functies per deploy
// toestaat; vercel.json schrijft /api/cron/backup-subs hierheen.
//
// Derde taak: ?job=suppliers start de wekelijkse workflow Suppliers (maandag, Vercel-cron via de
// rewrite /api/cron/suppliers). Slaat over als deze week al een geslaagde run was.
//
// Vierde taak: ?job=dashboard&stap=snapshot|check|build start de workflow Dashboard (cron-job.org,
// 14:00 en 14:30 NL). Het vangnet van Vercel kijkt daarnaast of die workflow vandaag gedraaid heeft.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { ageHours, forecast } from '../_lib/forecast';
import { amsDayKey } from '../../src/time';
import { backupSubscribers } from '../_lib/backup';
import { report, withErrors } from '../_lib/report';
import { heartbeatAgeHours } from '../_lib/push';

const OWNER = 'mwassenburg';
const REPO = 'energy-app';
const WORKFLOW = 'daily.yml';
const MAX_AGE_HOURS = 6;
const RECENT_MINUTES = 30;

// Ankerdag die we verwachten na de EPEX-publicatie: de dag van morgen in NL-tijd.
// Kalenderdag, geen stap van 24 uur: op de klokwissel klopt dat laatste niet (zie src/time.ts).
function tomorrowNL(now: Date): string {
  return amsDayKey(1, now);
}

export default withErrors('api/cron/refresh', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');

  // D32: back-up van de pushabonnees. Hangt aan PUSH_SECRET, net als api/push/send.
  if (String(req.query.job ?? '') === 'backup-subs') {
    const pushSecrets = [process.env.PUSH_SECRET, process.env.CRON_SECRET].filter((s): s is string => !!s);
    if (!pushSecrets.length || !pushSecrets.some((s) => req.headers.authorization === `Bearer ${s}`)) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    return res.status(200).json(await backupSubscribers());
  }

  // CRON_SECRET stuurt Vercel zelf mee (vangnet-cron); CRONJOB_ORG_SECRET is de eigen sleutel van cron-job.org.
  const secrets = [process.env.CRON_SECRET, process.env.CRONJOB_ORG_SECRET].filter((s): s is string => !!s);
  if (secrets.length && !secrets.some((s) => req.headers.authorization === `Bearer ${s}`)) return res.status(401).json({ error: 'unauthorized' });

  if (String(req.query.job ?? '') === 'suppliers') return res.status(200).json(await dispatchSuppliers());
  if (String(req.query.job ?? '') === 'dashboard') return res.status(200).json(await dispatchDashboard(String(req.query.stap ?? '')));

  const slotParam = String(req.query.slot ?? '');
  const slot = slotParam === 'weather' || slotParam === 'prices' ? slotParam : 'safety-net';

  // D18: forecast.json is niet meer openbaar. De voorspelling van deze deploy is dezelfde die de
  // site serveert (de forecast-commit van de workflow zet de deploy aan), dus dit meet hetzelfde als
  // het ophalen van de live URL, zonder netwerkronde.
  const fc = forecast() as any;

  const now = new Date();
  const ageH = ageHours(fc);
  const anchor = String(fc.meta.anchor_day ?? '');
  const wanted = tomorrowNL(now);
  const hasTomorrow = anchor === wanted;
  const state: Record<string, unknown> = { slot, generated_at: fc.meta.generated_at, age_hours: Math.round(ageH * 10) / 10, anchor_day: anchor, expected_anchor_day: wanted };

  // D42: één keer per dag kijken of api/push/block nog wordt aangeroepen. Die route draait niet op
  // onze eigen planning maar op die van cron-job.org, en daar werd de job op 1 november na een reeks
  // fouten vanzelf uitgezet. De route was daarna weer gezond, dus niets gaf een fout; de meldingen
  // bleven alleen weg. Dit is het vangnet daarvoor, en het hangt bewust aan de Vercel-cron: als
  // cron-job.org helemaal stilvalt, blijft juist deze controle draaien.
  if (slot === 'safety-net') Object.assign(state, await checkBlockHeartbeat());
  if (slot === 'safety-net') Object.assign(state, await checkDashboardRan(now));

  let reason: string | null = null;
  if (slot === 'weather') {
    if (ageH * 60 > RECENT_MINUTES) reason = 'nieuwe weermodelrun';
  } else if (slot === 'prices') {
    if (!hasTomorrow) reason = 'prijzen van morgen ontbreken nog';
  } else if (ageH > MAX_AGE_HOURS || !hasTomorrow) {
    reason = 'forecast verouderd';
  }

  // Bronbewaking (backlog D6): de prijzen van morgen horen rond 13:00 NL binnen te zijn. Is dat bij de
  // herkansing van 14:10 (of later) nog niet zo, dan krijgen Mattijs en Joris een melding via ntfy.sh.
  // Topic staat in ALERT_NTFY_TOPIC; zonder topic wordt alleen gelogd.
  let alerted = false;
  if (slot === 'prices' && !hasTomorrow && hourNL(now) >= 14) {
    const src = fc.meta.price_source ?? 'onbekend'; // D18: de controledetails staan nu alleen intern
    alerted = await alert(`Prijzen van morgen (${wanted}) zijn om ${timeNL(now)} nog niet binnen. Laatste run ${fc.meta.generated_at.slice(0, 16)}, ankerdag ${anchor}, bron: ${src}. Kijk op /intern.`);
  }
  if (!reason) return res.status(200).json({ dispatched: false, reason: 'niet nodig, forecast is vers', alerted, ...state });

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
  if (gh.status !== 204) return res.status(502).json({ error: `workflow dispatch ${gh.status}`, detail: await gh.text(), alerted, ...state });
  return res.status(200).json({ dispatched: true, reason, alerted, ...state });
});

// D42: hoe lang geleden rondde api/push/block voor het laatst een run af? Hij hoort elk kwartier te
// draaien; na twee uur stilte is er iets mis met de aanroeper, niet met ons.
const BLOCK_SILENT_HOURS = 2;

async function checkBlockHeartbeat(): Promise<Record<string, unknown>> {
  let hours: number | null;
  try {
    hours = await heartbeatAgeHours('push-block');
  } catch (e) {
    await report('api/cron/refresh (hartslag lezen)', e);
    return { block_heartbeat: 'onbekend' };
  }
  if (hours != null && hours < BLOCK_SILENT_HOURS) return { block_heartbeat_hours: Math.round(hours * 10) / 10 };
  const sinds = hours == null ? 'nog nooit gedraaid sinds deze controle er is' : `${hours.toFixed(1)} uur geleden`;
  const alerted = await alert(
    `api/push/block is ${sinds} afgerond, terwijl hij elk kwartier hoort te draaien. Blokmelding, weekbericht en het seintje voor een laadplan gaan dus niet uit. Kijk in cron-job.org of de job "WattNu push blok" nog actief staat; die zet zichzelf uit na een reeks fouten.`,
    'WattNu: blokmeldingen staan stil',
  );
  return { block_heartbeat_hours: hours == null ? null : Math.round(hours * 10) / 10, block_heartbeat_alerted: alerted };
}

// Start Suppliers via workflow_dispatch, tenzij er de afgelopen vijf dagen al een geslaagde run was.
async function dispatchSuppliers(): Promise<Record<string, unknown>> {
  const token = process.env.GH_WORKFLOW_TOKEN;
  if (!token) return { dispatched: false, error: 'GH_WORKFLOW_TOKEN ontbreekt' };
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  };
  const base = `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/suppliers.yml`;
  const since = new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString().slice(0, 19) + 'Z';
  const runs = await fetch(`${base}/runs?status=success&created=>=${since}`, { headers });
  if (runs.ok && ((await runs.json()) as any).total_count > 0) return { dispatched: false, reason: 'deze week al een geslaagde run' };
  const gh = await fetch(`${base}/dispatches`, { method: 'POST', headers, body: JSON.stringify({ ref: 'main' }) });
  if (gh.status !== 204) {
    await alert(`Suppliers-workflow kon niet gestart worden (${gh.status}). Start hem handmatig in GitHub Actions.`, 'WattNu: leverancierscheck niet gestart');
    return { dispatched: false, error: `workflow dispatch ${gh.status}`, detail: await gh.text() };
  }
  return { dispatched: true };
}

function ghHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  };
}

// Start Dashboard via workflow_dispatch: de snapshot van concurrenten (14:00) of de controle (14:30).
async function dispatchDashboard(stapParam: string): Promise<Record<string, unknown>> {
  const stap = stapParam === 'snapshot' || stapParam === 'check' ? stapParam : 'build';
  const token = process.env.GH_WORKFLOW_TOKEN;
  if (!token) return { dispatched: false, error: 'GH_WORKFLOW_TOKEN ontbreekt' };
  const gh = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/dashboard.yml/dispatches`, {
    method: 'POST',
    headers: ghHeaders(token),
    body: JSON.stringify({ ref: 'main', inputs: { stap } }),
  });
  if (gh.status !== 204) {
    await alert(`De workflow Dashboard (${stap}) kon niet gestart worden (${gh.status}). De voorspellingen van concurrenten worden dan niet bewaard en zijn achteraf niet meer op te halen. Start hem handmatig in GitHub Actions.`, 'Stroomsignaal: dashboard niet gestart');
    return { dispatched: false, stap, error: `workflow dispatch ${gh.status}`, detail: await gh.text() };
  }
  return { dispatched: true, stap };
}

// Vangnet voor het dashboard: draait de workflow niet, dan meldt hij ook niets. Daarom kijkt de
// Vercel-cron (15:00 NL in de winter, 16:00 in de zomer) of er vandaag een geslaagde run was.
async function checkDashboardRan(now: Date): Promise<Record<string, unknown>> {
  const token = process.env.GH_WORKFLOW_TOKEN;
  if (!token) return { dashboard_run: 'onbekend (GH_WORKFLOW_TOKEN ontbreekt)' };
  try {
    const since = new Date(now.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 19) + 'Z';
    const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/dashboard.yml/runs?status=success&created=>=${since}&per_page=1`, { headers: ghHeaders(token) });
    if (!r.ok) return { dashboard_run: `onbekend (GitHub ${r.status})` };
    if (((await r.json()) as any).total_count > 0) return { dashboard_run: 'vandaag gedraaid' };
  } catch (e) {
    await report('api/cron/refresh (dashboard-run lezen)', e);
    return { dashboard_run: 'onbekend' };
  }
  const alerted = await alert(
    `De workflow Dashboard heeft de afgelopen drie uur niet met succes gedraaid (stand ${timeNL(now)}). De data van het dashboard is dus verouderd en de voorspellingen van concurrenten van vandaag zijn mogelijk niet bewaard. Kijk in cron-job.org of de jobs van 14:00 en 14:30 nog actief staan, en in GitHub Actions naar de laatste run.`,
    'Stroomsignaal: dashboarddata verouderd',
  );
  return { dashboard_run: 'niet gedraaid', dashboard_alerted: alerted };
}

function hourNL(now: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', hour: '2-digit', hour12: false }).format(now));
}
function timeNL(now: Date): string {
  return new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit' }).format(now);
}

// Melding naar een ntfy.sh-topic (gratis, zonder account; abonneren in de ntfy-app op je telefoon).
async function alert(message: string, title = 'WattNu: prijzen van morgen ontbreken'): Promise<boolean> {
  const topic = process.env.ALERT_NTFY_TOPIC;
  console.warn('[bronbewaking]', message);
  if (!topic) return false;
  try {
    const r = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: { Title: title, Priority: 'high', Tags: 'warning' },
      body: message,
    });
    return r.ok;
  } catch (e) {
    console.warn('[bronbewaking] ntfy mislukt', e);
    return false;
  }
}
