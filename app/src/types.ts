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

export type Forecast = {
  meta: { generated_at: string; anchor_day: string; holdout_mae: Record<string, number>; unit: string; price_basis: string };
  hours: Hour[];
  windows: Record<string, Window>;
  days: Day[];
  top_cheap: { time: string; price: number }[];
  top_expensive: { time: string; price: number }[];
  week_mean: number;
};
