// Zaptec Portal API (api.zaptec.com, swagger op /swagger/v1/swagger.json, gelezen 15 okt 2026).
// Inloggen gaat met de gebruikersnaam en het wachtwoord van het Zaptec-account (OAuth
// password grant); die staan als ZAPTEC_USERNAME en ZAPTEC_PASSWORD in de Vercel-omgeving
// en komen nooit in de app terecht. De laadsessies leveren per interval een energiepunt
// (bij deze laadpaal op het hele uur); die punten verdelen we over de klokuren, zodat elk
// uur precies de kWh krijgt die in dat uur naar de auto ging.
//
// Twee dingen die de swagger niet vertelt en de praktijk wel (gemeten 15 okt 2026):
//  * de velden komen in PascalCase terug (Data, Energy, EnergyDetails), niet in camelCase;
//  * StartDateTime en EndDateTime komen zonder tijdzone en zijn UTC, EnergyDetails.Timestamp
//    heeft wel een offset. Date.parse zou het eerste als lokale tijd lezen, vandaar parseMs.
const BASE = 'https://api.zaptec.com';

export type Charger = { id: string; name: string; installationId: string | null; online: boolean | null };
export type Session = {
  id: string;
  charger: string | null;
  chargerId: string | null;
  user: string | null;
  startMs: number;
  endMs: number;
  energy: number; // kWh volgens de sessie zelf
  details: { ms: number; energy: number }[];
};
/**
 * Een stukje laden: van..tot in ms sinds 1970 met de kWh die er in dat stukje ging.
 * `est` staat aan als de begrenzing een schatting is (uit een samengevouwen interval).
 */
export type Slice = { from: number; to: number; kwh: number; est?: true };

/** Veld uit een Zaptec-antwoord, ongeacht of het in camelCase of PascalCase staat. */
function f<T>(o: any, name: string): T | undefined {
  if (o == null) return undefined;
  const v = o[name] ?? o[name[0].toUpperCase() + name.slice(1)];
  return v as T | undefined;
}

/** Zaptec-tijd naar ms. Zonder offset is het UTC; Date.parse zou het lokaal lezen. */
export function parseMs(s?: string | null): number {
  if (!s) return NaN;
  return Date.parse(/([zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`);
}

let cached: { token: string; expires: number } | null = null;

/** Bearer-token, hergebruikt zolang het geldig is (warme functie-instantie). */
export async function token(): Promise<string> {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const username = process.env.ZAPTEC_USERNAME;
  const password = process.env.ZAPTEC_PASSWORD;
  if (!username || !password) throw new Error('ZAPTEC_USERNAME of ZAPTEC_PASSWORD ontbreekt in de omgeving.');
  const r = await fetch(`${BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'password', username, password }).toString(),
  });
  if (!r.ok) throw new Error(`Zaptec-inloggen mislukt (${r.status}).`);
  const j = (await r.json()) as { access_token?: string; expires_in?: number };
  if (!j.access_token) throw new Error('Zaptec gaf geen token terug.');
  cached = { token: j.access_token, expires: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return cached.token;
}

async function get<T>(path: string, params: Record<string, string | number | boolean | undefined>): Promise<T> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const r = await fetch(`${BASE}${path}?${q}`, { headers: { Authorization: `Bearer ${await token()}`, Accept: 'application/json' } });
  if (r.status === 401) { cached = null; throw new Error('Zaptec wees het token af (401).'); }
  if (!r.ok) throw new Error(`Zaptec ${path} gaf ${r.status}.`);
  return (await r.json()) as T;
}

export async function chargers(): Promise<Charger[]> {
  const j = await get<unknown>('/api/chargers', { PageSize: 50 });
  const rows = f<any[]>(j, 'data') ?? [];
  return rows.map((c) => ({
    id: String(f<string>(c, 'id')),
    name: f<string>(c, 'name') ?? f<string>(c, 'deviceId') ?? String(f<string>(c, 'id')),
    installationId: f<string>(c, 'installationId') ?? null,
    online: f<boolean>(c, 'isOnline') ?? null,
  }));
}

