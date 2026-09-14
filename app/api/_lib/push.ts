// Pushmeldingen: abonnees in Vercel Blob (privé), berichten via web-push (VAPID).
import { createHash } from 'crypto';
import { put, get, del, list } from '@vercel/blob';
import { makePlan, type Hour, type Need, type Profile } from './planner';
import { allIn } from './pricing';

export type Routine = { enabled: boolean; days: boolean[]; hour: number; mode: 'full' | 'target'; socTarget: number; socAssumed: number };
/** Alleen wat nodig is om een bericht te maken; geen kenteken, merk of adresgegevens. */
export type PushSettings = { hasEV: boolean; routine: Routine; profile: Profile };
export type Subscriber = { sub: PushSubscriptionJSON; settings: PushSettings; createdAt: string; lastSent?: string };
type PushSubscriptionJSON = { endpoint: string; expirationTime?: number | null; keys: { p256dh: string; auth: string } };
type Forecast = { meta: { generated_at: string }; hours: Hour[]; quarters?: { time: string; price: number }[] };

const TZ = 'Europe/Amsterdam';
export const idFor = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
const path = (id: string) => `subs/${id}.json`;

export async function saveSubscriber(s: Subscriber): Promise<void> {
  await put(path(idFor(s.sub.endpoint)), JSON.stringify(s), { access: 'private', allowOverwrite: true, contentType: 'application/json' });
}
export async function deleteSubscriber(endpoint: string): Promise<void> {
  await del(path(idFor(endpoint)));
}
export async function loadSubscribers(): Promise<Subscriber[]> {
  const out: Subscriber[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: 'subs/', cursor, limit: 500 });
    for (const b of page.blobs) {
      const r = await get(b.pathname, { access: 'private' });
      if (r && r.statusCode === 200) out.push(JSON.parse(await new Response(r.stream).text()));
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

// ---- tijd in NL, zonder afhankelijkheid van de server-tijdzone
function nlParts(d = new Date()) {
  const s = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return s.replace(' ', 'T'); // YYYY-MM-DDTHH:MM
}
function dayKey(offset: number): string {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function nextRoutineDeadline(r: Routine, now = nlParts()): string | null {
  if (!r.enabled || !r.days.some(Boolean)) return null;
  for (let d = 0; d < 8; d++) {
    const key = dayKey(d);
    const dow = (new Date(key + 'T12:00:00').getDay() + 6) % 7;
    if (!r.days[dow]) continue;
    const dl = `${key}T${String(r.hour).padStart(2, '0')}:00`;
    if (dl > now) return dl;
  }
  return null;
}
const hhmm = (iso: string) => iso.slice(11, 16);
const eur = (v: number) => `€ ${v.toFixed(2).replace('.', ',')}`;
const dayWord = (key: string) => (key === dayKey(0) ? 'vandaag' : key === dayKey(1) ? 'morgen' : new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, weekday: 'long' }).format(new Date(key + 'T12:00:00')));

export type Message = { title: string; body: string; tag: string; url: string };

/** Eén bericht per abonnee per dag: het routineplan als er een routine is, anders het goedkoopste venster van morgen. */
export function composeMessage(fc: Forecast, s: PushSettings, now = nlParts()): Message | null {
  const p = s.profile;
  const dl = s.hasEV ? nextRoutineDeadline(s.routine, now) : null;
  if (dl) {
    const sameDay = fc.hours.find((h) => h.time.startsWith(dl.slice(0, 10)));
    const hoursToDl = (new Date(`${dl}:00${sameDay ? sameDay.time.slice(19) : '+01:00'}`).getTime() - Date.now()) / 3600000;
    if (hoursToDl <= 30) {
      const need: Need = { mode: s.routine.mode, socNow: s.routine.socAssumed, socTarget: s.routine.socTarget, km: 0, kwh: 0 };
      const plan = makePlan(fc.hours, now, dl, need, p, fc.quarters);
      if (plan.feasible && plan.windows.length) {
        const w = plan.windows.slice(0, 2).map((x) => `${fmtMs(x.startMs)} tot ${fmtMs(x.endMs)}`).join(' en ');
        const first = plan.windows[0];
        const forecastNote = plan.containsForecast ? ' Deels op verwachte prijzen.' : '';
        return {
          title: `Laden ${dayWord(iso(first.startMs).slice(0, 10))} ${w}`,
          body: `${plan.needKwh.toFixed(0)} kWh voor ${eur(plan.cost)}, ${eur(plan.saving)} goedkoper dan direct laden. Zet je autotimer op ${fmtMs(first.startMs)}.${forecastNote}`,
          tag: `plan-${dl}`, url: '/?tab=plan',
        };
      }
    }
  }
  // Geen routine: goedkoopste en duurste 3 uur van morgen (of vandaag als morgen nog niet bekend is)
  const key = fc.hours.some((h) => h.time.startsWith(dayKey(1)) && h.source === 'epex') ? dayKey(1) : dayKey(0);
  const hs = fc.hours.filter((h) => h.time.startsWith(key) && h.time.slice(0, 16) > now);
  if (hs.length < 3) return null;
  const win = (sign: 1 | -1) => { let best = 0, bm = Infinity; for (let i = 0; i + 3 <= hs.length; i++) { const m = (sign * (hs[i].price + hs[i + 1].price + hs[i + 2].price)) / 3; if (m < bm) { bm = m; best = i; } } return { i: best, mean: sign * bm }; };
  const c = win(1), e = win(-1);
  const sup = p.supplier ?? 'generic';
  const H = (i: number) => parseInt(hhmm(hs[i].time).slice(0, 2), 10);
  const span = (i: number) => `${String(H(i)).padStart(2, '0')}:00 tot ${String((H(i) + 3) % 24).padStart(2, '0')}:00`;
  return {
    title: `Goedkoopst ${dayWord(key)} ${span(c.i)}`,
    body: `Gemiddeld ${eur(allIn(c.mean, sup))} per kWh. Duurst ${span(e.i)}, ${eur(allIn(e.mean, sup))}. Was, vaatwasser of auto: plan ze in het groene venster.`,
    tag: `day-${key}`, url: '/?tab=tomorrow',
  };
}
function iso(ms: number): string { return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)).replace(' ', 'T'); }
function fmtMs(ms: number): string { return iso(ms).slice(11, 16); }
