// Prijsopbouw NL 2026 (server). Bron leveranciers: src/suppliers.json (wekelijks bijgewerkt).
import supplierDoc from '../../src/suppliers.json';

export const ENERGY_TAX = 0.0916; // EUR/kWh ex btw
export const VAT = 1.21;
type Supplier = { name: string; markup: number; fixed?: number; quarter?: boolean };
export const SUPPLIERS = (supplierDoc as { suppliers: Record<string, Supplier> }).suppliers;

export function allIn(price: number, supplier: string): number {
  return (price + (SUPPLIERS[supplier]?.markup ?? SUPPLIERS.generic.markup) + ENERGY_TAX) * VAT;
}
