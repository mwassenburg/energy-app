// IJkdag: de zonneschatting ijken op de werkelijke opbrengst per uur van één heldere dag.
//
// De gebruiker zoekt in de app van zijn omvormer de dag met de hoogste opbrengst op (meestal een
// heldere dag in mei, juni of juli) en vult per uur in wat de panelen leverden. Wij halen bij
// Open-Meteo de gemeten instraling van die dag op (zon, direct en diffuus licht) en zoeken de
// richting, helling, verliesfactor en het omvormerplafond waarmee de berekende opbrengst het best
// past bij wat de gebruiker invulde.
//
// Wat je er wel en niet uit kunt halen (simulatie december 2026, 200 verzonnen installaties op de
// instraling van De Bilt): de verliesfactor en het plafond zeer goed, de richting op 5 tot 10 graden,
// de helling grof. Uurfout over een jaar daalt van 30% (eenvoudige invoer) en 10% (per dakvlak)
// naar ongeveer 6% en 5%. Schaduw in de ochtend of avond haalt de ijking niet volledig weg.
//
// Alles hieronder draait op het toestel; de ingevulde opbrengsten gaan nergens heen.

import { amsOffsetMin } from './time';

/** Uitkomst van een ijking. factor vervangt de vaste 0,85 (kWh per kWp per kWh/m² op het vlak). */
export type SolarCalib = {
  date: string; // YYYY-MM-DD
  wp: number; // totaal vermogen (Wp) op het moment van ijken; verandert dat, dan geldt de ijking niet meer
  hours: (number | null)[]; // 24 waarden: kWh in het uur dat begint op HH:00 (NL-tijd), null = niet ingevuld
  factor: number;
  azimuth?: number; tilt?: number; // alleen bij één dakvlak: de richting en helling die het best passen
  maxKw?: number; // gevonden plafond (vlakke top), anders afwezig
  before: number[]; // berekende opbrengst per uur met de oude instellingen (24 waarden)
  after: number[]; // berekende opbrengst per uur na de ijking (24 waarden)
  fitPct: number; // gemiddelde afwijking na ijking, % van de dagopbrengst (per uur, absoluut)
  fitPctBefore: number; // idem vóór de ijking
  use: boolean; // ijking gebruiken in de verwachting
  at: string; // wanneer geijkt
};

export const PR_DEFAULT = 0.85;

// ---------- Zonnestand en instraling op een schuin vlak ----------

const rad = Math.PI / 180;

/** Zonnestand (NOAA-benadering), voor een UTC-tijd in ms. Azimut in kompasgraden (noord 0, oost 90). */
export function sunPos(ms: number, lat: number, lon: number): { zen: number; az: number; el: number } {
  const jd = ms / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.0000004 * n) * rad;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const ha = ((gmst * 15 + lon) * rad - ra);
  const la = lat * rad;
  const sinEl = Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha);
  const el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { zen: 90 - el / rad, az: ((az / rad) + 360) % 360, el: el / rad };
}

export type IrrHour = { ms: number; ghi: number; dni: number; dhi: number; t: number }; // ms = midden van het uur (UTC)

/** Instraling op het vlak in W/m² (Hay-Davies, grondreflectie 0,2). */
export function poa(h: IrrHour, lat: number, lon: number, tilt: number, azimuth: number): number {
  const s = sunPos(h.ms, lat, lon);
  if (s.el <= 0 || h.ghi <= 0) return 0;
  const cz = Math.cos(s.zen * rad);
  const b = tilt * rad;
  const cosAoi = cz * Math.cos(b) + Math.sin(s.zen * rad) * Math.sin(b) * Math.cos((s.az - azimuth) * rad);
  const doy = Math.floor((h.ms - Date.UTC(new Date(h.ms).getUTCFullYear(), 0, 0)) / 86400000);
  const e0 = 1367 * (1 + 0.033 * Math.cos((2 * Math.PI * doy) / 365));
  const ai = Math.min(1, Math.max(0, h.dni / e0)); // anisotropie-index
  const rb = Math.max(0, cosAoi) / Math.max(cz, 0.087); // niet verder dan 85 graden
  const beam = Math.max(0, h.dni * cosAoi);
  const diff = h.dhi * (ai * rb + (1 - ai) * (1 + Math.cos(b)) / 2);
  const grnd = h.ghi * 0.2 * (1 - Math.cos(b)) / 2;
  return Math.max(0, beam + diff + grnd);
}

/** kWh in het uur per kWp, zonder verliesfactor, met een eenvoudige temperatuurcorrectie. */
function perKwp(h: IrrHour, lat: number, lon: number, tilt: number, az: number): number {
  const g = poa(h, lat, lon, tilt, az);
  const tc = h.t + 0.03 * g;
  return (g / 1000) * (1 - 0.004 * (tc - 25));
}

// ---------- Ophalen bij Open-Meteo ----------

