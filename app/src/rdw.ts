// Kenteken-opzoeking loopt via de server (api/car.ts); hier alleen opmaak en de aanroep.
export type PlateInfo = {
  plate: string; make: string; model: string; year: number | null; isElectric: boolean;
  rangeKm: number | null; kwhPer100km: number | null; batteryKwhEst: number | null;
};

export function normalizePlate(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatPlate(p: string): string {
  const s = normalizePlate(p);
  if (s.length !== 6) return s;
  const groups: string[] = [];
  let cur = s[0];
  for (let i = 1; i < s.length; i++) {
    const same = /\d/.test(s[i]) === /\d/.test(cur[cur.length - 1]);
    if (same) cur += s[i]; else { groups.push(cur); cur = s[i]; }
  }
  groups.push(cur);
  return groups.length === 3 ? groups.join('-') : s;
}

const CAR_API = `${(process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/$/, '')}/api/car`;

export async function lookupPlate(raw: string): Promise<PlateInfo> {
  const plate = normalizePlate(raw);
  if (plate.length !== 6) throw new Error('Een Nederlands kenteken heeft 6 tekens.');
  let r: Response;
  try { r = await fetch(`${CAR_API}?kenteken=${plate}`); } catch { throw new Error('Opzoeken is nu niet mogelijk. Controleer je verbinding of vul de velden zelf in.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error ?? 'Ophalen mislukt.');
  return j as PlateInfo;
}
