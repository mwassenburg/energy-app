// Dagcache voor de prijsreeks van het afgelopen jaar (D30).
//
// /api/terugblik haalde per aanroep een jaar uurprijzen bij EnergyZero. EnergyZero is onze
// terugvalbron voor prijzen (D9); worden we daar geblokkeerd, dan raakt dat de hele app. De reeks is
// voor iedereen gelijk en verandert één keer per dag, dus: één keer per dag ophalen, bewaren in
// Upstash Redis, en in het geheugen van de instantie houden zolang die leeft.
//
// D41: eerst stond deze cache in Vercel Blob. Daar telt elke put() als "advanced operation" en het
// Hobby-plan heeft er 2.000 per maand; op 1 november ging de store op slot (403 op alles, ook lezen)
// omdat api/push/block elke 15 minuten een list() deed. De abonnees gingen toen naar Redis (D39),
// de prijscache bleef achter in Blob en viel dus stil: /api/terugblik haalde weer per koude instantie
// een jaar prijzen op en gaf na 60 seconden een 504. Redis is hier het juiste gereedschap: één GET
// per instantie in plaats van een jaar aan HTTP-verkeer naar EnergyZero.
//
// Zonder Redis-sleutels (lokaal testen) valt dit terug op alleen de geheugencache.

import { Redis } from '@upstash/redis';
import { report } from './report';

const KEY = 'cache:terugblik-prices';
type Doc = { day: string; prices: Record<string, number[]> };

let mem: Doc | null = null;
let client: Redis | undefined;

// Zelfde koppeling als in _lib/push: de Vercel-integratie zet KV_REST_API_*, een los
// Upstash-account UPSTASH_REDIS_REST_*.
const configured = () =>
  !!(process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL)
  && !!(process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN);

function redis(): Redis {
  if (client) return client;
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('Redis niet gekoppeld: KV_REST_API_URL en KV_REST_API_TOKEN ontbreken');
  client = new Redis({ url, token, automaticDeserialization: false });
  return client;
}

const asMap = (d: Doc) => new Map<string, number[]>(Object.entries(d.prices));

/**
 * De prijzen per lokale dag voor `day` (de sleutel van vandaag). `build` wordt alleen aangeroepen
 * als er niets bruikbaars in het geheugen of in Redis staat.
 */
export async function pricesForDay(day: string, build: () => Promise<Map<string, number[]>>): Promise<Map<string, number[]>> {
  if (mem?.day === day) return asMap(mem);
  try {
    const v = await redis().get<string>(KEY);
    if (typeof v === 'string' && v) {
      const doc = JSON.parse(v) as Doc;
      if (doc?.day === day && doc.prices) {
        mem = doc;
        return asMap(doc);
      }
    }
  } catch (e) {
    // D42: niet stil doorlopen. Een cache die niet gelezen kan worden is precies hoe dit in
    // november misging: /api/terugblik bleef antwoorden, alleen 60 seconden lang, tot hij 504 gaf.
    // Lokaal zonder Redis is dat geen storing, dus alleen melden als de sleutels er wél zijn.
    if (configured()) await report('api/_lib/pricecache (lezen)', e);
  }

  const prices = await build();
  const doc: Doc = { day, prices: Object.fromEntries(prices) };
  mem = doc;
  try {
    // Twee dagen bewaren; morgen is hij toch verouderd. Zo ruimt Redis zichzelf op.
    await redis().set(KEY, JSON.stringify(doc), { ex: 2 * 86400 });
  } catch (e) {
    if (configured()) await report('api/_lib/pricecache (schrijven)', e);
  }
  return prices;
}