/** Gemeten instraling per uur voor één dag. Ouder dan een week: archief (ERA5/IFS), daarna het weermodel zelf. */
export async function fetchDay(lat: number, lon: number, date: string, today = new Date()): Promise<(IrrHour | null)[]> {
  const ageDays = (today.getTime() - Date.parse(`${date}T12:00:00Z`)) / 86400000;
  if (ageDays < 1) throw new Error('Kies een dag die al voorbij is.');
  const host = ageDays > 7 ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
  const url = `${host}?latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${date}&hourly=shortwave_radiation,direct_normal_irradiance,diffuse_radiation,temperature_2m&timezone=Europe%2FAmsterdam`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('De instraling van die dag is nu niet op te halen. Probeer het later nog eens.');
  const j = await r.json();
  return parseHourly(j);
}

/**
 * Open-Meteo geeft per tijdstip het gemiddelde over het voorgaande uur: 13:00 hoort bij 12:00-13:00. Uitkomst: 24 uren (NL-tijd) die beginnen op 0..23.
 *
 * Let op: Open-Meteo gebruikt voor de hele reeks één offset, die van het moment van opvragen. Een zomerdag die in de winter
 * wordt opgevraagd, komt terug in GMT+1, niet in zomertijd. Daarom rekenen we eerst terug naar UTC met de offset die Open-Meteo
 * meegeeft en bepalen we het NL-uur daarna zelf (time.ts). Anders schuift de hele dag een uur op.
 */
export function parseHourly(j: any): (IrrHour | null)[] {
  const out: (IrrHour | null)[] = Array(24).fill(null);
  const off = (j.utc_offset_seconds ?? 0) * 1000;
  const H = j.hourly;
  const day = (H.time as string[])[0].slice(0, 10);
  (H.time as string[]).forEach((t, i) => {
    const endUtc = Date.parse(`${t}:00Z`) - off; // einde van het uur, echte UTC
    const startUtc = endUtc - 3600000;
    const startNl = new Date(startUtc + amsOffsetMin(startUtc) * 60000); // NL-wandtijd, als UTC gelezen
    if (startNl.toISOString().slice(0, 10) !== day) return;
    const ghi = H.shortwave_radiation[i], dni = H.direct_normal_irradiance[i], dhi = H.diffuse_radiation[i];
    if (ghi == null || dni == null || dhi == null) return;
    out[startNl.getUTCHours()] = { ms: endUtc - 1800000, ghi, dni, dhi, t: H.temperature_2m[i] ?? 15 };
  });
  return out;
}

