// Verwachte opbrengst van zonnepanelen per uur (backlog 10 en 17).
// Bron: Open-Meteo, instraling op een schuin vlak (global tilted irradiance) per richting, voor het midden van Nederland.
// De app vraagt geen adres; voor een verwachting per uur is het verschil binnen Nederland klein.
// Let op: de gratis Open-Meteo API is voor niet-commercieel gebruik; bij een betaalde versie van WattNu een abonnement nemen (zie D1).
import { useEffect, useState } from 'react';
import { solarWp, type Profile, type SolarByDir } from './planner';
import { load, save } from './store';

const LAT = 52.1, LON = 5.18; // De Bilt
const TILT = 35; // gangbare dakhelling
const PR = 0.85; // performance ratio: omvormer, kabels, temperatuur, vervuiling
const AZIMUTH: Record<keyof SolarByDir, number> = { zuid: 0, oost: -90, west: 90, noord: 180 };
const CACHE_MS = 3 * 3600 * 1000;

/** kWh per uur, sleutel "YYYY-MM-DDTHH" (NL-tijd, het uur dat begint op HH:00). */
export type SolarHours = Record<string, number>;

export function totalWp(p: Profile): number {
  return Object.values(solarWp(p)).reduce((a, b) => a + b, 0);
}

async function fetchDir(azimuth: number): Promise<{ time: string[]; gti: (number | null)[] }> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&hourly=global_tilted_irradiance&tilt=${TILT}&azimuth=${azimuth}&timezone=Europe%2FAmsterdam&forecast_days=9`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`zon ${r.status}`);
  const j = await r.json();
  return { time: j.hourly.time, gti: j.hourly.global_tilted_irradiance };
}

/** Haalt per richting met panelen de instraling op en rekent om naar kWh per uur. */
export async function fetchSolar(wp: SolarByDir): Promise<SolarHours> {
  const dirs = (Object.keys(wp) as (keyof SolarByDir)[]).filter((d) => wp[d] > 0);
  const out: SolarHours = {};
  const results = await Promise.all(dirs.map(async (d) => ({ d, r: await fetchDir(AZIMUTH[d]) })));
  for (const { d, r } of results) {
    r.time.forEach((t, i) => {
      // Open-Meteo geeft het gemiddelde over het voorgaande uur: de waarde van 13:00 hoort bij het uur 12:00 tot 13:00.
      const prev = new Date(`${t}:00Z`); prev.setUTCHours(prev.getUTCHours() - 1);
      const key = prev.toISOString().slice(0, 13);
      const kwh = ((r.gti[i] ?? 0) / 1000) * (wp[d] / 1000) * PR;
      out[key] = (out[key] ?? 0) + kwh;
    });
  }
  return out;
}

/** Zonverwachting voor het profiel, met een cache van 3 uur op dit apparaat. Null als er geen panelen zijn of de bron niet bereikbaar is. */
export function useSolar(profile: Profile): SolarHours | null {
  const wp = solarWp(profile);
  const sig = JSON.stringify(wp);
  const has = profile.hasSolar && Object.values(wp).some((v) => v > 0);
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
    fetchSolar(wp).then((h) => { if (!live) return; setData(h); save('wattnu.solar', { sig, at: Date.now(), hours: h }); }).catch(() => {});
    return () => { live = false; };
  }, [sig, has]); // eslint-disable-line react-hooks/exhaustive-deps
  return has ? data : null;
}

/** kWh per uur voor een lijst prijsuren (zelfde volgorde), 0 als er geen verwachting is. */
export function alignSolar(solar: SolarHours | null, times: string[]): number[] | undefined {
  if (!solar) return undefined;
  return times.map((t) => solar[t.slice(0, 13)] ?? 0);
}
