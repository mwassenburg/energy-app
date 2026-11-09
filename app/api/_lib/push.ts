// Pushmeldingen: abonnees in Upstash Redis (D39), berichten via web-push (VAPID).
import { createHash } from 'crypto';
import { Redis } from '@upstash/redis';
import { makePlan, type Hour, type Need, type Profile } from './planner';
import { allIn } from './pricing';
import { amsDayKey, amsLocalToMs } from '../../src/time';

export type Routine = { enabled: boolean; days: boolean[]; hour: number; mode: 'full' | 'target'; socTarget: number; socAssumed: number };
/** Alleen wat nodig is om een bericht te maken; geen kenteken, merk of adresgegevens. */
/** Backlog 44: melding kort voor het goedkoopste blok van de dag. days: ma..zo; night: ook tussen 23:00 en 07:00. */
export type BlockAlert = { enabled: boolean; hours: number; days: boolean[]; night?: boolean };
/** Backlog 52: seintje voordat je laadplan begint. leadMin: 15, 30 of 60. */
export type PlanAlert = { enabled: boolean; leadMin: number };
/** Alleen tijden van de komende plannen; geen auto- of persoonsgegevens. */
export type PlanTimes = { id: string; firstStartMs: number; firstEndMs: number; lastEndMs: number; deadlineMs: number; auto?: boolean };
export type PushSettings = { hasEV: boolean; routine: Routine; profile: Profile; alerts?: boolean; blockAlert?: BlockAlert; weekly?: boolean; planAlert?: PlanAlert; plans?: PlanTimes[] };
export type Subscriber = { sub: PushSubscriptionJSON; settings: PushSettings; createdAt: string; lastSent?: string; lastBlockSent?: string; lastWeeklySent?: string; planSent?: string[] };
type PushSubscriptionJSON = { endpoint: string; expirationTime?: number | null; keys: { p256dh: string; auth: string } };
type Forecast = { meta: { generated_at: string }; hours: Hour[]; quarters?: { time: string; price: number }[]; week_summary?: { lines: string[]; text: string } };

const TZ = 'Europe/Amsterdam';
export const idFor = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

// D39: abonnees staan als één Redis-hash `subs` (veld = id, waarde = JSON). Eerst stonden ze als
// losse bestanden in Vercel Blob, maar api/push/block leest ze elke 15 minuten en een Blob-list()
// telt als "advanced operation": ~2.900 per maand tegen een Hobby-limiet van 2.000. Op 1 november
// ging de store daardoor op slot (403 op alles, ook lezen) en vielen alle meldingen stil.
// Redis (Upstash, gratis 500k commando's per maand) is het juiste gereedschap voor kleine, vaak
// gelezen records: alles ophalen is één HGETALL.
const KEY = 'subs';
let client: Redis | undefined;
function redis(): Redis {
  if (client) return client;
  // De Vercel-integratie zet KV_REST_API_*; een los Upstash-account UPSTASH_REDIS_REST_*.
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('Redis niet gekoppeld: KV_REST_API_URL en KV_REST_API_TOKEN ontbreken');
  client = new Redis({ url, token, automaticDeserialization: false });
  return client;
}
const parse = (v: unknown): Subscriber | null => {
  if (typeof v !== 'string') return null;
  try { return JSON.parse(v) as Subscriber; } catch { return null; }
};

export async function saveSubscriber(s: Subscriber): Promise<void> {
  await redis().hset(KEY, { [idFor(s.sub.endpoint)]: JSON.stringify(s) });
}
export async function getSubscriber(endpoint: string): Promise<Subscriber | null> {
  return parse(await redis().hget<string>(KEY, idFor(endpoint)));
}
export async function deleteSubscriber(endpoint: string): Promise<void> {
  await redis().hdel(KEY, idFor(endpoint));
}
export async function loadSubscribers(): Promise<Subscriber[]> {
  const all = (await redis().hgetall<Record<string, string>>(KEY)) ?? {};
  return Object.values(all).map(parse).filter((s): s is Subscriber => !!s);
}

// D42: hartslag. api/push/block wordt niet door ons aangeroepen maar door cron-job.org, en die zet
// een job na herhaalde fouten zelf uit. Dat gebeurde op 1 november: de route was daarna allang weer
// gezond, maar er klopte niemand meer aan en de blokmeldingen bleven weg zonder één foutmelding.
// Een route die niets doet is stil; alleen een hartslag maakt dat zichtbaar. Elke geslaagde run
// schrijft hier een tijdstempel, en het vangnet in api/cron/refresh kijkt er één keer per dag naar.
const BEAT = (name: string) => `beat:${name}`;

