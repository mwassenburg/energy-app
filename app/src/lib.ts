import type { Forecast, Hour } from './types';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/$/, '');

// 2026 NL components, EUR/kWh excl. VAT. Supplier markups are published typical values.
export const ENERGY_TAX = 0.0916;
export const VAT = 1.21;
// Dynamische leveranciers NL, opslag per kWh ex btw en vaste kosten per maand (indicatief, juni 2026,
// bronnen: overstappen.nl en stroomvoorspeller.nl). quarter = rekent per kwartier af.
export const SUPPLIERS: Record<string, { name: string; markup: number; fixed?: number; quarter?: boolean }> = {
  generic: { name: 'Gemiddeld', markup: 0.018 },
  anwb: { name: 'ANWB Energie', markup: 0.0149, fixed: 8.5, quarter: true },
  budget: { name: 'Budget Thuis', markup: 0.0139, fixed: 5.99 },
  coolblue: { name: 'Coolblue Energie', markup: 0.0165, fixed: 7.5 },
  delta: { name: 'DELTA Energie', markup: 0.0104, fixed: 7.02 },
  easyenergy: { name: 'EasyEnergy', markup: 0.018, fixed: 7.0 },
  eneco: { name: 'Eneco', markup: 0.019, fixed: 7.0 },
  vanons: { name: 'Energie VanOns', markup: 0.024, fixed: 6.99 },
  energyzero: { name: 'EnergyZero', markup: 0.028, fixed: 7.51, quarter: true },
  frank: { name: 'Frank Energie', markup: 0.015, fixed: 7.0 },
  groenestroomlokaal: { name: 'GroeneStroomLokaal', markup: 0.028, fixed: 5.0 },
  hallostroom: { name: 'HalloStroom', markup: 0.0165, fixed: 6.25 },
  hegg: { name: 'HeggEnergy', markup: 0.028, fixed: 7.5 },
  innova: { name: 'Innova Energie', markup: 0.0103, fixed: 7.97 },
  liveenergy: { name: 'LiveEnergy', markup: 0.028, fixed: 4.95 },
  mega: { name: 'Mega', markup: 0.015, fixed: 6.0 },
  nextenergy: { name: 'NextEnergy', markup: 0.0181, fixed: 5.99 },
  powerpeers: { name: 'Powerpeers', markup: 0.0083, fixed: 5.17 },
  pure: { name: 'Pure Energie', markup: 0.0164, fixed: 6.05 },
  samsam: { name: 'SamSam', markup: 0.028, fixed: 7.99 },
  tibber: { name: 'Tibber', markup: 0.0205, fixed: 5.99, quarter: true },
  vandebron: { name: 'Vandebron', markup: 0.0212, fixed: 7.0 },
  vattenfall: { name: 'Vattenfall', markup: 0.0211, fixed: 7.95 },
  zonopnaam: { name: 'Zonopnaam Energie', markup: 0.0165, fixed: 8.0 },
  zonneplan: { name: 'Zonneplan', markup: 0.0165, fixed: 6.25 },
};
export const SUPPLIER_OPTIONS = Object.entries(SUPPLIERS)
  .filter(([k]) => k !== 'generic')
  .sort((a, b) => a[1].name.localeCompare(b[1].name, 'nl'))
  .map(([k, v]) => ({ v: k, l: v.name }));

export function allIn(price: number, supplier: string): number {
  return (price + (SUPPLIERS[supplier]?.markup ?? SUPPLIERS.generic.markup) + ENERGY_TAX) * VAT;
}

export function fmt(p: number, digits = 2): string {
  const sign = p < 0 ? '-' : '';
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

export async function loadForecast(): Promise<Forecast> {
  // 1) API if configured, 2) static forecast.json next to the deployed web app (Cloudflare Pages),
  // 3) bundled snapshot from the last model run so the app also works offline.
  const candidates: string[] = [];
  if (API_URL) candidates.push(`${API_URL}/v1/forecast`, `${API_URL}/forecast.json`);
  if (typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) candidates.push('/forecast.json');
  for (const url of candidates) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (r.ok) return (await r.json()) as Forecast;
    } catch {}
  }
  return require('../assets/forecast.json') as Forecast;
}
