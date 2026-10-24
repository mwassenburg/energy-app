// Tiny persistent store: localStorage on web, in-memory fallback elsewhere (swap for AsyncStorage on native later).
const mem: Record<string, string> = {};
function get(key: string): string | null {
  try { if (typeof localStorage !== 'undefined') return localStorage.getItem(key); } catch {}
  return mem[key] ?? null;
}
function set(key: string, value: string) {
  try { if (typeof localStorage !== 'undefined') { localStorage.setItem(key, value); return; } } catch {}
  mem[key] = value;
}
export function load<T>(key: string, fallback: T): T {
  const raw = get(key);
  if (!raw) return fallback;
  try { return { ...fallback, ...JSON.parse(raw) } as T; } catch { return fallback; }
}
/** Rauwe waarde zonder samenvoegen met een standaardwaarde; null als er niets staat of het onleesbaar is. */
export function loadRaw<T>(key: string): T | null {
  const raw = get(key);
  if (!raw) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}
export function loadList<T>(key: string): T[] {
  const raw = get(key);
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function save(key: string, value: unknown) { set(key, JSON.stringify(value)); }

export type LedgerEntry = {
  id: string; createdAt: string; deadlineMs: number; needKwh: number; supplier: string;
  plannedCost: number; naiveCost: number; plannedSaving: number; containsForecast: boolean;
  windows: { startMs: number; endMs: number; kwh: number; forecast?: boolean }[];
  status: 'planned' | 'charged' | 'skipped';
  realisedSaving: number | null;
  realised?: Realised; // gemeten bij de laadpaal; ontbreekt zolang realisedSaving een verwachting is
  auto?: boolean; // made by the routine
  need?: { mode: string; socNow: number; socTarget: number; km: number; kwh: number };
};

/**
 * Wat de laadpaal werkelijk meldde voor één plan (api/zaptec.ts). Zolang dit veld ontbreekt is
 * realisedSaving de besparing die het plan voorspelde, niet een meting.
 */
export type Realised = {
  source: 'zaptec';
  at: string;            // wanneer gemeten
  user: string | null;   // wiens sessies zijn geteld (null = alle gebruikers van de laadpaal)
  kwh: number;           // gemeten kWh in en rond het plan
  cost: number;          // wat die kWh kostten tegen de echte uurprijs
  hours: number;         // aantal uren met een harde meting
  estKwh: number;        // kWh in dezelfde periode die Zaptec over de uren verdeelde (geen harde meting)
  estCost: number;
  estSaving: number;     // besparing die daar nog bij zou komen als je die uren meetelt
  missingPrice: boolean; // van minstens één uur was de beursprijs niet op te halen
};