export async function touchHeartbeat(name: string): Promise<void> {
  // Ruim langer dan het alarm (26 uur), zodat een verlopen sleutel nooit zelf het alarm veroorzaakt.
  try { await redis().set(BEAT(name), new Date().toISOString(), { ex: 14 * 86400 }); } catch { /* een gemiste hartslag mag de run niet breken */ }
}

/** Uren sinds de laatste geslaagde run, of null als er nog nooit een hartslag was. */
export async function heartbeatAgeHours(name: string): Promise<number | null> {
  const v = await redis().get<string>(BEAT(name));
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? (Date.now() - t) / 3600_000 : null;
}

// ---- tijd in NL, zonder afhankelijkheid van de server-tijdzone
function nlParts(d = new Date()) {
  const s = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return s.replace(' ', 'T'); // YYYY-MM-DDTHH:MM
}
function dayKey(offset: number): string {
  return amsDayKey(offset); // kalenderdagen, geen stappen van 24 uur (klokwissel)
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

// ---- Backlog 35: waarschuwing bij negatieve of hoge prijzen (in het dagelijkse bericht, zodra de prijzen van morgen er zijn)
// Hoog = jouw prijs minstens HIGH_MIN per kWh én minstens HIGH_FACTOR keer het gemiddelde van de komende dagen. Afstellen na testen.
export const HIGH_MIN = 0.40;
export const HIGH_FACTOR = 1.35;
const ct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} ct`;
type Alert = { kind: 'negatief' | 'hoog'; title: string; line: string };
/** Langste aaneengesloten blok uren dat aan `test` voldoet. */
function longestRun(hs: Hour[], test: (h: Hour) => boolean): { i: number; n: number } | null {
  let best: { i: number; n: number } | null = null;
  for (let i = 0; i < hs.length; i++) {
    if (!test(hs[i])) continue;
    let j = i; while (j + 1 < hs.length && test(hs[j + 1])) j++;
    if (!best || j - i + 1 > best.n) best = { i, n: j - i + 1 };
    i = j;
  }
  return best;
}
export function priceAlert(fc: Forecast, key: string, supplier: string, now = nlParts()): Alert | null {
  const hs = fc.hours.filter((h) => h.time.startsWith(key) && h.time.slice(0, 16) > now && h.source === 'epex');
  if (!hs.length) return null;
  const when = dayWord(key);
  const span = (r: { i: number; n: number }) => `${hhmm(hs[r.i].time)} tot ${String((parseInt(hhmm(hs[r.i].time), 10) + r.n) % 24).padStart(2, '0')}:00`;
  const neg = longestRun(hs, (h) => h.price < 0);
  if (neg) {
    const low = Math.min(...hs.slice(neg.i, neg.i + neg.n).map((h) => h.price));
    return {
      kind: 'negatief',
      title: `${when[0].toUpperCase()}${when.slice(1)} negatieve stroomprijs ${span(neg)}`,
      line: `De beursprijs zakt ${when} onder nul (laagste ${ct(low)}). Je betaalt dan vooral belasting en opslag, ongeveer ${ct(allIn(low, supplier))} per kWh: ideaal voor de auto, de was en de vaatwasser.`,
    };
  }
  const future = fc.hours.filter((h) => h.time.slice(0, 16) > now).map((h) => allIn(h.price, supplier));
  const mean = future.reduce((a, b) => a + b, 0) / Math.max(1, future.length);
  const limit = Math.max(HIGH_MIN, HIGH_FACTOR * mean);
  const high = longestRun(hs, (h) => allIn(h.price, supplier) >= limit);
  if (high) {
    const top = Math.max(...hs.slice(high.i, high.i + high.n).map((h) => allIn(h.price, supplier)));
    return {
      kind: 'hoog',
      title: `${when[0].toUpperCase()}${when.slice(1)} dure stroom ${span(high)}`,
      line: `${when[0].toUpperCase()}${when.slice(1)} van ${span(high)} kost stroom tot ${ct(top)} per kWh. Laat de auto, de droger en de vaatwasser dan uit.`,
    };
  }
  return null;
}

/** Eén bericht per abonnee per dag: het routineplan als er een routine is, anders het goedkoopste venster van morgen. */
export function composeMessage(fc: Forecast, s: PushSettings, now = nlParts()): Message | null {
  const p = s.profile;
  const dl = s.hasEV ? nextRoutineDeadline(s.routine, now) : null;
  if (dl) {
    const hoursToDl = (amsLocalToMs(dl) - Date.now()) / 3600000;
    if (hoursToDl <= 30) {
      const need: Need = { mode: s.routine.mode, socNow: s.routine.socAssumed, socTarget: s.routine.socTarget, km: 0, kwh: 0 };
      const plan = makePlan(fc.hours, now, dl, need, p, fc.quarters);
      if (plan.feasible && plan.windows.length) {
        const w = plan.windows.slice(0, 2).map((x) => `${fmtMs(x.startMs)} tot ${fmtMs(x.endMs)}`).join(' en ');
        const first = plan.windows[0];
        const forecastNote = plan.containsForecast ? ' Deels op verwachte prijzen.' : '';
        const tomorrowKey = fc.hours.some((h) => h.time.startsWith(dayKey(1)) && h.source === 'epex') ? dayKey(1) : dayKey(0);
        const alert = s.alerts === false ? null : priceAlert(fc, tomorrowKey, p.supplier ?? 'generic', now);
        return {
          title: `Laden ${dayWord(iso(first.startMs).slice(0, 10))} ${w}`,
          body: `${plan.needKwh.toFixed(0)} kWh voor ${eur(plan.cost)}, ${eur(plan.saving)} goedkoper dan direct laden. Zet je autotimer op ${fmtMs(first.startMs)}.${forecastNote}${alert ? ` ${alert.line}` : ''}`,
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
  const alert = s.alerts === false ? null : priceAlert(fc, key, sup, now);
  if (alert) {
    return {
      title: alert.title,
      body: `${alert.line} Goedkoopste 3 uur: ${span(c.i)}, gemiddeld ${eur(allIn(c.mean, sup))} per kWh.`,
      tag: `alert-${key}`, url: '/?tab=tomorrow',
    };
  }
  return {
    title: `Goedkoopst ${dayWord(key)} ${span(c.i)}`,
    body: `Gemiddeld ${eur(allIn(c.mean, sup))} per kWh. Duurst ${span(e.i)}, ${eur(allIn(e.mean, sup))}. Was, vaatwasser of auto: plan ze in het groene venster.`,
    tag: `day-${key}`, url: '/?tab=tomorrow',
  };
}
function iso(ms: number): string { return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)).replace(' ', 'T'); }
function fmtMs(ms: number): string { return iso(ms).slice(11, 16); }

// ---- Backlog 44: "goedkoopste blok begint over 30 minuten". Wordt elke 15 minuten aangeroepen (api/push/block);
// stuurt als het goedkoopste blok van vandaag (over de hele dag, echte prijzen) tussen 15 en 45 minuten na nu begint.
export const BLOCK_LEAD_MIN = 30;
export function blockMessage(fc: Forecast, s: PushSettings, now = nlParts()): Message | null {
  const b = s.blockAlert;
  if (!b?.enabled) return null;
  const n = Math.min(3, Math.max(1, Math.round(b.hours || 3)));
  const key = now.slice(0, 10);
  const dow = (new Date(key + 'T12:00:00').getDay() + 6) % 7;
  if (!b.days?.[dow]) return null;
  const hs = fc.hours.filter((h) => h.time.startsWith(key) && h.source === 'epex');
  if (hs.length < 23) return null;
  let best = -1, bm = Infinity;
  for (let i = 0; i + n <= hs.length; i++) { let t = 0; for (let j = i; j < i + n; j++) t += hs[j].price; if (t / n < bm) { bm = t / n; best = i; } }
  if (best < 0) return null;
  const start = hs[best].time;
  const startH = parseInt(start.slice(11, 13), 10);
  if (!b.night && (startH >= 23 || startH < 7)) return null;
  const minutesTo = (new Date(start).getTime() - Date.now()) / 60000;
  if (minutesTo < BLOCK_LEAD_MIN - 15 || minutesTo > BLOCK_LEAD_MIN + 15) return null;
  const sup = s.profile.supplier ?? 'generic';
  const end = `${String((startH + n) % 24).padStart(2, '0')}:00`;
  return {
    title: `Over ${Math.round(minutesTo)} minuten begint het goedkoopste blok`,
    body: `${hhmm(start)} tot ${end}, gemiddeld ${eur(allIn(bm, sup))} per kWh. Zet de was, de vaatwasser of de auto aan.`,
    tag: `block-${key}`, url: '/?tab=today',
  };
}

// ---- Backlog 47: weekbericht op zondagavond, uit forecast.json.week_summary (gemaakt door het model).
export function weeklyMessage(fc: Forecast, s: PushSettings, now = nlParts()): Message | null {
  if (!s.weekly) return null;
  const ws = fc.week_summary;
  if (!ws?.lines?.length) return null;
  const key = now.slice(0, 10);
  if (new Date(key + 'T12:00:00').getDay() !== 0) return null;  // zondag
  const hm = now.slice(11, 16);
  if (hm < '19:00' || hm >= '20:00') return null;
  return { title: 'Zo ziet de stroomweek eruit', body: ws.lines.join(' '), tag: `week-${key}`, url: '/?tab=week' };
}

// ---- Backlog 52: "jouw laadplan begint". Wordt elke 15 minuten aangeroepen (api/push/block).
// Plannen komen van de app (pushSettings.plans); voor een routine zonder plan in de app rekent de server zelf het plan.
// Nachtplannen (eerste venster begint tussen 23:00 en 07:00): om 22:00 "sluit de auto vanavond aan".
// Zelfde regel als planAlertAt in src/plans.ts; wijzig ze samen.
export function planAlertAt(firstStartMs: number, leadMin: number): { atMs: number; night: boolean } {
  const local = fmtMs(firstStartMs);
  const h = parseInt(local.slice(0, 2), 10), m = parseInt(local.slice(3, 5), 10);
  if (h >= 23 || h < 7) {
    const minutesAfter22 = (h >= 23 ? h - 22 : h + 2) * 60 + m;
    return { atMs: firstStartMs - minutesAfter22 * 60000, night: true };
  }
  return { atMs: firstStartMs - leadMin * 60000, night: false };
}
/** Hoe ruim de kwartierlijkse aanroep mag vóórlopen: een seintje van 30 minuten komt zo tussen 23 en 37 minuten van tevoren. */
export const PLAN_ALERT_SLACK_MIN = 7;

type PlanCandidate = { key: string; firstStartMs: number; firstEndMs: number; lastEndMs: number; nWindows: number };
function planCandidates(fc: Forecast, s: PushSettings, now: string): PlanCandidate[] {
  const out: PlanCandidate[] = (s.plans ?? []).map((p) => ({ key: `p-${p.id}`, firstStartMs: p.firstStartMs, firstEndMs: p.firstEndMs, lastEndMs: p.lastEndMs, nWindows: p.firstEndMs === p.lastEndMs ? 1 : 2 }));
  // Routine: het eerstvolgende routinemoment, als de app daar (nog) geen plan voor doorgaf.
  const dl = s.hasEV ? nextRoutineDeadline(s.routine, now) : null;
  if (dl) {
    const dlMs = amsLocalToMs(dl);
    const covered = (s.plans ?? []).some((p) => Math.abs(p.deadlineMs - dlMs) < 3600000);
    if (!covered && (dlMs - Date.now()) / 3600000 <= 30) {
      const need: Need = { mode: s.routine.mode, socNow: s.routine.socAssumed, socTarget: s.routine.socTarget, km: 0, kwh: 0 };
      const plan = makePlan(fc.hours, now, dl, need, s.profile, fc.quarters);
      if (plan.feasible && plan.windows.length) {
        const w = plan.windows;
        out.push({ key: `r-${dl}`, firstStartMs: w[0].startMs, firstEndMs: w[0].endMs, lastEndMs: w[w.length - 1].endMs, nWindows: w.length });
      }
    }
  }
  return out.sort((a, b) => a.firstStartMs - b.firstStartMs);
}

/** Het seintje dat nu weg moet (hooguit één per aanroep), met de sleutel om dubbel sturen te voorkomen. */
export function planStartMessage(fc: Forecast, s: PushSettings, sent: string[] = [], now = nlParts(), nowMs = Date.now()): { msg: Message; key: string } | null {
  if (!s.hasEV || s.planAlert?.enabled === false) return null;
  const lead = [15, 30, 60].includes(s.planAlert?.leadMin ?? 30) ? (s.planAlert?.leadMin ?? 30) : 30;
  for (const c of planCandidates(fc, s, now)) {
    if (sent.includes(c.key) || c.firstStartMs <= nowMs) continue;
    const { atMs, night } = planAlertAt(c.firstStartMs, lead);
    if (nowMs < atMs - PLAN_ALERT_SLACK_MIN * 60000) continue;
    const start = fmtMs(c.firstStartMs), end = fmtMs(c.firstEndMs);
    const more = c.nWindows > 1 ? ` Daarna nog een blok, klaar om ${fmtMs(c.lastEndMs)}.` : '';
    if (night) {
      const startH = parseInt(start.slice(0, 2), 10);
      const when = startH >= 23 ? `vanavond om ${start}` : `vannacht om ${start}`;
      return {
        key: c.key,
        msg: { title: 'Sluit de auto vanavond aan', body: `Je laadplan begint ${when} en loopt tot ${end}.${more} Hang de auto voor het slapen aan de lader en zet je autotimer op ${start}.`, tag: `planstart-${c.key}`, url: '/?tab=plan' },
      };
    }
    const mins = Math.max(1, Math.round((c.firstStartMs - nowMs) / 60000));
    return {
      key: c.key,
      msg: { title: `Over ${mins} minuten begint je laadplan`, body: `Laden van ${start} tot ${end}.${more} Hang de auto aan de lader, of zet je autotimer op ${start}.`, tag: `planstart-${c.key}`, url: '/?tab=plan' },
    };
  }
  return null;
}
