// De interne pagina: inloggen op de server (D19) en het interne deel van de voorspelling ophalen (D18).
//
// Vroeger stond de hash van de code in de app-bundel en ging de code zelf mee naar /api/zaptec.
// Nu stuurt de app de code één keer naar /api/intern/login, krijgt een sessie van 12 uur terug en
// gebruikt alleen die. De code staat niet meer in de bundel en wordt ook niet bewaard.
import { apiUrl } from './device';
import { loadRaw, save } from './store';
import type { InternForecast } from './types';

const KEY = 'wattnu.intern.session';
type Session = { token: string; until: number };

export function session(): string | null {
  const s = loadRaw<Session>(KEY);
  return s && s.token && s.until > Date.now() ? s.token : null;
}
export function forget(): void {
  save(KEY, { token: '', until: 0 });
}

/** Code naar de server; bij goedkeuring staat de sessie klaar. Gooit een Error met de serverboodschap. */
export async function login(code: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch(apiUrl('/api/intern/login'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.trim().toLowerCase() }),
    });
  } catch {
    throw new Error('De server is nu niet bereikbaar.');
  }
  const j = (await r.json().catch(() => ({}))) as { token?: string; ttlHours?: number; error?: string };
  if (!r.ok || !j.token) throw new Error(j.error ?? `Inloggen mislukt (${r.status}).`);
  save(KEY, { token: j.token, until: Date.now() + (j.ttlHours ?? 12) * 3600_000 });
}

/** `fetch` naar een interne route, met de sessie erbij. 401 betekent: opnieuw inloggen. */
export async function internFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = session();
  const headers = new Headers(init.headers as HeadersInit | undefined);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const r = await fetch(apiUrl(path), { ...init, headers, cache: 'no-store' });
  if (r.status === 401) forget();
  return r;
}

export async function internForecast(): Promise<InternForecast> {
  let r: Response;
  try {
    r = await internFetch('/api/intern/forecast');
  } catch {
    throw new Error('De interne cijfers zijn nu niet op te halen.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string })?.error ?? `Ophalen mislukt (${r.status}).`);
  return j as InternForecast;
}
