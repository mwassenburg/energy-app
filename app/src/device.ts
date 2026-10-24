// Anoniem apparaattoken (D21) en de aanroep van onze eigen API.
//
// De voorspelling en de planner zitten achter een ondertekend token dat de app zelf ophaalt bij
// /api/token: geen inloggen, geen account, niets persoonlijks erin. Het staat op dit toestel en
// gaat 30 dagen mee. Loopt hij af of wordt hij geweigerd, dan haalt `apiFetch` er één keer een
// nieuwe en probeert het opnieuw.
//
// Waarom: de hele weekvoorspelling was met één verzoek op te halen, terwijl onze waarde juist in
// dag +2 tot +7 zit. Met een token per apparaat en een rate limit per token is bulkhergebruik
// handwerk per apparaat in plaats van één curl.
import { load, save } from './store';

export const API_BASE = (process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/$/, '');

type Stored = { token: string | null; at: number };
const KEY = 'wattnu.device';
const REFRESH_MS = 20 * 24 * 3600_000; // ruim voor de 30 dagen van de server

let memo: Stored | null = null;
let inflight: Promise<string | null> | null = null;

export const apiUrl = (path: string) => `${API_BASE}${path}`;

function stored(): Stored {
  if (!memo) memo = load<Stored>(KEY, { token: null, at: 0 });
  return memo;
}

/** Vraagt een nieuw token aan. Mislukt dat, dan gaan we zonder verder: de server valt dan terug op een rate limit per IP. */
async function fetchToken(): Promise<string | null> {
  try {
    const r = await fetch(apiUrl('/api/token'), { method: 'POST' });
    if (!r.ok) return null;
    const j = (await r.json()) as { token?: string | null };
    const token = typeof j.token === 'string' ? j.token : null;
    memo = { token, at: Date.now() };
    save(KEY, memo);
    return token;
  } catch {
    return null;
  }
}

/** Het huidige token; vraagt er een aan als er geen is of hij oud is. Parallelle aanroepen delen één verzoek. */
export async function deviceToken(force = false): Promise<string | null> {
  const s = stored();
  if (!force && s.token && Date.now() - s.at < REFRESH_MS) return s.token;
  if (!inflight) inflight = fetchToken().finally(() => { inflight = null; });
  return inflight;
}

/**
 * `fetch` naar onze eigen API met het apparaattoken erbij. Een 401 met `need: "device-token"`
 * betekent dat het token verlopen is: dan één keer een nieuw token en opnieuw proberen.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const send = async (token: string | null) => {
    const headers = new Headers(init.headers as HeadersInit | undefined);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return fetch(apiUrl(path), { ...init, headers });
  };
  let r = await send(await deviceToken());
  if (r.status === 401) {
    const fresh = await deviceToken(true);
    if (fresh) r = await send(fresh);
  }
  return r;
}
