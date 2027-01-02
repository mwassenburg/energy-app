"""Self-learning bias correction, WattWanneer style.

Every forecast is stored. Once actual prices are in, the mean error of the last
7 days is computed per (hour of day, day type) where day type is workday vs
weekend-or-NL-holiday, and subtracted from new forecasts. Corrections are
shrunk toward zero when few observations are available.
"""
from __future__ import annotations

import os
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


def run_slot(now: pd.Timestamp | None = None) -> str:
    """Which run of the day this is (D10): WATT_SLOT from the workflow (weather/prices/...) or,
    without it, from the local hour: before 10:00 ochtend, 10:00 to 16:00 middag, later avond.

    Een reserverun van de GitHub-cron (WATT_SLOT=reserve) krijgt een eigen slot. GitHub voert die
    uren te laat uit; op de klok kreeg de reserve van 15 dec 2026 om 11:08 het slot "middag" en
    overschreef hij de echte middagrun van 14 dec (zelfde ankerdag, dus dezelfde doeluren). Het
    dashboard, de afwijkingsalert en de schaduwmeting lezen alleen ochtend, middag en avond."""
    env = os.environ.get("WATT_SLOT", "")
    if env == "reserve":
        return "reserve"
    if env in ("weather", "prices", "safety-net", "manual"):
        now = now or pd.Timestamp.now(tz=TZ)
        if env == "prices":
            return "middag"
        if env == "weather":
            return "ochtend" if now.hour < 12 else "avond"
    now = now or pd.Timestamp.now(tz=TZ)
    return "ochtend" if now.hour < 10 else "middag" if now.hour < 16 else "avond"


def record_slot(anchor_day: pd.Timestamp, now: pd.Timestamp | None = None) -> str:
    """Het slot waaronder een run in de historie komt: run_slot(), behalve als een middag- of avondrun
    de prijzen van morgen nog niet heeft (ankerdag = vandaag). Die krijgt "zonder_prijzen".

    Zo'n run heeft dezelfde ankerdag, dus dezelfde doeluren per dag vooruit, als de run van gisteren
    met hetzelfde slot, en record() houdt per (uur, dag vooruit, slot) alleen de laatste. Op 18, 23 en
    31 dec 2026 overschreef een prijsrun zonder prijzen van morgen zo de echte middagrun van de dag
    ervoor. De middagrun is per definitie de run na de veiling: die moet blijven staan."""
    now = now or pd.Timestamp.now(tz=TZ)
    slot = run_slot(now)
    if slot in ("middag", "avond") and pd.Timestamp(anchor_day).date() == now.tz_convert(TZ).date():
        return "zonder_prijzen"
    return slot


def latest_runs(history: pd.DataFrame) -> pd.DataFrame:
    """One row per (time, horizon): the most recent run. Old rows without run_at count as oldest."""
    if history.empty:
        return history
    h = history.reset_index()
    if "run_at" in h:
        h = h.sort_values(["time", "horizon", "run_at"], na_position="first")
    keep = ~h.duplicated(["time", "horizon"], keep="last")
    return h[keep].set_index("time").sort_index()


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
        h = latest_runs(self.history)
        h = h[h["horizon"] == 1].copy()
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
        now = pd.Timestamp.now(tz=TZ)
        rec["run_at"] = now.tz_convert("UTC")  # D10: which run made this row
        rec["slot"] = record_slot(anchor_day, now)
        rec = rec.rename(columns={"raw": "forecast_raw"})
        rec = rec[["forecast_raw", "forecast", "horizon", "anchor_day", "prices_complete", "run_at", "slot"]]
        hist = pd.concat([self.history, rec])
        hist.index.name = "time"
        if "slot" not in hist or hist["slot"].isna().all():
            hist["slot"] = hist.get("slot", pd.Series(index=hist.index, dtype=object))
        # D10: keep the latest forecast per (hour, horizon, slot), so morning and afternoon runs can be
        # compared later; rows from before the slot column exist once per (hour, horizon).
        key = hist.reset_index()[["time", "horizon", "slot"]].astype({"slot": object})
        keep = ~key.duplicated(["time", "horizon", "slot"], keep="last").values
        self.history = hist[keep].sort_index()
        self.history.to_parquet(self.path)