/** Stelt een heldere dag rond de langste dag voor: de dag met de meeste zon tussen 15 mei en 15 juli, dit jaar of vorig jaar. */
export async function suggestClearDay(lat: number, lon: number, today = new Date()): Promise<string> {
  const m = today.getUTCMonth(); // 0 = januari
  const y = m > 6 || (m === 6 && today.getUTCDate() >= 20) ? today.getUTCFullYear() : today.getUTCFullYear() - 1;
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${y}-05-15&end_date=${y}-07-15&daily=shortwave_radiation_sum&timezone=Europe%2FAmsterdam`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('Een heldere dag opzoeken lukt nu niet.');
  const j = await r.json();
  const v: (number | null)[] = j.daily.shortwave_radiation_sum;
  let best = 0;
  v.forEach((x, i) => { if ((x ?? 0) > (v[best] ?? 0)) best = i; });
  return j.daily.time[best];
}

/** 25-6-2026, 25-06-2026 of 2026-06-25 naar 2026-06-25. */
export function parseDate(t: string): string | null {
  const s = t.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return iso(+m[3], +m[2], +m[1]);
  return null;
}
function iso(y: number, mo: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}
// ---------- De ijking zelf ----------

export type Plane = { wp: number; azimuth: number; tilt: number };

function hourly(irr: (IrrHour | null)[], lat: number, lon: number, planes: Plane[], factor: number, maxKw: number): number[] {
  return irr.map((h) => {
    if (!h) return 0;
    const p = planes.reduce((a, x) => a + (x.wp / 1000) * perKwp(h, lat, lon, x.tilt, x.azimuth), 0) * factor;
    return maxKw > 0 ? Math.min(p, maxKw) : p;
  });
}

const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);

/** Schaal die de kwadratische fout minimaliseert. */
function scale(pred: number[], obs: number[]): number {
  let pp = 0, po = 0;
  pred.forEach((p, i) => { pp += p * p; po += p * obs[i]; });
  return pp > 0 ? po / pp : 0;
}

export type FitInput = { irr: (IrrHour | null)[]; lat: number; lon: number; planes: Plane[]; maxKw: number; obs: (number | null)[] };

/**
 * Zoekt richting en helling (alleen bij één richting), de verliesfactor en eventueel het omvormerplafond.
 * Liggen de panelen op meerdere richtingen, dan blijven richting en helling zoals ingevuld en ijken we
 * alleen de verliesfactor en het plafond: uit één dag zijn twee dakvlakken niet uit elkaar te halen.
 */
export function fitCalib(x: FitInput): Omit<SolarCalib, 'date' | 'wp' | 'hours' | 'use' | 'at'> {
  const idx = x.obs.map((v, i) => (v != null && x.irr[i] ? i : -1)).filter((i) => i >= 0);
  if (idx.length < 6) throw new Error('Vul voor minstens zes uren een opbrengst in, ook de uren met weinig.');
  const obs = idx.map((i) => x.obs[i] as number);
  const total = sum(obs);
  if (total <= 0) throw new Error('De ingevulde opbrengst is nul.');
  const top = Math.max(...obs);
  const one = new Set(x.planes.map((p) => `${p.azimuth}|${p.tilt}`)).size === 1;
  const wpSum = sum(x.planes.map((p) => p.wp));
  const base = x.planes[0];
  const azs: number[] = [], tilts: number[] = [];
  if (one) {
    for (let a = base.azimuth - 60; a <= base.azimuth + 60; a += 5) azs.push(a);
    for (let t = 0; t <= 60; t += 5) tilts.push(t);
  }
  type Best = { sse: number; az?: number; tilt?: number; k: number; cap: number };
  let best: Best | null = null;
  const tryPlanes = (planes: Plane[], az?: number, tilt?: number) => {
    const all = hourly(x.irr, x.lat, x.lon, planes, 1, 0);
    const pred = idx.map((i) => all[i]);
    let k = scale(pred, obs);
    let sse = sum(pred.map((p, i) => (k * p - obs[i]) ** 2)), cap = 0;
    // Plafond: alleen als een vlakke top de fit duidelijk beter maakt en het model boven de top uitkomt.
    const low = pred.map((_, i) => i).filter((i) => obs[i] < 0.9 * top);
    const flat = obs.filter((v) => v >= 0.9 * top);
    if (low.length >= 3 && flat.length >= 2) {
      const lvl = sum(flat) / flat.length; // hoogte van de vlakke top
      const kc = scale(low.map((i) => pred[i]), low.map((i) => obs[i]));
      const sseC = sum(pred.map((p, i) => (Math.min(kc * p, lvl) - obs[i]) ** 2));
      if (sseC < 0.6 * sse && Math.max(...pred) * kc > 1.05 * lvl) { k = kc; sse = sseC; cap = lvl; }
    }
    // Zwakke voorkeur voor wat de gebruiker invulde.
    if (az != null && tilt != null) sse *= 1 + 0.002 * ((az - base.azimuth) / 10) ** 2 + 0.002 * ((tilt - base.tilt) / 10) ** 2;
    if (!best || sse < best.sse) best = { sse, az, tilt, k, cap };
  };
  if (one) for (const a of azs) for (const t of tilts) tryPlanes([{ wp: wpSum, azimuth: (a + 360) % 360, tilt: t }], (a + 360) % 360, t);
  else tryPlanes(x.planes);
  const b = best as unknown as Best;
  const planesAfter = one ? [{ wp: wpSum, azimuth: b.az!, tilt: b.tilt! }] : x.planes;
  const capAfter = b.cap > 0 ? b.cap : x.maxKw;
  const after = hourly(x.irr, x.lat, x.lon, planesAfter, b.k, capAfter);
  const before = hourly(x.irr, x.lat, x.lon, x.planes, PR_DEFAULT, x.maxKw);
  const dev = (m: number[]) => Math.round((100 * sum(idx.map((i, j) => Math.abs(m[i] - obs[j])))) / total);
  return {
    factor: Math.round(b.k * 1000) / 1000,
    ...(one ? { azimuth: b.az, tilt: b.tilt } : {}),
    ...(b.cap > 0 ? { maxKw: Math.round(b.cap * 100) / 100 } : {}),
    before: before.map((v) => Math.round(v * 100) / 100),
    after: after.map((v) => Math.round(v * 100) / 100),
    fitPct: dev(after), fitPctBefore: dev(before),
  };
}

/** Geldt de ijking nog? Alleen als hij aan staat en het totale vermogen niet veranderd is. */
export function calibActive(c: SolarCalib | undefined, totalWp: number): c is SolarCalib {
  return !!c && c.use && c.factor > 0 && c.wp === totalWp;
}

/** Past een ijking toe op de dakvlakken: bij één richting de gevonden richting en helling, altijd de verliesfactor en eventueel het plafond. */
export function applyCalib(planes: Plane[], maxKw: number, c: SolarCalib | undefined): { planes: Plane[]; pr: number; maxKw: number } {
  const wp = sum(planes.map((x) => x.wp));
  if (!calibActive(c, wp)) return { planes, pr: PR_DEFAULT, maxKw };
  const p = c.azimuth != null && c.tilt != null && planes.length > 0 ? [{ wp, azimuth: c.azimuth, tilt: c.tilt }] : planes;
  return { planes: p, pr: c.factor, maxKw: c.maxKw ?? maxKw };
}
