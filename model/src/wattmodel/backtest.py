"""Honest rolling-origin backtest.

For every origin day D in the window we pretend it is 13:30 on D: prices are
known through D+1 (anchor), weather beyond the anchor comes from the archived
Open-Meteo forecast run of that day (previous-runs API, lead = horizon+1 days),
and the model was last retrained at most `retrain_every` days earlier.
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


def run(start: str, end: str, retrain_every: int = 28, cfg: TrainConfig | None = None,
        fundamentals: pd.DataFrame | None = None, horizons=HORIZONS,
        fuels: pd.DataFrame | None = None) -> pd.DataFrame:
    cfg = cfg or TrainConfig()
    prices = data.load_prices()
    era5 = data.load_weather()
    prev = pd.read_parquet(data.DATA_DIR / "prev_runs_2026.parquet")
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
    bt = run(start, end, cfg=cfg, fuels=fuels)
    bt.to_parquet(data.DATA_DIR / f"backtest_{start}_{end}{tag}.parquet")
    summ = summarize(bt)
    pd.set_option("display.width", 200)
    print(summ.round(3))
    summ.to_json(data.DATA_DIR / f"backtest_{start}_{end}{tag}_summary.json", indent=2)
