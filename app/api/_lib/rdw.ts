// Server (Vercel Function): kenteken → autogegevens via RDW open data (opendata.rdw.nl, geen sleutel, CORS open).
// Basisregistratie: merk, model, bouwjaar. Brandstofregistratie: WLTP-verbruik (Wh/km) en actieradius (km).
// Accu-inhoud staat niet bij de RDW; we schatten hem uit actieradius × verbruik. WLTP-verbruik is
// gemeten aan de stekker (inclusief laadverlies), dus × 0.87 geeft ongeveer de bruikbare accu.

const BASE = 'https://opendata.rdw.nl/resource';
const CHARGE_EFFICIENCY = 0.87;

export type PlateInfo = {
  plate: string; // genormaliseerd, zonder streepjes
  make: string;
  model: string;
  year: number | null;
  isElectric: boolean; // volledig elektrisch of plug-in (heeft stekker)
  rangeKm: number | null;
  kwhPer100km: number | null; // aan de stekker
  batteryKwhEst: number | null; // geschat bruikbaar
};

export function normalizePlate(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatPlate(p: string): string {
  // NL sidecodes: groepeer op overgang letter↔cijfer (XX-999-X, 99-XXX-9, X-999-XX …)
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

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s-])\S/g, (c) => c.toUpperCase());
}

async function get(path: string): Promise<any[]> {
  const r = await fetch(`${BASE}/${path}`, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`RDW antwoordt ${r.status}`);
  return r.json();
}

export async function lookupPlate(raw: string): Promise<PlateInfo> {
  const plate = normalizePlate(raw);
  if (plate.length !== 6) throw new Error('Een Nederlands kenteken heeft 6 tekens.');
  const [base, fuel] = await Promise.all([
    get(`m9d7-ebf2.json?kenteken=${plate}`),
    get(`8ys7-d773.json?kenteken=${plate}`),
  ]);
  if (!base.length) throw new Error('Kenteken niet gevonden bij de RDW.');
  const b = base[0];
  const dt: string | undefined = b.datum_eerste_toelating;
  const year = dt && dt.length >= 4 ? parseInt(dt.slice(0, 4), 10) : null;

  const elec = fuel.find((f: any) => /elektr/i.test(f.brandstof_omschrijving ?? ''));
  const num = (v: any) => (v == null || v === '' ? null : Number(String(v).replace(',', '.')));
  // Volledig elektrisch: *_enkel_elektrisch_wltp; plug-in: *_extern_opladen_wltp (0 betekent onbekend)
  const pick = (a: any, b2: any) => { const x = num(a); return x && x > 0 ? x : (num(b2) && num(b2)! > 0 ? num(b2) : null); };
  const whPerKm = elec ? pick(elec.elektrisch_verbruik_enkel_elektrisch_wltp, elec.elektrisch_verbruik_extern_opladen_wltp) : null;
  const rangeKm = elec ? pick(elec.actie_radius_enkel_elektrisch_wltp, elec.actie_radius_extern_opladen_wltp) : null;
  const kwhPer100km = whPerKm ? Math.round(whPerKm) / 10 : null; // Wh/km → kWh/100 km
  const batteryKwhEst = whPerKm && rangeKm ? Math.round((whPerKm * rangeKm * CHARGE_EFFICIENCY) / 1000) : null;

  return {
    plate,
    make: titleCase(b.merk ?? ''),
    model: titleCase(b.handelsbenaming ?? ''),
    year,
    isElectric: !!elec,
    rangeKm: rangeKm ? Math.round(rangeKm) : null,
    kwhPer100km,
    batteryKwhEst,
  };
}
