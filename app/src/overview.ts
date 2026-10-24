// Backlog 62: de getallen achter Meer › Mijn overzicht. Los van de schermcode, zodat het te testen is.
//
// Twee bronnen, zoals Mattijs op 24 okt besloot (beide tonen):
//   gemeten    uren van de laadpaal, via de koppeling (D16). Die staan er gewoon.
//   geschat    plannen die je op "geladen" zette, zonder meting. Daar staat "≈" voor, want het is
//              wat het plan vooraf zei, niet wat er echt in ging.
import type { LedgerEntry } from './store';

/** Keuzes voor de aanname over de ERE-opbrengst, in cent per kWh. */
export const ERE_OPTIONS = [0, 3, 5, 7];
export const ERE_DEFAULT_CT = 5;

export const kwhLabel = (v: number) => `${v < 100 ? v.toFixed(1).replace('.', ',') : Math.round(v).toString()} kWh`;

export type Side = {
  kwh: number; cost: number; sessions: number;
  cheapest: { date: string; perKwh: number; kwh: number } | null;
};
export type Overview = { measured: Side; estimated: Side; estKwhSpread: number };

const empty = (): Side => ({ kwh: 0, cost: 0, sessions: 0, cheapest: null });

/**
 * Telt de laadbeurten op. Een plan met een meting (`realised`) gaat naar `measured`, een bevestigd
 * plan zonder meting naar `estimated`. `estKwhSpread` is de gemeten kWh die de laadpaal zelf over de
 * uren verdeelde (geen harde meting, bij Joris 45,9 van 308 kWh).
 */
export function overview(ledger: LedgerEntry[]): Overview {
  const measured = empty(), estimated = empty();
  let estKwhSpread = 0;
  for (const e of ledger) {
    if (e.status !== 'charged') continue;
    const day = new Date(e.deadlineMs).toISOString().slice(0, 10);
    if (e.realised && e.realised.kwh > 0.05) {
      const r = e.realised;
      estKwhSpread += r.estKwh;
      measured.kwh += r.kwh; measured.cost += r.cost; measured.sessions++;
      const perKwh = r.cost / r.kwh;
      if (!measured.cheapest || perKwh < measured.cheapest.perKwh) measured.cheapest = { date: day, perKwh, kwh: r.kwh };
    } else if (e.needKwh > 0.05) {
      estimated.kwh += e.needKwh; estimated.cost += e.plannedCost; estimated.sessions++;
      const perKwh = e.plannedCost / e.needKwh;
      if (!estimated.cheapest || perKwh < estimated.cheapest.perKwh) estimated.cheapest = { date: day, perKwh, kwh: e.needKwh };
    }
  }
  return { measured, estimated, estKwhSpread };
}

/** Eén regel voor het dichte uitklapblok (backlog 61). */
export function overviewSummary(ledger: LedgerEntry[]): string {
  const o = overview(ledger);
  const total = o.measured.kwh + o.estimated.kwh;
  if (total < 0.05) return 'Nog geen laadbeurten';
  const cost = o.measured.cost + o.estimated.cost;
  const pre = o.estimated.sessions > 0 ? '≈ ' : '';
  return `${pre}${kwhLabel(total)} geladen · ${pre}€ ${Math.round(cost)}`;
}
