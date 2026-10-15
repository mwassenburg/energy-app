export type Hour = {
  time: string; // ISO, Europe/Amsterdam
  price: number; // EUR/kWh, bare EPEX
  source: 'epex' | 'forecast';
  horizon: number;
  low?: number;
  high?: number;
};

export type Window = { start: string; end: string; mean_price: number };

export type Day = {
  date: string;
  mean: number;
  min: number;
  max: number;
  cheapest_3h_start: string | null;
  explanation: string;
  /** Backlog 25: per dagdeel waarom de prijs afwijkt van het daggemiddelde (sinds okt 2026; oudere forecast.json heeft dit veld niet). */
  parts?: DayPart[];
  /** Backlog 45: zeker (echte prijzen), vrij zeker (dag +1 t/m +3), onzeker (verder weg of onzeker weerbeeld). */
  confidence?: 'zeker' | 'vrij zeker' | 'onzeker';
};

export type DayPart = {
  part: 'nacht' | 'ochtend' | 'middag' | 'avond';
  start: number; // lokaal uur, inclusief
  end: number; // lokaal uur, exclusief
  mean: number; // EUR/kWh
  delta: number; // EUR/kWh t.o.v. het daggemiddelde
  verdict: 'lager' | 'hoger' | 'gemiddeld';
  reasons: string[];
  tail: string; // "goedkoper door veel zon"; de app zet er zelf "Vanmiddag" of "Morgenavond" voor
  text: string; // neutrale zin: "'s Middags goedkoper door veel zon."
};

export type Score = { n_hours?: number; mae?: number; bias?: number; within5?: number; direction?: number; bullseye?: number; bullseye_1h?: number; window_cost?: number; window_dh?: number };
export type TrackSide = { days: number; n_hours: number; by_horizon: Record<string, Score>; headline: Score | null };
export type TrackPeriod = { ours: TrackSide; ww: TrackSide };
export type Accuracy = {
  window: string; days: number; method: string;
  by_horizon: Record<string, Score>;
  naive?: Record<string, Score>;
  by_month_h1_3?: Record<string, number>;
};
export type Track = {
  generated_at: string;
  prices_complete?: boolean;
  price_gap_hours?: number;
  /** Sinds okt 2026: "7", "30" en "30_schoon" (zonder runs met een gat in de prijsdata, beide kanten dezelfde uren). */
  periods?: Record<string, TrackPeriod>;
  ours: TrackSide;
  wattwanneer_self_reported: (Score & { generated_at?: string }) | null;
  wattwanneer_scored_by_us: TrackSide;
  verdict_vs_self_reported: string | null;
  verdict_apples_to_apples: string | null;
};
export type Health = { ok: boolean; generated_at?: string; anchor_day?: string; tomorrow_published?: boolean; duration_s?: number; price_source?: string | null; price_license?: string | null; checks: Record<string, { ok: boolean; info?: string; error?: string }> };

export type Forecast = {
  meta: { generated_at: string; anchor_day: string; holdout_mae: Record<string, number>; unit: string; price_basis: string; price_source?: string | null; price_license?: string | null };
  track?: Track;
  accuracy?: Accuracy;
  health?: Health;
  hours: Hour[];
  quarters?: { time: string; price: number }[];
  windows: Record<string, Window>;
  days: Day[];
  top_cheap: { time: string; price: number }[];
  top_expensive: { time: string; price: number }[];
  week_mean: number;
  /** Backlog 47: het weekbericht in vijf regels, door het model gemaakt. */
  week_summary?: { generated_for: string; lines: string[]; text: string };
};
