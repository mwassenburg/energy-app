// Laadplan: turn (deadline, need) into the cheapest feasible set of hours and € saved
// vs charging on plug-in. Greedy selection is optimal for a single load at constant kW.
import type { Hour } from './types';
import { allIn, SUPPLIERS } from './lib';

export type Profile = {
  supplier: string;
  batteryKwh: number;
  kwhPer100km: number;
  chargeKw: number;
  connectionKw: number; // 3x25A = 17.3 kW
  householdKw: number; // gelijktijdig huishoudelijk verbruik (piekcheck)
  hasSolar: boolean;
};
export const DEFAULT_PROFILE: Profile = { supplier: 'generic', batteryKwh: 60, kwhPer100km: 18, chargeKw: 11, connectionKw: 17.3, householdKw: 1, hasSolar: false };

export type Mode = 'full' | 'target' | 'km' | 'kwh';
export type Need = { mode: Mode; socNow: number; socTarget: number; km: number; kwh: number };

export function needKwh(n: Need, p: Profile): number {
  if (n.mode === 'kwh') return Math.max(0, n.kwh);
  if (n.mode === 'km') return (n.km * p.kwhPer100km) / 100 * 1.1; // 10% buffer
  const target = n.mode === 'full' ? 100 : n.socTarget;
  return Math.max(0, (p.batteryKwh * (target - n.socNow)) / 100);
}

export type PlanHour = Hour & { priceIn: number; kwh: number };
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

function select(cands: PlanHour[], need: number, kwhPerHour: number): PlanHour[] | null {
  const n = Math.ceil(need / kwhPerHour - 1e-9);
  if (n > cands.length) return null;
  const chosen = [...cands].sort((a, b) => a.priceIn - b.priceIn || a.time.localeCompare(b.time)).slice(0, n);
  // energy per hour: fill cheapest first, last one may be partial
  let rem = need;
  for (const h of [...chosen].sort((a, b) => a.priceIn - b.priceIn)) {
    h.kwh = Math.min(kwhPerHour, rem);
    rem -= h.kwh;
  }
  return chosen.sort((a, b) => a.time.localeCompare(b.time));
}
const cost = (hs: PlanHour[]) => hs.reduce((s, h) => s + h.kwh * h.priceIn, 0);

export function mergeWindows(hs: PlanHour[]): Window[] {
  const out: Window[] = [];
  for (const h of hs) {
    const t = new Date(h.time).getTime();
    const last = out[out.length - 1];
    if (last && last.endMs === t) {
      last.endMs = t + 3600000; last.kwh += h.kwh; last.hours.push(h); last.forecast ||= h.source === 'forecast';
    } else {
      out.push({ startMs: t, endMs: t + 3600000, kwh: h.kwh, avgPrice: 0, forecast: h.source === 'forecast', hours: [h] });
    }
  }
  for (const w of out) w.avgPrice = w.hours.reduce((s, x) => s + x.priceIn * x.kwh, 0) / Math.max(w.kwh, 1e-9);
  return out;
}

export function makePlan(hours: Hour[], nowIso: string, deadlineIso: string, need: Need, p: Profile): Plan {
  const kwhNeed = needKwh(need, p);
  const kw = p.chargeKw;
  const inRange = hours.filter((h) => h.time.slice(0, 13) >= nowIso.slice(0, 13) && h.time < deadlineIso);
  const cands: PlanHour[] = inRange.map((h) => ({ ...h, priceIn: allIn(h.price, p.supplier), kwh: 0 }));
  const base = { needKwh: kwhNeed, chargeKw: kw, nHours: Math.ceil(kwhNeed / kw - 1e-9), hours: [], windows: [], cost: 0, naiveCost: 0, saving: 0, savingPct: 0, containsForecast: false, feasible: false, usedKnownInstead: false, knownAlternative: null };
  if (kwhNeed <= 0.05) return { ...base, feasible: false, reason: 'Er hoeft niets geladen te worden.' };
  const chosen = select(cands, kwhNeed, kw);
  if (!chosen) {
    return { ...base, feasible: false, reason: `Niet haalbaar: ${kwhNeed.toFixed(0)} kWh vraagt ${base.nHours} uur laden op ${kw} kW, maar er zijn maar ${cands.length} uur tot de deadline. Verschuif de deadline of verhoog het laadvermogen.` };
  }
  const naive = select([...cands].sort((a, b) => a.time.localeCompare(b.time)).slice(0, base.nHours).map((h) => ({ ...h })), kwhNeed, kw)!;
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
    result.peakWarning = `${kw} kW laden plus ~${p.householdKw} kW huishouden overschrijdt je aansluiting van ${p.connectionKw} kW.`;
  }
  return result;
}

export function supplierName(id: string): string { return SUPPLIERS[id]?.name ?? id; }
