"""Self-learning bias correction, WattWanneer style.

Every forecast is stored. Once actual prices are in, the mean error of the last
7 days is computed per (hour of day, day type) where day type is workday vs
weekend-or-NL-holiday, and subtracted from new forecasts. Corrections are
shrunk toward zero when few observations are available.
"""
from __future__ import annotations

from pathlib import Path

import holidays
import numpy as np
import pandas as pd

TZ = "Europe/Amsterdam"
_NL = holidays.country_holidays("NL", years=range(2015, 2035))


def day_type(index: pd.DatetimeIndex) -> np.ndarray:
    local = index.tz_convert(TZ)
    off = (local.dayofweek >= 5) | np.array([d in _NL for d in local.date])
    return np.where(off, "off", "work")


class BiasCorrector:
    def __init__(self, path: Path, lookback_days: int = 7, min_obs: int = 3, max_shift: float = 0.05):
        self.path = path
        self.lookback_days = lookback_days
        self.min_obs = min_obs
        self.max_shift = max_shift
        self.history = pd.read_parquet(path) if path.exists() else pd.DataFrame()

    def table(self, prices: pd.Series) -> pd.DataFrame | None:
        """Mean error per (hour, daytype) over the last `lookback_days` of horizon-1 forecasts."""
        if self.history.empty:
            return None
        h = self.history[self.history["horizon"] == 1].copy()
        h["actual"] = prices.reindex(h.index).values
        h = h.dropna(subset=["actual"])
        cutoff = h.index.max() - pd.Timedelta(days=self.lookback_days)
        h = h[h.index > cutoff]
        if h.empty:
            return None
        h["err"] = h["forecast"] - h["actual"]
        h["hour"] = h.index.tz_convert(TZ).hour
        h["dtype"] = day_type(h.index)
        t = h.groupby(["dtype", "hour"])["err"].agg(["mean", "count"])
        # shrinkage: n/(n+min_obs) keeps single-observation corrections small
        t["corr"] = (t["mean"] * t["count"] / (t["count"] + self.min_obs)).clip(-self.max_shift, self.max_shift)
        return t

    def apply(self, forecast: pd.Series, prices: pd.Series) -> pd.Series:
        t = self.table(prices)
        if t is None:
            return forecast
        keys = list(zip(day_type(forecast.index), forecast.index.tz_convert(TZ).hour))
        corr = np.array([t["corr"].get(k, 0.0) for k in keys])
        return forecast - corr

    def record(self, fc: pd.DataFrame, anchor_day: pd.Timestamp, prices_complete: bool = True) -> None:
        rec = fc[["raw", "forecast", "horizon"]].copy()
        rec["anchor_day"] = pd.Timestamp(anchor_day).date().isoformat()
        rec["prices_complete"] = bool(prices_complete)  # D9: lets track.py leave gap-affected runs out
        rec = rec.rename(columns={"raw": "forecast_raw"})
        rec = rec[["forecast_raw", "forecast", "horizon", "anchor_day", "prices_complete"]]
        hist = pd.concat([self.history, rec])
        hist.index.name = "time"
        # keep the latest forecast per (hour, horizon) only
        keep = ~hist.reset_index().duplicated(["time", "horizon"], keep="last").values
        self.history = hist[keep].sort_index()
        self.history.to_parquet(self.path)
