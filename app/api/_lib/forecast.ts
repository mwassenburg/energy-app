// De voorspelling zoals de server hem kent (D18 en D21).
//
// Beide bestanden komen uit de dagelijkse modelrun en zijn met de deploy meegebakken: de
// forecast-commit van de workflow zet Vercel aan het bouwen, dus wat deze functie leest is precies
// wat deze deploy serveert. Dat is de reden dat de routes niet meer hun eigen /forecast.json
// ophalen: minder netwerk, en ze kunnen niet uit de pas lopen met de eigen deploy.
//
//   forecast.json         openbaar, via /api/forecast (apparaattoken + rate limit)
//   forecast-intern.json  niet openbaar, via /api/intern/forecast (code van /intern)
//
// forecast-intern.json staat alleen in de functiebundel, niet in dist/: de buildCommand in
// vercel.json kopieert hem niet mee.

import publicDoc from '../../assets/forecast.json';
import internDoc from '../../assets/forecast-intern.json';

export type PublicForecast = typeof publicDoc;
export type InternForecast = typeof internDoc;

export function forecast(): PublicForecast {
  return publicDoc as PublicForecast;
}
export function internForecast(): InternForecast {
  return internDoc as InternForecast;
}

/** Hoe oud de voorspelling is, in uren. */
export function ageHours(doc: { meta?: { generated_at?: string } } = publicDoc): number {
  const gen = doc.meta?.generated_at;
  const ms = gen ? Date.parse(gen) : NaN;
  return Number.isFinite(ms) ? (Date.now() - ms) / 3600_000 : Infinity;
}
