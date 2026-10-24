import type { Forecast, Hour } from './types';
import { apiFetch } from './device';
import { loadRaw, save } from './store';

export { API_BASE, apiUrl } from './device';

// 2026 NL components, EUR/kWh excl. VAT. Supplier markups are published typical values.
export const ENERGY_TAX = 0.0916;
export const VAT = 1.21;
// Dynamische leveranciers NL: opslag per kWh ex btw en vaste kosten per maand. Bron: src/suppliers.json,
// wekelijks automatisch bijgewerkt vanuit overstappen.nl (GitHub Action "Suppliers" opent een pull request).
const SUPPLIER_DOC = require('./suppliers.json') as { _meta: { updated: string }; suppliers: Record<string, { name: string; markup: number; fixed?: number; quarter?: boolean }> };
export const SUPPLIERS = SUPPLIER_DOC.suppliers;
export const SUPPLIERS_UPDATED = SUPPLIER_DOC._meta.updated;
export const SUPPLIER_OPTIONS = Object.entries(SUPPLIERS)
  .filter(([k]) => k !== 'generic')
  .sort((a, b) => a[1].name.localeCompare(b[1].name, 'nl'))
  .map(([k, v]) => ({ v: k, l: v.name }));

export function allIn(price: number, supplier: string): number {
  return (price + (SUPPLIERS[supplier]?.markup ?? SUPPLIERS.generic.markup) + ENERGY_TAX) * VAT;
}

export function fmt(p: number, digits = 2): string {
  const sign = p < 0 ? '-\u2060' : ''; // woordverbinder: het minteken blijft aan het bedrag vast
  return `${sign}€${Math.abs(p).toFixed(digits).replace('.', ',')}`;
}

export function fmtCt(p: number): string {
  return `${(p * 100).toFixed(1).replace('.', ',')} ct`;
}

const DAYS = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
const DAYS_LONG = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

export function d(iso: string): Date {
  return new Date(iso);
}
export function hourOf(iso: string): number {
  // ISO carries the Amsterdam offset, so local wall-clock hour is in the string itself.
  return parseInt(iso.slice(11, 13), 10);
}
export function dateKey(iso: string): string {
  return iso.slice(0, 10);
}
export function labelDay(iso: string, long = false): string {
  const dt = d(iso);
  const dow = new Date(iso.slice(0, 10) + 'T12:00:00').getDay();
  return `${(long ? DAYS_LONG : DAYS)[dow]} ${parseInt(iso.slice(8, 10), 10)} ${MONTHS[parseInt(iso.slice(5, 7), 10) - 1]}`;
}
export function labelFull(iso: string): string {
  const dow = new Date(iso.slice(0, 10) + 'T12:00:00').getDay();
  return `${DAYS_LONG[dow]} ${parseInt(iso.slice(8, 10), 10)} ${MONTHS[parseInt(iso.slice(5, 7), 10) - 1]} ${iso.slice(0, 4)}`;
}
/** "do 15": dagnaam en dag, voor de weekgrafiek (backlog 14). */
export function labelTiny(iso: string): string {
  const dow = new Date(iso.slice(0, 10) + 'T12:00:00').getDay();
  return `${DAYS[dow]} ${parseInt(iso.slice(8, 10), 10)}`;
}
/** "do": alleen de dagnaam, voor een smalle weekgrafiek (backlog 63). */
export function labelDow(iso: string): string {
  return DAYS[new Date(iso.slice(0, 10) + 'T12:00:00').getDay()];
}
export function labelShort(iso: string): string {
  const dow = new Date(iso.slice(0, 10) + 'T12:00:00').getDay();
  return `${DAYS[dow]} ${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
}

export function cheapestWindow(hours: Hour[], n: number): { start: number; mean: number } | null {
  if (hours.length < n) return null;
  let best = -1;
  let bestMean = Infinity;
  for (let i = 0; i + n <= hours.length; i++) {
    let s = 0;
    for (let j = i; j < i + n; j++) s += hours[j].price;
    if (s / n < bestMean) {
      bestMean = s / n;
      best = i;
    }
  }
  return { start: best, mean: bestMean };
}
export function priciestWindow(hours: Hour[], n: number): { start: number; mean: number } | null {
  const inv = hours.map((h) => ({ ...h, price: -h.price }));
  const w = cheapestWindow(inv, n);
  return w ? { start: w.start, mean: -w.mean } : null;
}

export function nowIso(): string {
  // Amsterdam wall-clock as ISO prefix "YYYY-MM-DDTHH"
  const s = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).format(new Date());
  return s.replace(' ', 'T');
}

export function nowIsoMinute(): string {
  // "YYYY-MM-DDTHH:MM" Amsterdam wall-clock
  const s = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  return s.replace(' ', 'T');
}

export function todayKey(offsetDays = 0): string {
  const dt = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt);
}

export function stampLabel(iso: string): string {
  // "ma 14 sep 12:33"
  return `${labelDay(iso)} ${iso.slice(11, 16)}`;
}
export function hoursSince(iso: string): number {
  return (Date.now() - d(iso).getTime()) / 3600000;
}
export function agoLabel(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - d(iso).getTime()) / 60000));
  if (mins < 60) return `${mins} min geleden`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} uur geleden` : `${Math.round(h / 24)} dagen geleden`;
}

const FORECAST_CACHE = 'wattnu.forecast';

/**
 * De voorspelling ophalen (D18 en D21): via /api/forecast, met het apparaattoken. Het antwoord gaat
 * op dit toestel in de cache, zodat de app ook zonder verbinding nog de laatst gelezen week toont.
 *
 * Vroeger zat er een momentopname van de modelrun in de app-bundel als terugval. Die is eruit: dat
 * bestand bevatte ook interne cijfers, en een snapshot uit de bundel wordt met elke dag dat de
 * deploy stil staat stiller ouder dan de gebruiker denkt. Is er niets opgehaald en niets in de
 * cache, dan toont de app een foutmelding in plaats van oude prijzen.
 */
export async function loadForecast(): Promise<Forecast> {
  try {
    const r = await apiFetch('/api/forecast');
    if (r.ok) {
      const fc = (await r.json()) as Forecast;
      if (fc?.hours?.length) {
        save(FORECAST_CACHE, fc);
        return fc;
      }
    }
  } catch { /* geen verbinding: hieronder de cache */ }
  const cached = loadRaw<Forecast>(FORECAST_CACHE);
  if (cached?.hours?.length) return cached;
  throw new Error('De prijzen zijn niet op te halen. Controleer je verbinding en probeer het opnieuw.');
}

/** De laatst opgehaalde voorspelling, zonder netwerk. Null als er nog nooit een opgehaald is. */
export function cachedForecast(): Forecast | null {
  const c = loadRaw<Forecast>(FORECAST_CACHE);
  return c?.hours?.length ? c : null;
}

/**
 * Backlog 25: "Vanmiddag", "Morgenavond", "Zaterdagnacht" voor een dagdeel van een dag.
 * `date` is YYYY-MM-DD, `today` de sleutel van vandaag.
 */
export function partPrefix(date: string, part: 'nacht' | 'ochtend' | 'middag' | 'avond', today: string): string {
  const word = { nacht: 'nacht', ochtend: 'ochtend', middag: 'middag', avond: 'avond' }[part];
  if (date === today) return `Van${word}`;
  if (date === todayKey(1)) return `Morgen${word}`;
  const dow = new Date(date + 'T12:00:00').getDay();
  return `${DAYS_LONG[dow]}${word}`.replace(/^./, (c) => c.toUpperCase());
}
