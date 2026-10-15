"""Feature engineering.

The forecast is made once a day after the EPEX publication (~13:00 CET), when
the prices of tomorrow are known. We call tomorrow the *anchor day*. Targets are
the 7 days after the anchor day; the horizon k (1..7) is the number of days
between anchor day and target day. Lag features are always taken relative to
the anchor day so that no future price leaks into a training row.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .data import LOCATIONS, holiday_flags

TZ = "Europe/Amsterdam"


def solar_position(index: pd.DatetimeIndex, lat: float, lon: float) -> pd.DataFrame:
    """Sun elevation/azimuth (degrees) via the standard NOAA approximation."""
    doy = index.dayofyear.values
    hour_utc = index.hour.values + index.minute.values / 60
    gamma = 2 * np.pi / 365 * (doy - 1 + (hour_utc - 12) / 24)
    eqtime = 229.18 * (0.000075 + 0.001868 * np.cos(gamma) - 0.032077 * np.sin(gamma)
                       - 0.014615 * np.cos(2 * gamma) - 0.040849 * np.sin(2 * gamma))
    decl = (0.006918 - 0.399912 * np.cos(gamma) + 0.070257 * np.sin(gamma) - 0.006758 * np.cos(2 * gamma)
            + 0.000907 * np.sin(2 * gamma) - 0.002697 * np.cos(3 * gamma) + 0.00148 * np.sin(3 * gamma))
    tst = hour_utc * 60 + eqtime + 4 * lon
    ha = np.deg2rad(tst / 4 - 180)
    latr = np.deg2rad(lat)
    cos_zen = np.sin(latr) * np.sin(decl) + np.cos(latr) * np.cos(decl) * np.cos(ha)
    elev = np.rad2deg(np.arcsin(np.clip(cos_zen, -1, 1)))
    az = np.rad2deg(np.arctan2(np.sin(ha), np.cos(ha) * np.sin(latr) - np.tan(decl) * np.cos(latr))) + 180
    return pd.DataFrame({"sun_elev": elev, "sun_az": az, "sun_up": (elev > 0).astype("int8")}, index=index)


def calendar_features(index: pd.DatetimeIndex) -> pd.DataFrame:
    local = index.tz_convert(TZ)
    hour, dow, month, doy = local.hour, local.dayofweek, local.month, local.dayofyear
    df = pd.DataFrame(index=index)
    df["hour"] = hour
    df["dow"] = dow
    df["month"] = month
    df["hour_sin"], df["hour_cos"] = np.sin(2 * np.pi * hour / 24), np.cos(2 * np.pi * hour / 24)
    df["dow_sin"], df["dow_cos"] = np.sin(2 * np.pi * dow / 7), np.cos(2 * np.pi * dow / 7)
    df["doy_sin"], df["doy_cos"] = np.sin(2 * np.pi * doy / 365.25), np.cos(2 * np.pi * doy / 365.25)
    hol = holiday_flags(index)
    df = df.join(hol)
    df["weekend"] = (dow >= 5).astype("int8")
    # NL holidays behave like Sundays; neighbours' holidays lower interconnector demand.
    df["offday"] = ((df["weekend"] == 1) | (df["hol_nl"] == 1)).astype("int8")
    df["neighbour_hol"] = df[["hol_de", "hol_be", "hol_fr"]].sum(axis=1).astype("int8")
    df["trend"] = (index - pd.Timestamp("2015-01-01", tz="UTC")).days / 365.25
    return df


def weather_features(w: pd.DataFrame) -> pd.DataFrame:
    df = w.copy()
    wind_cols = [c for c in w.columns if c.endswith("wind_speed_100m")]
    rad_cols = [c for c in w.columns if c.endswith("shortwave_radiation")]
    temp_cols = [c for c in w.columns if c.endswith("temperature_2m")]
    df["wind_mean"] = w[wind_cols].mean(axis=1)
    df["wind_nl"] = w[[c for c in wind_cols if c.startswith(("nl_", "northsea"))]].mean(axis=1)
    df["wind_de"] = w[[c for c in wind_cols if c.startswith("de_")]].mean(axis=1)
    df["rad_mean"] = w[rad_cols].mean(axis=1)
    df["temp_nl"] = w["nl_center_temperature_2m"]
    # Wind power is ~cubic in speed up to rated; a soft saturation is a better proxy than raw speed.
    df["wind_power_proxy"] = np.clip(df["wind_mean"] / 45.0, 0, 1) ** 3
    df["heating_degree"] = np.clip(15 - df["temp_nl"], 0, None)
    df["cooling_degree"] = np.clip(df["temp_nl"] - 22, 0, None)
    for c in ["wind_mean", "rad_mean", "temp_nl", "wind_de"]:
        df[f"{c}_d1"] = df[c].diff(1)
        df[f"{c}_d24"] = df[c].diff(24)
    # Daily aggregates of the target day (what the market "sees" for that day as a whole).
    day = df.index.tz_convert(TZ).floor("D")
    g = df.groupby(day)
    df["wind_day_mean"] = g["wind_mean"].transform("mean").values
    df["rad_day_sum"] = g["rad_mean"].transform("sum").values
    df["temp_day_mean"] = g["temp_nl"].transform("mean").values
    return df.astype("float32")


def lag_features(prices: pd.Series, index: pd.DatetimeIndex, k: int) -> pd.DataFrame:
    """Price-based features relative to the anchor day (target day minus k days).

    All of these are computed from prices up to and including the anchor day.
    """
    full = pd.date_range(index.min() - pd.Timedelta(days=30), index.max(), freq="1h", tz="UTC").union(index)
    p = prices.reindex(full)
    shift = 24 * k
    df = pd.DataFrame(index=full)
    df["p_anchor_same_hour"] = p.shift(shift)
    # Whole-day statistics of the anchor day (local calendar day), looked up by target day minus k.
    local_day = full.tz_convert(TZ).normalize().tz_localize(None)
    daily = p.groupby(local_day).agg(["mean", "std", "min", "max"])
    daily.index = pd.DatetimeIndex(daily.index)
    anchor_day = local_day - pd.Timedelta(days=k)
    for stat in ["mean", "std", "min", "max"]:
        df[f"p_anchor_day_{stat}"] = daily[stat].reindex(anchor_day).values
    week_mean = daily["mean"].rolling(7, min_periods=5).mean()  # survives a missing day
    df["p_week_mean"] = week_mean.reindex(anchor_day).values
    # Mean over the days that are known: a single missing day (energy-charts delivering late) must
    # not turn these into NaN, which the trees never saw in training and route arbitrarily.
    df["p_week_same_hour_mean"] = pd.concat([p.shift(shift + 24 * i) for i in range(7)], axis=1).mean(axis=1, skipna=True)
    df["p_3w_same_hour_mean"] = pd.concat([p.shift(shift + 24 * i) for i in range(21)], axis=1).mean(axis=1, skipna=True)
    # Same hour a week before the target (only known if k >= 7 needs anchor; for k<7 it is in the past anyway).
    df["p_prev_week_same_hour"] = p.shift(max(168, shift)).fillna(df["p_week_same_hour_mean"])
    df["p_anchor_prev_hour"] = p.shift(shift + 1)
    df["horizon"] = k
    return df.reindex(index).astype("float32")


def anchor_context_features(weather: pd.DataFrame, index: pd.DatetimeIndex, k: int,
                            fundamentals: pd.DataFrame | None = None,
                            fuels: pd.DataFrame | None = None) -> pd.DataFrame:
    """What the anchor day looked like (weather and, if available, ENTSO-E day-ahead
    load/wind/solar forecasts), so the model can judge whether the anchor price was
    high because of low wind, high load, etc. All values are daily means of the
    anchor day and are known at forecast time.
    """
    full = pd.date_range(index.min() - pd.Timedelta(days=9), index.max(), freq="1h", tz="UTC").union(index)
    w = weather.reindex(full)
    wind = w[[c for c in w.columns if c.endswith("wind_speed_100m")]].mean(axis=1)
    rad = w[[c for c in w.columns if c.endswith("shortwave_radiation")]].mean(axis=1)
    temp = w["nl_center_temperature_2m"]
    daily = pd.DataFrame({"wind": wind, "rad": rad, "temp": temp})
    if fundamentals is not None:
        f = fundamentals.reindex(full)
        for z in ("nl", "de"):
            if f"load_fc_{z}" in f:
                ren = f[[f"wind_on_fc_{z}", f"wind_off_fc_{z}", f"solar_fc_{z}"]].fillna(0).sum(axis=1)
                daily[f"ren_{z}"] = ren
                daily[f"load_{z}"] = f[f"load_fc_{z}"]
                daily[f"resid_{z}"] = f[f"load_fc_{z}"] - ren
    local_day = full.tz_convert(TZ).normalize().tz_localize(None)
    dmean = daily.groupby(local_day).mean()
    dmean.index = pd.DatetimeIndex(dmean.index)
    tgt_day = index.tz_convert(TZ).normalize().tz_localize(None)
    anchor_day = tgt_day - pd.Timedelta(days=k)
    out = pd.DataFrame(index=index)
    for c in dmean.columns:
        out[f"anchor_{c}"] = dmean[c].reindex(anchor_day).values
    # Target day relative to anchor day (from weather forecasts, always available).
    for c in ("wind", "rad", "temp"):
        out[f"delta_{c}"] = dmean[c].reindex(tgt_day).values - out[f"anchor_{c}"].values
    if fuels is not None:
        # Gas/CO2 level (daily features, naive day index): sets the price level. We forecast on
        # anchor-1 at 14:53, so the last close surely known is anchor-2: no lookahead.
        fuel_day = anchor_day - pd.Timedelta(days=2)
        for c in fuels.columns:
            out[f"fuel_{c}"] = fuels[c].reindex(fuel_day).values
    return out.astype("float32")


def build_matrix(prices: pd.Series, weather: pd.DataFrame, k: int, index: pd.DatetimeIndex | None = None,
                 fundamentals: pd.DataFrame | None = None, anchor_context: bool = True,
                 fuels: pd.DataFrame | None = None):
    """Return (X, y) for horizon k. y is NaN where the target is unknown (future)."""
    if index is None:
        index = weather.index
    lat, lon = LOCATIONS["nl_center"]
    # Weather deltas need the 24h before the first target hour; compute on an extended window.
    ext = pd.date_range(index.min() - pd.Timedelta(hours=48), index.max(), freq="1h", tz="UTC").union(index)
    parts = [
        calendar_features(index),
        solar_position(index, lat, lon),
        weather_features(weather.reindex(ext)).reindex(index),
        lag_features(prices, index, k),
    ]
    if anchor_context:
        parts.append(anchor_context_features(weather, index, k, fundamentals, fuels))
    X = pd.concat(parts, axis=1)
    y = prices.reindex(index)
    return X, y
