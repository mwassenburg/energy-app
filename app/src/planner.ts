// Laadplan: profieltypes en de aanroep van de server-planner (api/plan.ts). De planlogica zelf
// draait als Vercel Function en zit niet in de app-bundel.
import type { Hour } from './types';
import { SUPPLIERS } from './lib';
import { apiFetch } from './device';
import type { Need } from './need';
import type { SolarCalib } from './ijkdag';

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
  solarMode?: 'panels' | 'wp' | 'planes'; // eenvoudig: aantal panelen per richting; geavanceerd: Wp per richting; nauwkeurig: per dakvlak
  solarPanels?: SolarByDir; // aantal panelen
  solarWp?: SolarByDir; // vermogen in Wp
  solarPlanes?: SolarPlane[]; // per dakvlak: panelen, Wp per paneel, richting en helling
  solarMaxKw?: number; // plafond van de omvormer(s) in kW; 0 of leeg = geen plafond
  solarLat?: number; solarLon?: number; solarPlace?: string; // locatie van de panelen (uit de postcode, afgerond op ca. 1 km)
  // Backlog 64: de postcode zelf, alleen op dit toestel. Nodig om later de netbeheerder en de
  // nettarieven te kunnen opzoeken (21); naar de server gaat niet meer dan de afgeronde locatie.
  // Dit herziet het besluit bij 39 om de postcode helemaal niet te bewaren.
  postcode?: string;
  solarCalib?: SolarCalib; // IJkdag: ijking op de opbrengst per uur van één dag, alleen op dit toestel
  sohPct?: number; // accugezondheid: bruikbaar = batteryKwh × soh
  marginPct?: number; // extra kWh bovenop de behoefte (laadverlies ±10% + onzekerheid)
  plate?: string; // kenteken (RDW)
  make?: string; model?: string; year?: number | null; rangeKm?: number | null; // uit RDW, niet handmatig
  kmPerYear?: number; // backlog 57: kilometers per jaar, voor de terugblik "wat had slim laden opgeleverd"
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
/** Eén dakvlak. Richting als kompasgraden: noord 0, oost 90, zuid 180, west 270. Helling in graden (0 = plat). */
export type SolarPlane = { panels: number; wpPerPanel: number; azimuth: number; tilt: number };
export const DIR_AZIMUTH: Record<keyof SolarByDir, number> = { noord: 0, oost: 90, zuid: 180, west: 270 };
export const DEFAULT_TILT = 35; // gangbare dakhelling als de gebruiker niets opgeeft
/** Alle dakvlakken als Wp, kompasrichting en helling, ongeacht de invoermodus. */
export function solarPlaneWp(p: Profile): { wp: number; azimuth: number; tilt: number }[] {
  if (!p.hasSolar) return [];
  if (p.solarMode === 'planes') {
    return (p.solarPlanes ?? []).map((x) => ({ wp: x.panels * x.wpPerPanel, azimuth: x.azimuth, tilt: x.tilt })).filter((x) => x.wp > 0);
  }
  const wp = solarWp(p);
  return SOLAR_DIRS.filter((d) => wp[d] > 0).map((d) => ({ wp: wp[d], azimuth: DIR_AZIMUTH[d], tilt: DEFAULT_TILT }));
}
/** Dakvlakken voorstellen op basis van de eenvoudige invoer, bij overstappen naar Per dakvlak. */
export function planesFromSimple(p: Profile): SolarPlane[] {
  const n = { ...EMPTY_SOLAR, ...(p.solarPanels ?? {}) };
  const planes = SOLAR_DIRS.filter((d) => n[d] > 0).map((d) => ({ panels: n[d], wpPerPanel: WP_PER_PANEL, azimuth: DIR_AZIMUTH[d], tilt: DEFAULT_TILT }));
  return planes.length ? planes : [{ panels: 10, wpPerPanel: WP_PER_PANEL, azimuth: 180, tilt: DEFAULT_TILT }];
}
export function connectionKwFor(phases: number, amps: number): number { return Math.round(phases * amps * 0.23 * 10) / 10; }
export const DEFAULT_PROFILE: Profile = { supplier: 'generic', batteryKwh: 60, kwhPer100km: 18, chargeKw: 11, connectionKw: 17.3, phases: 3, amps: 25, sohPct: 100, marginPct: 10, householdKw: 1, hasSolar: false, quarterPlanning: false };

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

// De behoefteberekening staat in src/need.ts: één bron voor de app en de server (D20).
export { usableKwh, fullRangeKm, rawNeedKwh, needKwh, defaultChargeKw, isPhev, PHEV_KWH } from './need';
export type { Mode, Need } from './need';

/** De ijkdag (ingevulde opbrengsten) blijft op het toestel; de planner heeft hem niet nodig. */
function withoutCalib(p: Profile): Profile {
  const { solarCalib: _c, ...rest } = p; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest;
}

/** Vraagt het laadplan aan de server (D20: de planner staat alleen daar). Met het apparaattoken (D21). */
export async function requestPlan(hours: Hour[], nowIso: string, deadlineIso: string, need: Need, p: Profile, quarters?: { time: string; price: number }[]): Promise<Plan> {
  const from = nowIso.slice(0, 13);
  const body = {
    hours: hours.filter((h) => h.time.slice(0, 13) >= from && h.time < deadlineIso),
    quarters: p.quarterPlanning ? (quarters ?? []).filter((q) => q.time.slice(0, 13) >= from && q.time < deadlineIso) : [],
    now: nowIso, deadline: deadlineIso, need, profile: withoutCalib(p),
  };
  let r: Response;
  try {
    r = await apiFetch('/api/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('De planner is nu niet bereikbaar. Controleer je verbinding en probeer het opnieuw.');
  }
  if (r.status === 429) throw new Error('Even te veel plannen achter elkaar. Probeer het over een minuut opnieuw.');
  if (!r.ok) throw new Error(`De planner gaf een fout (${r.status}). Probeer het zo nog eens.`);
  return r.json();
}

export function supplierName(id: string): string { return SUPPLIERS[id]?.name ?? id; }
