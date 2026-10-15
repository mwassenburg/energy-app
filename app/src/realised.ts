// Wat een laadplan werkelijk opleverde: de geplande vensters naast de uren die de laadpaal meldde
// (api/zaptec.ts). Het plan zei vooraf wat het zou kosten (plannedCost) en wat meteen laden bij
// aankomst zou kosten (naiveCost); hier zetten we de echte kWh en de echte uurprijzen daar tegenover.
//
// Drie dingen die de berekening eerlijk moeten houden:
//  * De laadpaal is gedeeld, maar alles wat eruit komt staat op dezelfde rekening, dus tellen de
//    sessies van alle gebruikers mee. Wie het per persoon wil zien, filtert het rapport op naam
//    (loadCharging(..., user)); `realised.user` houdt bij wiens uren er in een meting zitten.

//  * Uren met `est` zijn geen harde meting: Zaptec vouwde een stille periode in één punt en die kWh
//    is over de uren verdeeld. Die uren tellen niet mee in realisedSaving, maar worden apart gemeld
//    (estKwh en estSaving), zodat het verschil tussen gemeten en verdeeld zichtbaar blijft.
//  * Je laadt zelden precies de geplande kWh. Vergelijken we de echte kosten met naiveCost zelf, dan
//    meet je vooral dat verschil. Daarom rekenen we met de prijs per kWh die meteen laden zou hebben
//    gekost (naiveCost / needKwh) en passen die toe op de kWh die er echt in gingen.
import type { LedgerEntry } from './store';
import { allIn } from './lib';
import type { ZaptecHour, ZaptecReport } from './zaptec';

const H = 3600_000;
const START_GRACE = 2 * H; // laden begint soms iets voor het eerste venster
const END_GRACE = H;       // en loopt soms net over het klaar-moment heen

/** De periode waarin laden bij dit plan hoort: rond de vensters, tot even na het klaar-moment. */
export function spanOf(e: LedgerEntry): { from: number; to: number } {
  const first = e.windows.length ? Math.min(...e.windows.map((w) => w.startMs)) : e.deadlineMs;
  const created = Date.parse(e.createdAt);
  // Nooit verder terug dan het moment waarop het plan gemaakt werd: daarvoor hoorde laden bij een ander plan.
  const from = Number.isFinite(created) ? Math.max(created, first - START_GRACE) : first - START_GRACE;
  return { from: Math.min(from, first), to: e.deadlineMs + END_GRACE };
}

/** Afstand van een uur tot het dichtstbijzijnde geplande venster; 0 als het uur in een venster valt. */
function distanceToWindows(e: LedgerEntry, hourMs: number): number {
  if (!e.windows.length) return Math.abs(hourMs - e.deadlineMs);
  return Math.min(...e.windows.map((w) => (hourMs >= w.startMs - H && hourMs < w.endMs ? 0 : Math.min(Math.abs(hourMs - w.startMs), Math.abs(hourMs - w.endMs)))));
}

export type Realisation =
  /** Gemeten: er liep laadstroom in en rond het plan. */
  | { entry: LedgerEntry; state: 'measured'; saving: number; m: Measured }
  /** Niets gemeten in deze periode, terwijl het plan op "geladen" staat. */
  | { entry: LedgerEntry; state: 'nothing'; m: Measured }
  /** Het plan valt (deels) buiten de opgevraagde periode, dus niet te meten. */
  | { entry: LedgerEntry; state: 'outside' }
  /** Niet uitgevoerd: overgeslagen plannen blijven op 0 staan, dat is geen gemiste besparing. */
  | { entry: LedgerEntry; state: 'skipped' }
  /** Nog niet bevestigd ("heb je geladen?"): dan weten we niet of deze uren bij het plan horen. */
  | { entry: LedgerEntry; state: 'unconfirmed' };

export type Measured = {
  from: number; to: number;
  kwh: number; cost: number; hours: number;
  estKwh: number; estCost: number; estSaving: number;
  naivePerKwh: number;
  missingPrice: boolean;
};

/** Jouw prijs voor dat uur: uit het rapport als het voor dezelfde leverancier is, anders omgerekend. */
function hourCost(h: ZaptecHour, kwh: number, supplier: string, reportSupplier: string): number | null {
  if (supplier === reportSupplier) return h.allIn == null ? null : h.allIn * kwh;
  return h.price == null ? null : allIn(h.price, supplier) * kwh;
}

