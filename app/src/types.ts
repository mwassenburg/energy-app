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
};

export type Score = { n_hours?: number; mae?: number; bias?: number; within5?: number; direction?: number; bullseye?: number; window_dh?: number };
export type TrackSide = { days: number; n_hours: number; by_horizon: Record<string, Score>; headline: Score | null };
export type Track = {
  generated_at: string;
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
  health?: Health;
  hours: Hour[];
  quarters?: { time: string; price: number }[];
  windows: Record<string, Window>;
  days: Day[];
  top_cheap: { time: string; price: number }[];
  top_expensive: { time: string; price: number }[];
  week_mean: number;
};
