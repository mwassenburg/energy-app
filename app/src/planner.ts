// Laadplan: turn (deadline, need) into the cheapest feasible set of hours and € saved
// vs charging on plug-in. Greedy selection is optimal for a single load at constant kW.
import type { Hour } from './types';
import { allIn, SUPPLIERS } from './lib';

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

export function usableKwh(p: Profile): number { return p.batteryKwh * ((p.sohPct ?? 100) / 100); }
export function needKwh(n: Need, p: Profile): number {
  const margin = 1 + (p.marginPct ?? 10) / 100; // laadverlies + marge, ook op km en kWh
  if (n.mode === 'kwh') return Math.max(0, n.kwh) * margin;
  if (n.mode === 'km') return (n.km * p.kwhPer100km) / 100 * margin;
  const target = n.mode === 'full' ? 100 : n.socTarget;
  return Math.max(0, (usableKwh(p) * (target - n.socNow)) / 100) * margin;
}

export type PlanHour = Hour & { priceIn: number; kwh: number; dur: number }; // dur in hours (1 or 0.25)

/** Candidate slots: hourly by default; with quarter planning, known (EPEX) hours are replaced by
 *  their four 15-minute prices where available. Forecast hours always stay hourly. */
export function buildSlots(hours: Hour[], quarters: { time: string; price: number }[] | undefined, useQuarters: boolean, supplier: string): PlanHour[] {
  const out: PlanHour[] = [];
  const byHour = new Map<string, { time: string; price: number }[]>();
  if (useQuarters && quarters) for (const q of quarters) { const k = q.time.slice(0, 13); (byHour.get(k) ?? byHour.set(k, []).get(k)!).push(q); }
  for (const h of hours) {
    const qs = h.source === 'epex' ? byHour.get(h.time.slice(0, 13)) : undefined;
    if (qs && qs.length === 4) {
      for (const q of qs) out.push({ ...h, time: q.time, price: q.price, priceIn: allIn(q.price, supplier), kwh: 0, dur: 0.25 });
    } else {
      out.push({ ...h, priceIn: allIn(h.price, supplier), kwh: 0, dur: 1 });
    }
  }
  return out;
}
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

function select(cands: PlanHour[], need: number, kw: number): PlanHour[] | null {
  // cheapest slots first until the need is covered; the last slot may be partial
  const sorted = [...cands].sort((a, b) => a.priceIn - b.priceIn || a.time.localeCompare(b.time));
  const chosen: PlanHour[] = [];
  let rem = need;
  for (const s of sorted) {
    if (rem <= 1e-9) break;
    const cap = kw * s.dur;
    s.kwh = Math.min(cap, rem); rem -= s.kwh; chosen.push(s);
  }
  if (rem > 1e-6) return null;
  return chosen.sort((a, b) => a.time.localeCompare(b.time));
}
const cost = (hs: PlanHour[]) => hs.reduce((s, h) => s + h.kwh * h.priceIn, 0);

export function mergeWindows(hs: PlanHour[]): Window[] {
  const out: Window[] = [];
  for (const h of hs) {
    const t = new Date(h.time).getTime();
    const last = out[out.length - 1];
    const len = h.dur * 3600000;
    if (last && last.endMs === t) {
      last.endMs = t + len; last.kwh += h.kwh; last.hours.push(h); last.forecast ||= h.source === 'forecast';
    } else {
      out.push({ startMs: t, endMs: t + len, kwh: h.kwh, avgPrice: 0, forecast: h.source === 'forecast', hours: [h] });
    }
  }
  for (const w of out) w.avgPrice = w.hours.reduce((s, x) => s + x.priceIn * x.kwh, 0) / Math.max(w.kwh, 1e-9);
  return out;
}

