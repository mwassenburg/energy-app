// Laadplan: profieltypes en de aanroep van de server-planner (api/plan.ts). De planlogica zelf
// draait als Vercel Function en zit niet in de app-bundel.
import type { Hour } from './types';
import { SUPPLIERS } from './lib';

export type Profile = {
  supplier: string;
  batteryKwh: number;
  kwhPer100km: number;
  chargeKw: number; // AC-laadvermogen van de auto/laadpaal
  connectionKw: number; // afgeleid van phases × amps × 230 V (3x25A = 17.3 kW)
  phases?: 1 | 3; // aansluiting thuis
  amps?: number; // aansluiting thuis, per fase
  householdKw: number; // gelijktijdig huishoudelijk verbruik (piekcheck)
  hasSolar: boolean;
  solarMode?: 'panels' | 'wp'; // eenvoudig: aantal panelen per richting; geavanceerd: Wp per richting
  solarPanels?: SolarByDir; // aantal panelen
  solarWp?: SolarByDir; // vermogen in Wp
  sohPct?: number; // accugezondheid: bruikbaar = batteryKwh × soh
  marginPct?: number; // extra kWh bovenop de behoefte (laadverlies ±10% + onzekerheid)
  plate?: string; // kenteken (RDW)
  make?: string; model?: string; year?: number | null; rangeKm?: number | null; // uit RDW, niet handmatig
  quarterPlanning?: boolean; // geavanceerd: plan op kwartierprijzen (vandaag/morgen), zinvol bij kwartierfacturering (Tibber, ANWB)
};
export type SolarByDir = { zuid: number; oost: number; west: number; noord: number };
export const SOLAR_DIRS: (keyof SolarByDir)[] = ['zuid', 'oost', 'west', 'noord'];
export const WP_PER_PANEL = 430; // gangbaar paneel 2024-2026
export const EMPTY_SOLAR: SolarByDir = { zuid: 0, oost: 0, west: 0, noord: 0 };
/** Wp per richting zoals de planner het gaat gebruiken, ongeacht de invoermodus. */
export function solarWp(p: Profile): SolarByDir {
  if (!p.hasSolar) return EMPTY_SOLAR;
  if (p.solarMode === 'wp') return { ...EMPTY_SOLAR, ...(p.solarWp ?? {}) };
  const n = { ...EMPTY_SOLAR, ...(p.solarPanels ?? {}) };
  return { zuid: n.zuid * WP_PER_PANEL, oost: n.oost * WP_PER_PANEL, west: n.west * WP_PER_PANEL, noord: n.noord * WP_PER_PANEL };
}
export function connectionKwFor(phases: number, amps: number): number { return Math.round(phases * amps * 0.23 * 10) / 10; }
export const DEFAULT_PROFILE: Profile = { supplier: 'generic', batteryKwh: 60, kwhPer100km: 18, chargeKw: 11, connectionKw: 17.3, phases: 3, amps: 25, sohPct: 100, marginPct: 10, householdKw: 1, hasSolar: false, quarterPlanning: false };

export type Mode = 'full' | 'target' | 'km' | 'kwh';
export type Need = { mode: Mode; socNow: number; socTarget: number; km: number; kwh: number };
export type PlanHour = Hour & { priceIn: number; kwh: number; dur: number };
export type Window = { startMs: number; endMs: number; kwh: number; avgPrice: number; forecast: boolean; hours: PlanHour[] };
export type Plan = {
  needKwh: number; chargeKw: number; nHours: number;
  hours: PlanHour[]; windows: Window[];
  cost: number; naiveCost: number; saving: number; savingPct: number;
  containsForecast: boolean; feasible: boolean; reason?: string;
  knownAlternative?: { cost: number; saving: number; windows: Window[] } | null;
  usedKnownInstead: boolean;
  peakWarning?: string | null;
};

// ---------------------------------------------------------------------------------------------
// Behoefte in kWh. Deze functies staan letterlijk ook in api/_lib/planner.ts (de server rekent het
// plan). Wijzig ze altijd samen; tests/planner-parity.test.ts controleert dat beide hetzelfde rekenen.
// ---------------------------------------------------------------------------------------------
export function usableKwh(p: Profile): number { return p.batteryKwh * ((p.sohPct ?? 100) / 100); }
/** Kilometers die een volle, bruikbare accu oplevert (voor de tekst "meer dan een volle accu"). */
export function fullRangeKm(p: Profile): number { return p.kwhPer100km > 0 ? (usableKwh(p) * 100) / p.kwhPer100km : 0; }
/** Behoefte vóór de marge, begrensd op wat de accu kan bevatten (km en kWh kunnen daar overheen vragen). */
export function rawNeedKwh(n: Need, p: Profile): { kwh: number; capped: boolean } {
  const cap = usableKwh(p);
  let raw: number;
  if (n.mode === 'kwh') raw = Math.max(0, n.kwh);
  else if (n.mode === 'km') raw = (Math.max(0, n.km) * p.kwhPer100km) / 100;
  else {
    const target = n.mode === 'full' ? 100 : n.socTarget;
    raw = Math.max(0, (cap * (target - n.socNow)) / 100);
  }
  const capped = (n.mode === 'kwh' || n.mode === 'km') && raw > cap + 1e-9;
  return { kwh: capped ? cap : raw, capped };
}
export function needKwh(n: Need, p: Profile): number {
  const margin = 1 + (p.marginPct ?? 10) / 100; // laadverlies + marge, ook op km en kWh
  return rawNeedKwh(n, p).kwh * margin;
}
/** Standaard laadvermogen bij een nieuwe auto: plug-in hybrides (kleine accu) laden thuis meestal op 3,7 kW. */
export function defaultChargeKw(batteryKwh: number): number { return batteryKwh < 20 ? 3.7 : 11; }

const PLAN_API = `${(process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/$/, '')}/api/plan`;

/** Vraagt het laadplan aan de server. Gooit een Error met een leesbare melding als de planner niet bereikbaar is. */
export async function requestPlan(hours: Hour[], nowIso: string, deadlineIso: string, need: Need, p: Profile, quarters?: { time: string; price: number }[]): Promise<Plan> {
  const from = nowIso.slice(0, 13);
  const body = {
    hours: hours.filter((h) => h.time.slice(0, 13) >= from && h.time < deadlineIso),
    quarters: p.quarterPlanning ? (quarters ?? []).filter((q) => q.time.slice(0, 13) >= from && q.time < deadlineIso) : [],
    now: nowIso, deadline: deadlineIso, need, profile: p,
  };
  let r: Response;
  try {
    r = await fetch(PLAN_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('De planner is nu niet bereikbaar. Controleer je verbinding en probeer het opnieuw.');
  }
  if (!r.ok) throw new Error(`De planner gaf een fout (${r.status}). Probeer het zo nog eens.`);
  return r.json();
}

export function supplierName(id: string): string { return SUPPLIERS[id]?.name ?? id; }
