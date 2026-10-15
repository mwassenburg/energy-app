// Laadgeschiedenis van de Zaptec-laadpaal. Het inloggen gebeurt op de server (api/zaptec.ts);
// de app stuurt alleen de interne toegangscode mee en krijgt uren, kWh en kosten terug.
import { API_URL } from './lib';

export type ZaptecHour = { time: string; kwh: number; price: number | null; allIn: number | null; cost: number | null; est?: true };
export type ZaptecSession = { id: string; start: string; end: string | null; kwh: number; user: string | null; detailPoints: number };
export type ZaptecUser = { name: string | null; kwh: number; sessions: number };
export type ZaptecReport = {
  charger: string | null;
  from: string; to: string; days: number;
  fromMs: number; toMs: number;
  supplier: string; supplierName: string;
  user: string | null;      // op wiens sessies de uren zijn gefilterd (null = alle gebruikers)
  users: ZaptecUser[];      // iedereen die in deze periode op de laadpaal laadde
  hours: ZaptecHour[];
  sessions: ZaptecSession[]; // altijd alle sessies, ook die van anderen
  totals: { kwh: number; cost: number; avgAllIn: number | null; hours: number; estKwh: number };
  priceError: string | null;
};

/** `user` leeg = alle gebruikers; anders alleen de sessies van die naam (de laadpaal is gedeeld). */
export async function loadCharging(code: string, days: number, supplier: string, user = ''): Promise<ZaptecReport> {
  const q = new URLSearchParams({ code, days: String(days), supplier, user });
  let r: Response;
  try { r = await fetch(`${API_URL}/api/zaptec?${q}`, { cache: 'no-store' }); } catch { throw new Error('De laadpaal is nu niet bereikbaar. Controleer je verbinding.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any)?.error ?? `Ophalen mislukt (${r.status}).`);
  return j as ZaptecReport;
}

/** Uren bij elkaar per kalenderdag (ISO-datum), nieuwste dag eerst. */
export function byDay(hours: ZaptecHour[]): { date: string; kwh: number; cost: number; hours: ZaptecHour[] }[] {
  const map = new Map<string, ZaptecHour[]>();
  for (const h of hours) {
    const d = h.time.slice(0, 10);
    map.set(d, [...(map.get(d) ?? []), h]);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, hs]) => ({
      date,
      kwh: hs.reduce((a, h) => a + h.kwh, 0),
      cost: hs.reduce((a, h) => a + (h.cost ?? 0), 0),
      hours: hs.slice().sort((a, b) => a.time.localeCompare(b.time)),
    }));
}
