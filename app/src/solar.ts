// Verwachte opbrengst van zonnepanelen per uur (backlog 10 en 17).
// Bron: Open-Meteo, instraling op een schuin vlak (global tilted irradiance) per dakvlak.
// Locatie: uit de postcode van de gebruiker (afgerond op ca. 1 km), anders het midden van Nederland.
// Per dakvlak eigen richting en helling; optioneel een plafond voor de omvormer(s).
// Let op: de gratis Open-Meteo API is voor niet-commercieel gebruik; bij een betaalde versie van WattNu een abonnement nemen (zie D1).
import { useEffect, useState } from 'react';
import { solarPlaneWp, type Profile } from './planner';
import { load, save } from './store';
import { applyCalib } from './ijkdag';

const LAT = 52.1, LON = 5.18; // De Bilt, als er geen postcode is
const CACHE_MS = 3 * 3600 * 1000;

/** kWh per uur, sleutel "YYYY-MM-DDTHH" (NL-tijd, het uur dat begint op HH:00). */
export type SolarHours = Record<string, number>;

type Plane = { wp: number; azimuth: number; tilt: number };
// pr: verliesfactor (omvormer, kabels, temperatuur, vervuiling). Standaard 0,85; na een ijkdag de gevonden waarde.
export type SolarSetup = { planes: Plane[]; lat: number; lon: number; maxKw: number; pr: number };

export function solarSetup(p: Profile, useCalib = true): SolarSetup {
  const maxKw = p.solarMaxKw && p.solarMaxKw > 0 ? p.solarMaxKw : 0;
  const c = applyCalib(solarPlaneWp(p), maxKw, useCalib ? p.solarCalib : undefined);
  return { planes: c.planes, lat: p.solarLat ?? LAT, lon: p.solarLon ?? LON, maxKw: c.maxKw, pr: c.pr };
}

export function totalWp(p: Profile): number {
  return solarPlaneWp(p).reduce((a, x) => a + x.wp, 0);
}

/** Open-Meteo rekent de richting als afwijking van zuid: 0 = zuid, -90 = oost, 90 = west, 180 = noord. */
export function toOpenMeteoAzimuth(compass: number): number {
  const a = ((compass % 360) + 360) % 360 - 180;
  return a === -180 ? 180 : a;
}

async function fetchPlane(lat: number, lon: number, tilt: number, compass: number): Promise<{ time: string[]; gti: (number | null)[] }> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=global_tilted_irradiance&tilt=${tilt}&azimuth=${toOpenMeteoAzimuth(compass)}&timezone=Europe%2FAmsterdam&forecast_days=9`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`zon ${r.status}`);
  const j = await r.json();
  return { time: j.hourly.time, gti: j.hourly.global_tilted_irradiance };
}

/** Haalt per dakvlak de instraling op, rekent om naar kWh per uur en kapt af op het omvormerplafond. */
export async function fetchSolar(setup: SolarSetup): Promise<SolarHours> {
  // Vlakken met dezelfde richting en helling delen één aanvraag.
  const groups = new Map<string, Plane>();
  for (const x of setup.planes) {
    const k = `${x.tilt}|${x.azimuth}`;
    const g = groups.get(k);
    groups.set(k, g ? { ...g, wp: g.wp + x.wp } : { ...x });
  }
  const out: SolarHours = {};
  const results = await Promise.all([...groups.values()].map(async (g) => ({ g, r: await fetchPlane(setup.lat, setup.lon, g.tilt, g.azimuth) })));
  for (const { g, r } of results) {
    r.time.forEach((t, i) => {
      // Open-Meteo geeft het gemiddelde over het voorgaande uur: de waarde van 13:00 hoort bij het uur 12:00 tot 13:00.
      const prev = new Date(`${t}:00Z`); prev.setUTCHours(prev.getUTCHours() - 1);
      const key = prev.toISOString().slice(0, 13);
      const kwh = ((r.gti[i] ?? 0) / 1000) * (g.wp / 1000) * setup.pr;
      out[key] = (out[key] ?? 0) + kwh;
    });
  }
  if (setup.maxKw > 0) for (const k of Object.keys(out)) out[k] = Math.min(out[k], setup.maxKw);
  return out;
}

/** Zonverwachting voor het profiel, met een cache van 3 uur op dit apparaat. Null als er geen panelen zijn of de bron niet bereikbaar is. */
export function useSolar(profile: Profile): SolarHours | null {
  const setup = solarSetup(profile);
  const sig = JSON.stringify(setup);
  const has = profile.hasSolar && setup.planes.length > 0;
  const [data, setData] = useState<SolarHours | null>(() => {
    if (!has) return null;
    const c = load<{ sig: string; at: number; hours: SolarHours | null }>('wattnu.solar', { sig: '', at: 0, hours: null });
    return c.sig === sig && Date.now() - c.at < CACHE_MS ? c.hours : null;
  });
  useEffect(() => {
    if (!has) { setData(null); return; }
    const c = load<{ sig: string; at: number; hours: SolarHours | null }>('wattnu.solar', { sig: '', at: 0, hours: null });
    if (c.sig === sig && Date.now() - c.at < CACHE_MS && c.hours) { setData(c.hours); return; }
    let live = true;
    fetchSolar(setup).then((h) => { if (!live) return; setData(h); save('wattnu.solar', { sig, at: Date.now(), hours: h }); }).catch(() => {});
    return () => { live = false; };
  }, [sig, has]); // eslint-disable-line react-hooks/exhaustive-deps
  return has ? data : null;
}

/** Zoekt bij een postcode de plaats en coördinaten op (PDOK Locatieserver), afgerond op twee decimalen (ca. 1 km). */
export async function lookupPostcode(pc: string): Promise<{ lat: number; lon: number; place: string }> {
  const q = pc.replace(/\s+/g, '').toUpperCase();
  if (!/^\d{4}[A-Z]{2}$/.test(q)) throw new Error('Vul een postcode in zoals 1234 AB.');
  const url = `https://api.pdok.nl/bzk/locatieserver/search/v3_1/free?q=${q}&fq=type:postcode&rows=1&fl=centroide_ll,woonplaatsnaam`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('Postcode opzoeken lukt nu niet. Probeer het later nog eens.');
  const doc = (await r.json())?.response?.docs?.[0];
  const m = /POINT\(([\d.]+) ([\d.]+)\)/.exec(doc?.centroide_ll ?? '');
  if (!m) throw new Error('Deze postcode is niet gevonden.');
  const round = (v: number) => Math.round(v * 100) / 100;
  return { lon: round(parseFloat(m[1])), lat: round(parseFloat(m[2])), place: doc.woonplaatsnaam ?? q };
}

/** kWh per uur voor een lijst prijsuren (zelfde volgorde), 0 als er geen verwachting is. */
export function alignSolar(solar: SolarHours | null, times: string[]): number[] | undefined {
  if (!solar) return undefined;
  return times.map((t) => solar[t.slice(0, 13)] ?? 0);
}
