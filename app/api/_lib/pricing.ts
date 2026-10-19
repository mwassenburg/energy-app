// Prijsopbouw NL 2026 (server). Bron leveranciers: src/suppliers.json (wekelijks bijgewerkt).
import supplierDoc from '../../src/suppliers.json';

export const ENERGY_TAX = 0.0916; // EUR/kWh ex btw
export const VAT = 1.21;
type Supplier = { name: string; markup: number; fixed?: number; quarter?: boolean };
export const SUPPLIERS = (supplierDoc as { suppliers: Record<string, Supplier> }).suppliers;

export function allIn(price: number, supplier: string): number {
  return (price + (SUPPLIERS[supplier]?.markup ?? SUPPLIERS.generic.markup) + ENERGY_TAX) * VAT;
}

// Backlog D14: opslag zoals die op een eerdere datum gold (supplier-history.json, gebouwd uit de wekelijkse
// snapshots in model/data/suppliers). Vóór de eerste snapshot, of voor een onbekende leverancier, valt het
// terug op de opslag van nu.
import historyDoc from './supplier-history.json';
type HistRow = { from: string; markup: number; fixed?: number | null };
const HISTORY = (historyDoc as { suppliers: Record<string, HistRow[]> }).suppliers;
const dayKeyNL = (ms: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

export function markupAt(supplier: string, ms: number): number {
  const rows = HISTORY[supplier];
  const now = SUPPLIERS[supplier]?.markup ?? SUPPLIERS.generic.markup;
  if (!rows?.length) return now;
  const day = dayKeyNL(ms);
  let hit: HistRow | null = null;
  for (const r of rows) if (r.from <= day) hit = r;
  return hit ? hit.markup : now;
}
/** Jouw prijs voor een uur in het verleden, met de opslag die toen gold. */
export function allInAt(price: number, supplier: string, ms: number): number {
  return (price + markupAt(supplier, ms) + ENERGY_TAX) * VAT;
}
