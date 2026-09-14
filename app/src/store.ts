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
  auto?: boolean; // made by the routine
  need?: { mode: string; socNow: number; socTarget: number; km: number; kwh: number };
};