/** Laadsessies met energiepunten (DetailLevel=1), over alle pagina's. */
export async function sessions(fromMs: number, toMs: number, chargerId?: string): Promise<Session[]> {
  const out: Session[] = [];
  // Ruim een dag marge: een sessie die vóór het venster begon kan uren binnen het venster hebben.
  const From = new Date(fromMs - 36 * 3600_000).toISOString();
  const To = new Date(toMs + 3600_000).toISOString();
  for (let page = 0; page < 20; page++) {
    const j = await get<unknown>('/api/chargehistory', {
      From, To, ChargerId: chargerId, DetailLevel: 1,
      SortProperty: 'StartDateTime', SortDescending: true, PageSize: 100, PageIndex: page,
    });
    const rows = f<any[]>(j, 'data') ?? [];
    for (const s of rows) {
      const startMs = parseMs(f<string>(s, 'startDateTime'));
      const endMs = parseMs(f<string>(s, 'commitEndDateTime') ?? f<string>(s, 'endDateTime')) || startMs;
      out.push({
        id: String(f<string>(s, 'id')),
        charger: f<string>(s, 'deviceName') ?? f<string>(s, 'deviceId') ?? null,
        chargerId: f<string>(s, 'chargerId') ?? null,
        user: f<string>(s, 'userFullName') ?? f<string>(s, 'userEmail') ?? null,
        startMs, endMs,
        energy: Number(f<number>(s, 'energy') ?? 0),
        details: (f<any[]>(s, 'energyDetails') ?? [])
          .map((d) => ({ ms: parseMs(f<string>(d, 'timestamp')), energy: Number(f<number>(d, 'energy') ?? 0) }))
          .filter((d) => Number.isFinite(d.ms) && Number.isFinite(d.energy)),
      });
    }
    if (!rows.length || page + 1 >= (f<number>(j, 'pages') ?? 1)) break;
  }
  return out;
}

/**
 * De energiepunten van één sessie als stukjes laden. Zaptec levert per punt de energie van het
 * interval dat op dat tijdstip eindigt (het eerste punt staat op de starttijd en is 0). Sommige
 * firmwares leveren in plaats daarvan een oplopende meterstand; welke van de twee het is leiden
 * we af uit het sessietotaal, zodat beide goed uitpakken.
 */
export function slices(s: Session): Slice[] {
  const pts = s.details.slice().sort((a, b) => a.ms - b.ms);

  if (!pts.length) {
    // Geen detailpunten (oude firmware): de sessie gelijkmatig over haar looptijd.
    if (!(s.endMs > s.startMs) || !(s.energy > 0)) return [];
    return [{ from: s.startMs, to: s.endMs, kwh: s.energy }];
  }

  const sum = pts.reduce((a, p) => a + p.energy, 0);
  const last = pts[pts.length - 1].energy;
  const monotone = pts.every((p, i) => i === 0 || p.energy >= pts[i - 1].energy);
  // Meterstand: loopt op, het laatste punt is zelf ongeveer het sessietotaal en de som ligt daar
  // ruim boven. Anders: energie per interval.
  const cumulative = monotone && s.energy > 0 && Math.abs(last - s.energy) < Math.abs(sum - s.energy) && sum > s.energy * 1.2;

  const steps = pts.slice(1).map((p, i) => p.ms - pts[i].ms).filter((d) => d > 0);
  const step = steps.length ? steps.slice().sort((a, b) => a - b)[Math.floor(steps.length / 2)] : 300_000;

  const ruw: Slice[] = [];
  for (let i = 0; i < pts.length; i++) {
    const to = pts[i].ms;
    const prev = i > 0 ? pts[i - 1].ms : Math.min(Number.isFinite(s.startMs) ? s.startMs : to - step, to);
    const kwh = cumulative ? pts[i].energy - (i > 0 ? pts[i - 1].energy : 0) : pts[i].energy;
    if (kwh > 0 && to > prev) ruw.push({ from: prev, to, kwh });
  }
  return ruw.map((x) => (x.to - x.from > COARSE_MS ? tegenVermogen(x, vermogen(ruw)) : x));
}

