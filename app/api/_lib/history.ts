// Echte uurprijzen van het verleden (EPEX day-ahead NL, kaal, EUR/kWh ex btw). forecast.json
// begint bij vandaag 00:00, dus voor laadgeschiedenis halen we de prijzen apart op bij EnergyZero
// — dezelfde bron die model/src/wattmodel/data.py als terugval gebruikt voor dezelfde reeks.
const EZ = 'https://api.energyzero.nl/v1/energyprices';

/** Uurprijzen in EUR/kWh, sleutel is het begin van het uur in ms (UTC). */
export async function hourlyPrices(fromMs: number, toMs: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  // EnergyZero levert maximaal een maand per keer betrouwbaar; vraag per week.
  const WEEK = 7 * 24 * 3600_000;
  for (let a = Math.floor(fromMs / 3600_000) * 3600_000; a < toMs; a += WEEK) {
    const b = Math.min(a + WEEK, toMs);
    const q = new URLSearchParams({
      fromDate: new Date(a).toISOString().replace(/\.\d+Z$/, '.000Z'),
      tillDate: new Date(b).toISOString().replace(/\.\d+Z$/, '.999Z'),
      interval: '4', usageType: '1', inclBtw: 'false',
    });
    const r = await fetch(`${EZ}?${q}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`EnergyZero gaf ${r.status}.`);
    const j = (await r.json()) as { Prices?: { price: number; readingDate: string }[] };
    for (const p of j.Prices ?? []) {
      const t = Date.parse(p.readingDate);
      if (Number.isFinite(t) && Number.isFinite(p.price)) out.set(Math.floor(t / 3600_000) * 3600_000, p.price);
    }
  }
  return out;
}

/** Zelfde als hourlyPrices, maar met hooguit `parallel` weekaanvragen tegelijk (een jaar is 53 weken). */
export async function hourlyPricesParallel(fromMs: number, toMs: number, parallel = 8): Promise<Map<number, number>> {
  const WEEK = 7 * 24 * 3600_000;
  const chunks: [number, number][] = [];
  for (let a = Math.floor(fromMs / 3600_000) * 3600_000; a < toMs; a += WEEK) chunks.push([a, Math.min(a + WEEK, toMs)]);
  const out = new Map<number, number>();
  for (let i = 0; i < chunks.length; i += parallel) {
    const parts = await Promise.all(chunks.slice(i, i + parallel).map(([a, b]) => hourlyPrices(a, b)));
    for (const m of parts) for (const [k, v] of m) out.set(k, v);
  }
  return out;
}
