"""Honest rolling-origin backtest.

For every origin day D in the window we pretend it is 13:30 on D: prices are
known through D+1 (anchor), weather beyond the anchor comes from the archived
Open-Meteo forecast run of that day (previous-runs API, lead = horizon+1 days),
and the model was last retrained at most `retrain_every` days earlier.

    python -m wattmodel.backtest 2026-06-01 2026-10-13 --every 14 --write-metrics

Prints the summary per horizon, the naive baselines, and the breakdown per hour,
month and weather type (analysis.py). --write-metrics refreshes out/metrics.json,
which forecast.py ships to the app as `accuracy` (backlog 15).
"""
from __future__ import annotations

import json
import logging
import sys

import numpy as np
import pandas as pd

from . import data, metrics
from .model import HORIZONS, ForecastModel, TrainConfig

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"


def forecast_weather_for(prev: pd.DataFrame, era5: pd.DataFrame, anchor_day: pd.Timestamp) -> pd.DataFrame:
    """Weather frame as seen on the forecast day: ERA5 through the anchor day, then
    the archived lead-N forecast for anchor+N-1 (N = lead in days from the run on D)."""
    anchor_end = (pd.Timestamp(anchor_day) + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
    base_cols = list(era5.columns)
    w = era5[era5.index < anchor_end].copy()
    parts = [w]
    for k in HORIZONS:
        day = (pd.Timestamp(anchor_day) + pd.Timedelta(days=k)).tz_localize(TZ)
        idx = pd.date_range(day, day + pd.Timedelta(days=1), freq="1h", inclusive="left").tz_convert("UTC")
        lead = min(k + 1, 7)
        cols = {c: f"{c}_previous_day{lead}" for c in base_cols}
        f = prev.reindex(idx)[list(cols.values())]
        f.columns = base_cols
        parts.append(f)
    return pd.concat(parts)


def load_prev_runs() -> pd.DataFrame:
    """Archived Open-Meteo runs (previous-runs API, lead 1..7 days). Not in git: build with
    `python data/fetch_prev_runs.py data <start> <end>` from a laptop (the cloud IP is throttled),
    then merge the csv.gz files into data/prev_runs_2026.parquet, or drop the csv.gz files next to
    it and this loader merges them."""
    path = data.DATA_DIR / "prev_runs_2026.parquet"
    frames = [pd.read_parquet(path)] if path.exists() else []
    for f in sorted(data.DATA_DIR.glob("prev_runs_*.csv.gz")):
        df = pd.read_csv(f, index_col="time")
        df.index = pd.to_datetime(df.index, utc=True)
        frames.append(df.astype("float32"))
    if not frames:
        raise FileNotFoundError("no prev_runs data; run data/fetch_prev_runs.py first")
    prev = pd.concat(frames).sort_index()
    return prev[~prev.index.duplicated(keep="last")]


def fill_era5_gap(era5: pd.DataFrame, prev: pd.DataFrame) -> pd.DataFrame:
    """ERA5 lags a week behind; fill the tail with the lead-1 archived forecast so anchor-day
    weather exists for the most recent origins (the live run does the same with past_days)."""
    gap = prev.index[prev.index > era5.index.max()]
    cols = [f"{c}_previous_day1" for c in era5.columns]
    if gap.empty or not all(c in prev.columns for c in cols):
        return era5
    fill = prev.loc[gap, cols]
    fill.columns = era5.columns
    return pd.concat([era5, fill.astype("float32")]).sort_index()


def run(start: str, end: str, retrain_every: int = 28, cfg: TrainConfig | None = None,
        fundamentals: pd.DataFrame | None = None, horizons=HORIZONS,
        fuels: pd.DataFrame | None = None) -> pd.DataFrame:
    cfg = cfg or TrainConfig()
    prices = data.load_prices()
    prev = load_prev_runs()
    era5 = fill_era5_gap(data.load_weather(), prev)
    origins = pd.date_range(start, end, freq="D")
    rows = []
    model, trained_until = None, None
    for D in origins:
        anchor = D + pd.Timedelta(days=1)
        anchor_end = (anchor + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
        known = prices[prices.index < anchor_end]
        if trained_until is None or (anchor - trained_until).days >= retrain_every:
            log.info("retraining with targets <= %s", anchor.date())
            model = ForecastModel(cfg)
            model.fundamentals = fundamentals
            model.fuels = fuels
            model.fit(known, era5, end=known.index.max(), evaluate=False, horizons=horizons)
            trained_until = anchor
        w = forecast_weather_for(prev, era5, anchor)
        for k in horizons:
            f = model.predict(known, w, anchor, k)
            a = prices.reindex(f.index)
            rows.append(pd.DataFrame({"origin": D, "horizon": k, "forecast": f.values, "actual": a.values}, index=f.index))
    out = pd.concat(rows)
    out.index.name = "time"
    return out


def summarize(bt: pd.DataFrame) -> pd.DataFrame:
    res = {}
    for k, g in bt.groupby("horizon"):
        res[k] = metrics.score(g["forecast"], g["actual"])
    return pd.DataFrame(res).T


def naive_baselines(bt: pd.DataFrame, prices: pd.Series) -> dict:
    """What you get without a model, on the same target hours as horizon 1 (backlog 15):
    the same hour a week earlier, and the same hour two days earlier (last fully known day)."""
    tgt = bt[bt["horizon"] == 1].dropna(subset=["actual"]).index
    out = {}
    for name, shift in (("vorige_week", 168), ("eergisteren", 48)):
        s = metrics.score(prices.shift(shift).reindex(tgt), prices.reindex(tgt))
        out[name] = {m: round(s[m], 4) for m in ("mae", "bullseye", "bullseye_1h", "window_cost")}
    return out


def metrics_json(bt: pd.DataFrame, prices: pd.Series, start: str, end: str, retrain_every: int) -> dict:
    """The shape the app reads (forecast.json -> accuracy, backlog 15). Write it to out/metrics.json."""
    bt = bt.dropna(subset=["actual"])
    summ = summarize(bt)
    local = bt.index.tz_convert(TZ)
    by_month = {str(m): round(float((g["forecast"] - g["actual"]).abs().mean()), 4)
                for m, g in bt[bt["horizon"] <= 3].groupby(local[bt["horizon"] <= 3].month)}
    return {
        "window": f"{start}..{end}",
        "days": int(bt[bt["horizon"] == 1].index.tz_convert(TZ).normalize().nunique()),
        "method": f"rolling-origin backtest, gearchiveerde Open-Meteo-runs, complete prijzen, hertrainen per {retrain_every} dagen",
        "by_horizon": {str(int(k)): {m: round(float(v[m]), 4) for m in ("mae", "bias", "within5", "direction", "bullseye", "bullseye_1h", "window_cost", "window_dh")}
                       for k, v in summ.iterrows()},
        "naive": naive_baselines(bt, prices),
        "by_month_h1_3": by_month,
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    start, end = sys.argv[1], sys.argv[2]
    tag = ""
    cfg, fuels = TrainConfig(), None
    if "--fuels" in sys.argv:
        from . import fuels as fuelmod
        cfg = TrainConfig(use_fuels=True)
        fuels = fuelmod.daily_features(fuelmod.load())
        tag = "_fuels"
    every = int(sys.argv[sys.argv.index("--every") + 1]) if "--every" in sys.argv else 28
    bt = run(start, end, retrain_every=every, cfg=cfg, fuels=fuels)
    bt.to_parquet(data.DATA_DIR / f"backtest_{start}_{end}{tag}.parquet")
    summ = summarize(bt)
    pd.set_option("display.width", 200)
    print(summ.round(3))
    summ.to_json(data.DATA_DIR / f"backtest_{start}_{end}{tag}_summary.json", indent=2)
    mj = metrics_json(bt, data.load_prices(), start, end, every)
    out = data.DATA_DIR.parent / "out" / ("metrics.json" if not tag else f"metrics{tag}.json")
    if "--write-metrics" in sys.argv:
        out.write_text(json.dumps(mj, indent=1, ensure_ascii=False))
        print("wrote", out)
    else:
        print("naive:", mj["naive"], "\n(add --write-metrics to update out/metrics.json for the app)")
    from . import analysis
    print(analysis.report(bt))