export function makePlan(hours: Hour[], nowIso: string, deadlineIso: string, need: Need, p: Profile, quarters?: { time: string; price: number }[]): Plan {
  const kwhNeed = needKwh(need, p);
  const kw = p.chargeKw;
  const inRange = hours.filter((h) => h.time.slice(0, 13) >= nowIso.slice(0, 13) && h.time < deadlineIso);
  // quarter slots that already ended are dropped (hour slots keep the running hour)
  const cands = buildSlots(inRange, quarters, !!p.quarterPlanning, p.supplier)
    .filter((c) => c.dur === 1 || nowIso.length < 16 || c.time.slice(0, 16) >= nowIso.slice(0, 16));
  const availH = cands.reduce((s, c) => s + c.dur, 0);
  const base = { needKwh: kwhNeed, chargeKw: kw, nHours: Math.ceil(kwhNeed / kw - 1e-9), hours: [], windows: [], cost: 0, naiveCost: 0, saving: 0, savingPct: 0, containsForecast: false, feasible: false, usedKnownInstead: false, knownAlternative: null };
  if (kwhNeed <= 0.05) return { ...base, feasible: false, reason: 'Er hoeft niets geladen te worden.' };
  const chosen = select(cands, kwhNeed, kw);
  if (!chosen) {
    return { ...base, feasible: false, reason: `Niet haalbaar: ${kwhNeed.toFixed(0)} kWh vraagt ${(kwhNeed / kw).toFixed(1)} uur laden op ${kw} kW, maar er is maar ${availH.toFixed(0)} uur tot de deadline. Verschuif de deadline of verhoog het laadvermogen.` };
  }
  // naive = charge from plug-in onward: earliest slots first
  const naiveCands = [...cands].sort((a, b) => a.time.localeCompare(b.time)).map((h) => ({ ...h }));
  const naive = (() => { let rem = kwhNeed; const out: PlanHour[] = []; for (const c of naiveCands) { if (rem <= 1e-9) break; c.kwh = Math.min(kw * c.dur, rem); rem -= c.kwh; out.push(c); } return out; })();
  const c = cost(chosen), nc = cost(naive);
  let result: Plan = { ...base, hours: chosen, windows: mergeWindows(chosen), cost: c, naiveCost: nc, saving: nc - c, savingPct: nc > 0 ? (100 * (nc - c)) / nc : 0, containsForecast: chosen.some((h) => h.source === 'forecast'), feasible: true };

  // Asymmetric decision cost: a plan on known EPEX hours beats a forecast plan unless the
  // expected extra saving clearly exceeds the forecast uncertainty of the hours it relies on.
  if (result.containsForecast) {
    const knownOnly = cands.filter((h) => h.source === 'epex').map((h) => ({ ...h, kwh: 0 }));
    const kc = select(knownOnly, kwhNeed, kw);
    if (kc) {
      const kcost = cost(kc);
      const uncertainty = chosen.filter((h) => h.source === 'forecast').reduce((s, h) => s + h.kwh * (((h.high ?? h.price) - (h.low ?? h.price)) / 2) * 1.21, 0);
      const alt = { cost: kcost, saving: nc - kcost, windows: mergeWindows(kc) };
      if (kcost - c < uncertainty) {
        result = { ...result, hours: kc, windows: alt.windows, cost: kcost, saving: nc - kcost, savingPct: nc > 0 ? (100 * (nc - kcost)) / nc : 0, containsForecast: false, usedKnownInstead: true, knownAlternative: { cost: c, saving: nc - c, windows: mergeWindows(chosen) } };
      } else {
        result.knownAlternative = alt;
      }
    }
  }
  if (kw + p.householdKw > p.connectionKw) {
    const conn = p.phases && p.amps ? `${p.phases}-fase ${p.amps} A (${p.connectionKw.toFixed(1).replace('.', ',')} kW)` : `${p.connectionKw} kW`;
    result.peakWarning = `${kw} kW laden plus ~${p.householdKw} kW huishouden overschrijdt je aansluiting van ${conn}.`;
  }
  return result;
}

export function supplierName(id: string): string { return SUPPLIERS[id]?.name ?? id; }
