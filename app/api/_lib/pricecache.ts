// Dagcache voor de prijsreeks van het afgelopen jaar (D30).
//
// /api/terugblik haalde per aanroep een jaar uurprijzen bij EnergyZero. EnergyZero is onze
// terugvalbron voor prijzen (D9); worden we daar geblokkeerd, dan raakt dat de hele app. De reeks is
// voor iedereen gelijk en verandert één keer per dag, dus: één keer per dag ophalen, bewaren in
// Vercel Blob (privé), en in het geheugen van de instantie houden zolang die leeft.
//
// Zonder Blob-token (lokaal testen) valt dit terug op alleen de geheugencache.

import { get, put } from '@vercel/blob';

const PATH = 'cache/terugblik-prices.json';
type Doc = { day: string; prices: Record<string, number[]> };

let mem: Doc | null = null;

const asMap = (d: Doc) => new Map<string, number[]>(Object.entries(d.prices));

/**
 * De prijzen per lokale dag voor `day` (de sleutel van vandaag). `build` wordt alleen aangeroepen
 * als er niets bruikbaars in het geheugen of in Blob staat.
 */
export async function pricesForDay(day: string, build: () => Promise<Map<string, number[]>>): Promise<Map<string, number[]>> {
  if (mem?.day === day) return asMap(mem);
  try {
    const r = await get(PATH, { access: 'private' });
    if (r && r.statusCode === 200) {
      const doc = JSON.parse(await new Response(r.stream).text()) as Doc;
      if (doc?.day === day && doc.prices) {
        mem = doc;
        return asMap(doc);
      }
    }
  } catch { /* niets in de cache, of geen Blob-token */ }

  const prices = await build();
  const doc: Doc = { day, prices: Object.fromEntries(prices) };
  mem = doc;
  try {
    await put(PATH, JSON.stringify(doc), { access: 'private', allowOverwrite: true, contentType: 'application/json' });
  } catch (e) {
    console.warn('[prijscache] opslaan in Blob mislukt', e);
  }
  return prices;
}
