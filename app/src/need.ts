// Behoefte in kWh: hoeveel er geladen moet worden, uit de accu, het doel en de marge.
//
// D20: dit stond letterlijk twee keer in de code (app/src/planner.ts en app/api/_lib/planner.ts),
// met een paritytest om ze gelijk te houden. Nu staat het één keer; de app toont de omrekening
// direct zonder serverronde, de server gebruikt dezelfde functies in het plan.
//
// Dit bestand heeft bewust geen imports: het wordt zowel in de app-bundel als in de Vercel-functies
// gebruikt, en mag dus geen browser- of servercode meeslepen.

export type Mode = 'full' | 'target' | 'km' | 'kwh';
export type Need = { mode: Mode; socNow: number; socTarget: number; km: number; kwh: number };
/** Alleen wat de behoefteberekening nodig heeft; Profile in planner.ts heeft meer velden. */
export type NeedProfile = { batteryKwh: number; kwhPer100km: number; sohPct?: number; marginPct?: number };

export function usableKwh(p: NeedProfile): number { return p.batteryKwh * ((p.sohPct ?? 100) / 100); }

/** Kilometers die een volle, bruikbare accu oplevert (voor de tekst "meer dan een volle accu"). */
export function fullRangeKm(p: NeedProfile): number { return p.kwhPer100km > 0 ? (usableKwh(p) * 100) / p.kwhPer100km : 0; }

/** Behoefte vóór de marge, begrensd op wat de accu kan bevatten (km en kWh kunnen daar overheen vragen). */
export function rawNeedKwh(n: Need, p: NeedProfile): { kwh: number; capped: boolean } {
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

export function needKwh(n: Need, p: NeedProfile): number {
  const margin = 1 + (p.marginPct ?? 10) / 100; // laadverlies + marge, ook op km en kWh
  return rawNeedKwh(n, p).kwh * margin;
}

/** Standaard laadvermogen bij een nieuwe auto: plug-in hybrides (kleine accu) laden thuis meestal op 3,7 kW. */
export function defaultChargeKw(batteryKwh: number): number { return batteryKwh < 20 ? 3.7 : 11; }

/** Grens waaronder we een auto als plug-in hybride behandelen (backlog 58, zelfde grens als defaultChargeKw). */
export const PHEV_KWH = 20;
export function isPhev(p: { batteryKwh: number }): boolean { return p.batteryKwh < PHEV_KWH; }
