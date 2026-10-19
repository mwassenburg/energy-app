// Server-side laadplanner (Vercel Function). Draait alleen in api/, niet in de app-bundel.
// Greedy selectie van de goedkoopste slots is optimaal voor één last op constant vermogen;
// de asymmetrische beslisregel kiest bekende EPEX-uren boven verwachte uren tenzij de winst
// duidelijk groter is dan de onzekerheidsband van het model.
import { allIn } from './pricing';

export type Hour = { time: string; price: number; source: 'epex' | 'forecast'; horizon: number; low?: number; high?: number };
export type SolarByDir = { zuid: number; oost: number; west: number; noord: number };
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
  sohPct?: number; // accugezondheid: bruikbaar = batteryKwh × soh
  marginPct?: number; // extra kWh bovenop de behoefte (laadverlies ±10% + onzekerheid)
  plate?: string; // kenteken (RDW)
  make?: string; model?: string; year?: number | null; rangeKm?: number | null; // uit RDW, niet handmatig
  quarterPlanning?: boolean; // geavanceerd: plan op kwartierprijzen (vandaag/morgen), zinvol bij kwartierfacturering (Tibber, ANWB)
};

export type Mode = 'full' | 'target' | 'km' | 'kwh';
export type Need = { mode: Mode; socNow: number; socTarget: number; km: number; kwh: number };

// ---------------------------------------------------------------------------------------------
// Behoefte in kWh. Deze functies staan letterlijk ook in app/src/planner.ts (de app toont de
// omrekening direct, zonder serverronde). Wijzig ze altijd samen; tests/planner-parity.test.ts
// controleert dat beide hetzelfde rekenen.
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
  if (kwhNeed <= 0.05) return { ...base, feasible: false, reason: 'De accu is al vol genoeg; er hoeft niets geladen te worden.' };
  const chosen = select(cands, kwhNeed, kw);
  if (!chosen) {
    const needH = kwhNeed / kw;
    return { ...base, feasible: false, reason: `Dat past niet meer: hiervoor is ongeveer ${needH < 1 ? 'een' : needH.toFixed(0)} uur laden nodig en er ${availH < 1.5 ? 'is' : 'zijn'} nog maar ${availH.toFixed(0)} uur tot het klaar-moment. Kies een later moment of laad minder.` };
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
  // Backlog 55 (bij 3): in gewone taal. Laden op meer dan ~7,4 kW kan alleen op 3 fasen; staat de aansluiting op 1 fase,
  // dan klopt de instelling vrijwel zeker niet (de meeste huizen hebben 3x25 A) en zeggen we dat, in plaats van te waarschuwen.
  if (kw + p.householdKw > p.connectionKw) {
    const n = (v: number) => v.toFixed(1).replace('.', ',').replace(',0', '');
    const conn = p.phases && p.amps ? `${p.phases === 1 ? '1' : '3'}x${p.amps} A` : null;
    const onePhaseCantDoIt = p.phases === 1 && kw > 7.4;
    result.peakWarning = onePhaseCantDoIt
      ? `Je aansluiting staat op ${conn} (1 fase), maar laden op ${n(kw)} kW kan alleen op 3 fasen. Kijk op de hoofdschakelaar in je meterkast: staat daar 3x25 A of 3x35 A, pas het dan aan onder Meer › Mijn auto.`
      : `Laden (${n(kw)} kW) plus de rest van het huis (ongeveer ${n(p.householdKw)} kW) is meer dan je aansluiting${conn ? ` van ${conn}` : ''} aankan (${n(p.connectionKw)} kW). De hoofdschakelaar kan dan uitvallen; laad wat langzamer of zet tijdens het laden geen grote apparaten aan.`;
  }
  return result;
}