/** Het sterkste gemeten uurvermogen van een sessie (kW), uit de stukjes die wél fijn gemeld zijn. */
function vermogen(ruw: Slice[]): number {
  const fijn = ruw.filter((x) => x.to - x.from <= COARSE_MS && x.to > x.from).map((x) => x.kwh / ((x.to - x.from) / 3600_000));
  return fijn.length ? Math.max(...fijn) : NaN;
}

/**
 * Een samengevouwen interval opnieuw plaatsen. In zo'n interval is maar een deel van de tijd
 * geladen (gemeten over 60 dagen: 25 van de 39 bevatten 0 kWh, en de rest ongeveer 10,5 kWh —
 * bij een paal die 10,8 kW doet dus zo'n uur laden in een venster van vier uur). Uitsmeren over
 * het hele interval zet de kWh dan in de verkeerde uren, en die schelen in prijs.
 *
 * We leggen de energie daarom tegen het einde van het interval, met het vermogen dat in dezelfde
 * sessie gemeten is: na zo'n interval loopt het laden in het eerstvolgende gemeten uur op vol
 * vermogen door, dus het laden sloot op dat uur aan. Lukt dat niet (geen fijn gemeten uur, of het
 * zou langer duren dan het interval), dan blijft het uitsmeren over het hele interval.
 * Hoe dan ook blijft het een schatting: `est` gaat aan.
 */
function tegenVermogen(x: Slice, kW: number): Slice {
  if (!Number.isFinite(kW) || kW <= 0) return { ...x, est: true };
  const duur = (x.kwh / kW) * 3600_000;
  if (!(duur > 0) || duur >= x.to - x.from) return { ...x, est: true };
  return { from: x.to - duur, to: x.to, kwh: x.kwh, est: true };
}

/**
 * Verdeelt de stukjes over klokuren: sleutel is het begin van het uur in ms (UTC).
 *
 * Meestal levert de laadpaal een punt per heel uur en valt een stukje dus binnen één uur.
 * Staat de auto stil, dan vouwt Zaptec de stille uren samen in één punt (gemeten: 23:00 tot
 * 03:00 in één keer, 10,5 kWh). Binnen zo'n interval is niet te zien wanneer er geladen is,
 * dus verdelen we het gelijkmatig en houden we bij hoeveel kWh zo geschat is: die uren mogen
 * in de app niet als harde meting voorbijkomen.
 */
export const COARSE_MS = 70 * 60_000; // langer dan ruim een uur: de laadpaal vouwde uren samen

export function hourly(all: Slice[]): Map<number, { kwh: number; est: number }> {
  const H = 3600_000;
  const out = new Map<number, { kwh: number; est: number }>();
  for (const s of all) {
    const span = s.to - s.from;
    if (span <= 0) continue;
    const geschat = s.est === true || span > COARSE_MS;
    for (let h = Math.floor(s.from / H) * H; h < s.to; h += H) {
      const overlap = Math.min(s.to, h + H) - Math.max(s.from, h);
      if (overlap <= 0) continue;
      const kwh = (s.kwh * overlap) / span;
      const cur = out.get(h) ?? { kwh: 0, est: 0 };
      out.set(h, { kwh: cur.kwh + kwh, est: cur.est + (geschat ? kwh : 0) });
    }
  }
  return out;
}

/** ISO-tijd met de offset van Europe/Amsterdam, zoals forecast.json die ook gebruikt. */
export function amsterdamIso(ms: number): string {
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date(ms)).reduce<Record<string, string>>((a, x) => (x.type === 'literal' ? a : { ...a, [x.type]: x.value }), {});
  const hour = p.hour === '24' ? '00' : p.hour; // en-GB geeft middernacht soms als 24
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +hour, +p.minute, +p.second);
  const offMin = Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000);
  const sign = offMin < 0 ? '-' : '+';
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${hour}:${p.minute}:${p.second}${sign}${pad(offMin / 60)}:${pad(offMin % 60)}`;
}