/**
 * Legt de ledger naast het rapport van de laadpaal. Elk uur gaat naar maximaal één plan — het plan
 * waarvan de vensters het dichtst bij dat uur liggen — zodat twee plannen op één dag dezelfde kWh
 * niet beide als hun besparing opvoeren.
 */
export function reconcile(ledger: LedgerEntry[], report: ZaptecReport): Realisation[] {
  const candidates = ledger.filter((e) => e.status === 'charged').map((e) => ({ e, span: spanOf(e) }));
  const mine = new Map<string, { h: ZaptecHour; ms: number }[]>();
  for (const h of report.hours) {
    const ms = Date.parse(h.time);
    if (!Number.isFinite(ms)) continue;
    const fits = candidates.filter((c) => ms >= c.span.from && ms < c.span.to);
    if (!fits.length) continue;
    const pick = fits.slice().sort((a, b) => distanceToWindows(a.e, ms) - distanceToWindows(b.e, ms) || a.e.deadlineMs - b.e.deadlineMs)[0];
    mine.set(pick.e.id, [...(mine.get(pick.e.id) ?? []), { h, ms }]);
  }

  return ledger.map((e): Realisation => {
    if (e.status === 'skipped') return { entry: e, state: 'skipped' };
    if (e.status === 'planned') return { entry: e, state: 'unconfirmed' };
    const span = spanOf(e);
    // Een plan dat voor de opgevraagde periode begon of er nog in loopt, kan niet volledig gemeten zijn.
    if (span.from < report.fromMs || span.to > Math.min(report.toMs, Date.now())) return { entry: e, state: 'outside' };

    const naivePerKwh = e.needKwh > 0 ? e.naiveCost / e.needKwh : 0;
    const m: Measured = { from: span.from, to: span.to, kwh: 0, cost: 0, hours: 0, estKwh: 0, estCost: 0, estSaving: 0, naivePerKwh, missingPrice: false };
    for (const { h } of mine.get(e.id) ?? []) {
      const cost = hourCost(h, h.kwh, e.supplier, report.supplier);
      if (cost == null) m.missingPrice = true;
      if (h.est) { m.estKwh += h.kwh; m.estCost += cost ?? 0; } else { m.kwh += h.kwh; m.cost += cost ?? 0; m.hours += 1; }
    }
    m.estSaving = m.estKwh * naivePerKwh - m.estCost;
    if (m.kwh < 0.05 && m.estKwh < 0.05) return { entry: e, state: 'nothing', m };
    return { entry: e, state: 'measured', saving: m.kwh * naivePerKwh - m.cost, m };
  });
}

/**
 * Zet de gemeten besparing in de ledger. Alleen plannen waarvoor een meting is veranderen; een plan
 * zonder meting houdt de besparing die het plan voorspelde (en houdt `realised` leeg, zodat het
 * verschil tussen gemeten en verwacht in de app zichtbaar blijft). Geeft dezelfde lijst terug als er
 * niets wijzigt, zodat dit in een effect geen nieuwe render uitlokt.
 */
export function applyRealised(ledger: LedgerEntry[], report: ZaptecReport, at = new Date().toISOString()): LedgerEntry[] {
  const byId = new Map<string, Realisation>();
  for (const r of reconcile(ledger, report)) byId.set(r.entry.id, r);
  let changed = false;
  const next = ledger.map((e) => {
    const r = byId.get(e.id);
    if (!r || (r.state !== 'measured' && r.state !== 'nothing')) return e;
    const saving = r.state === 'measured' ? round(r.saving, 4) : 0;
    const realised = {
      source: 'zaptec' as const, at, user: report.user,
      kwh: round(r.m.kwh, 3), cost: round(r.m.cost, 4), hours: r.m.hours,
      estKwh: round(r.m.estKwh, 3), estCost: round(r.m.estCost, 4), estSaving: round(r.m.estSaving, 4),
      missingPrice: r.m.missingPrice,
    };
    if (e.realisedSaving === saving && same(e.realised, realised)) return e;
    changed = true;
    return { ...e, realisedSaving: saving, realised };
  });
  return changed ? next : ledger;
}

/** Gelijk op alles behalve het meetmoment: anders zou elke verversing de ledger opnieuw opslaan. */
function same(a: LedgerEntry['realised'], b: NonNullable<LedgerEntry['realised']>): boolean {
  if (!a) return false;
  const { at: _a, ...restA } = a;
  const { at: _b, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
}

function round(v: number, n: number): number {
  const f = 10 ** n;
  return Math.round(v * f) / f;
}
