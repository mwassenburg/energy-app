"""The four WattWanneer track-record metrics, plus MAE and bias.

  within5   share of hours with |forecast - actual| < 0.05 EUR/kWh
  direction share of hours where the sign of the hour-on-hour change is right
  bullseye  share of days where the predicted cheapest 3h window equals the actual one
  window_dh mean |start_pred - start_actual| in hours for the cheapest 3h window
"""
from __future__ import annotations

import numpy as np
import pandas as pd

TZ = "Europe/Amsterdam"


def cheapest_window(prices: pd.Series, hours: int) -> tuple[pd.Timestamp, float]:
    """Start and mean price of the cheapest contiguous block of `hours` hours."""
    s = prices.dropna()
    if len(s) < hours:
        return pd.NaT, np.nan
    roll = s.rolling(hours).mean().shift(-(hours - 1))
    start = roll.idxmin()
    return start, float(roll.loc[start])


def score(forecast: pd.Series, actual: pd.Series, window_hours: int = 3) -> dict:
    df = pd.DataFrame({"f": forecast, "a": actual}).dropna()
    if df.empty:
        return {}
    err = df["f"] - df["a"]
    out = {
        "n_hours": int(len(df)),
        "mae": float(err.abs().mean()),
        "bias": float(err.mean()),
        "rmse": float(np.sqrt((err ** 2).mean())),
        "within5": float((err.abs() < 0.05).mean()),
    }
    df_ = df.copy()
    df_["fd"], df_["ad"] = df_["f"].diff(), df_["a"].diff()
    d = df_.dropna()
    out["direction"] = float((np.sign(d["fd"]) == np.sign(d["ad"])).mean()) if len(d) else np.nan
    hits, deltas, costs = [], [], []
    for _, day in df.groupby(df.index.tz_convert(TZ).normalize()):
        if len(day) < 23:
            continue
        sf, _ = cheapest_window(day["f"], window_hours)
        sa, ma = cheapest_window(day["a"], window_hours)
        hits.append(sf == sa)
        deltas.append(abs((sf - sa).total_seconds()) / 3600)
        # What the user pays extra by charging in our window instead of the truly cheapest one.
        roll = day["a"].rolling(window_hours).mean().shift(-(window_hours - 1))
        costs.append(float(roll.loc[sf] - ma) if sf in roll.index and not np.isnan(roll.loc[sf]) else np.nan)
    out["bullseye"] = float(np.mean(hits)) if hits else np.nan
    out["bullseye_1h"] = float(np.mean(np.array(deltas) <= 1.0)) if deltas else np.nan
    out["window_dh"] = float(np.mean(deltas)) if deltas else np.nan
    out["window_cost"] = float(np.nanmean(costs)) if costs else np.nan  # EUR/kWh, 0 = perfect
    out["n_days"] = len(hits)
    return out
