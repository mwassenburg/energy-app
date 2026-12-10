"""Hybride voorspelling in de schaduw: boommodel plus fundamentals.

Wordt bij elke run uitgerekend en opgeslagen in data/hybride_schaduw.parquet, maar NIET gepubliceerd:
de app toont het boommodel. Doel is twee weken meten of de winst uit de backtest van 5 okt t/m
9 dec 2026 (D-1 3,69 naar 3,31 ct, D-2 4,42 naar 3,60 ct) ook buiten die periode standhoudt.
Een fout hier mag de run nooit stoppen; forecast.py vangt alles af.

Bouwstenen (zie Modelrapport aanvulling 3.7 en experiments/hybride_stap_a.py en _b.py):
  rl_hat          geschatte Duitse residuele last per uur (GW): boommodel op het weer van de vijf
                  modelpunten en de kalender, getraind op de ENTSO-E day-ahead verwachting vanaf 2022
  curve           geknikte schaarstecurve (merit.curve) op rl_hat, maal de kostprijs van een gascentrale
                  (TTF en EUA uit data/brandstof_dag.csv). Elke run geijkt op de 60 dagen ervoor.
                  Zonder bruikbare brandstofreeks: dezelfde curve in ct, zonder gasschaal.
  boom_rl         het boommodel met rl_hat als extra kenmerk, getraind vanaf 2022
  hybride_licht   gemiddelde van het gepubliceerde boommodel (zonder bias-laag) en de curve
  hybride         gemiddelde van boom_rl en de curve

Alles wat hier gebruikt wordt, is op het moment van de run bekend: prijzen t/m de ankerdag, de
gemeten residuele last t/m vandaag, de laatste slotkoers van gisteren en de weersverwachting.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from .bias import run_slot
from .data import DATA_DIR
from .features import calendar_features, weather_features
from .merit import curve
from .model import HORIZONS, ForecastModel, TrainConfig

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"
SHADOW_PATH = DATA_DIR / "hybride_schaduw.parquet"
FUEL_CACHE = DATA_DIR / "brandstof_dag.csv"
TRAIN_START = "2022-01-01"
CURVE_WINDOW_DAYS = 60
MAX_FUEL_AGE_DAYS = 7          # oudere slotkoers: curve zonder gasschaal
RL_COLS = ("x_rl_hat", "x_rl_hat_day_mean", "x_rl_hat_day_max")
COLUMNS = ["horizon", "anchor_day", "run_at", "slot", "boom", "curve", "boom_rl", "hybride_licht", "hybride",
           "rl_hat", "gasschaal"]


def residual_load_de(fundamentals: pd.DataFrame) -> pd.Series:
    """Duitse residuele last in GW (ENTSO-E day-ahead), zelfde som als merit.frame."""
    f = fundamentals / 1000
    return (f["load_fc_de"] - f["wind_on_fc_de"] - f["wind_off_fc_de"] - f["solar_fc_de"].fillna(0)).dropna()


def gas_cost(fuels: pd.DataFrame, efficiency: float = 0.55, emission: float = 0.37) -> pd.Series:
    """Kostprijs van een gascentrale in ct/kWh per kalenderdag, weekend en feestdag doorgetrokken."""
    f = fuels.sort_index()
    f = f.reindex(pd.date_range(f.index.min(), f.index.max(), freq="D")).ffill()
    return ((f["ttf_eur_mwh"] / efficiency + f["eua_eur_ton"] * emission) / 10).dropna()


def load_fuels(path: Path = FUEL_CACHE) -> pd.DataFrame | None:
    if not path.exists():
        return None
    return pd.read_csv(path, index_col=0, parse_dates=True)


# --- residuele last uit het weer -------------------------------------------------------------------

def rl_features(w: pd.DataFrame) -> pd.DataFrame:
    return pd.concat([weather_features(w), calendar_features(w.index)], axis=1)


def rl_model(era5: pd.DataFrame, rl: pd.Series, end: pd.Timestamp) -> HistGradientBoostingRegressor:
    """Residuele last uit weer en kalender, getraind op gemeten weer vanaf 2022 t/m `end`."""
    X = rl_features(era5[(era5.index >= TRAIN_START) & (era5.index <= end)])
    y = rl.reindex(X.index)
    m = y.notna()
    age = (end - X.index[m]).days.values
    return HistGradientBoostingRegressor(loss="squared_error", learning_rate=0.06, max_iter=400, max_leaf_nodes=31,
                                         min_samples_leaf=40, l2_regularization=1.0, random_state=42
                                         ).fit(X[m], y[m], sample_weight=0.5 ** (age / 365.0))


def add_rl(w: pd.DataFrame, model: HistGradientBoostingRegressor) -> pd.DataFrame:
    """Voeg de geschatte residuele last toe als extra 'weer'-kolommen: per uur, daggemiddelde en dagmaximum."""
    X = rl_features(w)
    ok = X.notna().mean(axis=1) > 0.8
    out = w.copy()
    out["x_rl_hat"] = np.nan
    out.loc[ok, "x_rl_hat"] = model.predict(X[ok])
    day = out.index.tz_convert(TZ).floor("D")
    out["x_rl_hat_day_mean"] = out.groupby(day)["x_rl_hat"].transform("mean").values
    out["x_rl_hat_day_max"] = out.groupby(day)["x_rl_hat"].transform("max").values
    return out


# --- schaarstecurve --------------------------------------------------------------------------------

def fit_curve(prices: pd.Series, rl: pd.Series, gc: pd.Series | None, end: pd.Timestamp,
              window_days: int = CURVE_WINDOW_DAYS) -> tuple[tuple[float, float, float, float], bool]:
    """Fit de geknikte lijn op de `window_days` dagen voor `end` (UTC, exclusief).

    Met een kostprijsreeks is het doel prijs / kostprijs (de curve schaalt dan mee met gas en CO2),
    anders de prijs in ct/kWh. Geeft (parameters, gasschaal gebruikt)."""
    from scipy.optimize import curve_fit

    d = pd.DataFrame({"p": prices * 100, "rl": rl}).loc[end - pd.Timedelta(days=window_days):end - pd.Timedelta(hours=1)].dropna()
    scaled = False
    if gc is not None and len(gc):
        day = pd.DatetimeIndex(d.index.tz_convert(TZ).date) - pd.Timedelta(days=1)   # slot van de dag voor levering
        ratio = d["p"].values / gc.reindex(day).values
        if np.isfinite(ratio).mean() > 0.8:
            d["y"], scaled = ratio, True
    if not scaled:
        d["y"] = d["p"]
    s = d[(d["rl"] > 20) & np.isfinite(d["y"])]
    p0, lo, hi = ([1.3, 0.03, 0.25, 58], [0, 0, 0, 50], [5, 0.3, 2, 68]) if scaled else ([22, 0.6, 5, 58], [0, 0, 0, 50], [60, 3, 20, 68])
    po, _ = curve_fit(curve, s["rl"].values, s["y"].values, p0=p0, bounds=(lo, hi))
    return tuple(float(x) for x in po), scaled


def curve_forecast(rl_hat: pd.Series, prices: pd.Series, rl: pd.Series, fuels: pd.DataFrame | None,
                   today: pd.Timestamp) -> tuple[pd.Series, bool]:
    """Curveprijs in EUR/kWh voor de uren van `rl_hat`. `today` is de lokale dag van de run."""
    end = (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
    gc, gc_now = None, None
    if fuels is not None and len(fuels):
        series = gas_cost(fuels)
        known = series[series.index < today]          # laatste slot dat bij de run zeker bekend is
        if len(known) and (today - known.index.max()).days <= MAX_FUEL_AGE_DAYS:
            gc, gc_now = series, float(known.iloc[-1])
    po, scaled = fit_curve(prices, rl, gc, end)
    value = curve(rl_hat.values, *po) * (gc_now if scaled else 1.0)
    return pd.Series(value / 100, index=rl_hat.index, name="curve"), scaled


# --- schaduwrun ------------------------------------------------------------------------------------

def shadow(prices: pd.Series, era5: pd.DataFrame, weather: pd.DataFrame, anchor: pd.Timestamp, boom: pd.DataFrame,
           fundamentals: pd.DataFrame, fuels: pd.DataFrame | None, today: pd.Timestamp | None = None,
           with_tree: bool = True) -> pd.DataFrame:
    """Reken de hybride varianten uit voor de zeven dagen na de ankerdag.

    `boom` is de uitvoer van ForecastModel.forecast_week (kolommen forecast en horizon), zonder bias-laag."""
    today = (today or pd.Timestamp.now(tz=TZ)).tz_localize(None).normalize()
    rl = residual_load_de(fundamentals)
    rl = rl[rl.index < (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")]   # gemeten t/m vandaag
    rlm = rl_model(era5, rl, rl.index.max())
    w = add_rl(weather, rlm)
    out = pd.DataFrame({"horizon": boom["horizon"].astype(int), "boom": boom["forecast"]}, index=boom.index)
    out["rl_hat"] = w["x_rl_hat"].reindex(out.index).values
    c, scaled = curve_forecast(out["rl_hat"], prices, rl, fuels, today)
    out["curve"], out["gasschaal"] = c.values, scaled
    out["hybride_licht"] = (out["boom"] + out["curve"]) / 2
    out["boom_rl"] = np.nan
    if with_tree:
        m = ForecastModel(TrainConfig(train_start=TRAIN_START))
        m.fit(prices, add_rl(era5, rlm), end=prices.index.max(), evaluate=False)
        fc = m.forecast_week(prices, w, anchor)
        out["boom_rl"] = fc["forecast"].reindex(out.index).values
    out["hybride"] = (out["boom_rl"] + out["curve"]) / 2
    return out


def record(sh: pd.DataFrame, anchor: pd.Timestamp, path: Path = SHADOW_PATH, now: pd.Timestamp | None = None) -> pd.DataFrame:
    """Bewaar de schaduwvoorspelling: de laatste per (uur, dag vooruit, run van de dag), net als de voorspelhistorie."""
    now = now or pd.Timestamp.now(tz=TZ)
    rec = sh.copy()
    rec["anchor_day"] = pd.Timestamp(anchor).date().isoformat()
    rec["run_at"] = now.tz_convert("UTC")
    rec["slot"] = run_slot(now)
    rec.index.name = "time"
    hist = pd.concat([pd.read_parquet(path), rec[COLUMNS]]) if path.exists() else rec[COLUMNS]
    key = hist.reset_index()[["time", "horizon", "slot"]]
    hist = hist[~key.duplicated(keep="last").values].sort_index()
    hist.to_parquet(path)
    return hist


def score(prices: pd.Series, path: Path = SHADOW_PATH, slot: str = "middag") -> pd.DataFrame:
    """Afwijking per dag vooruit van elke variant op de uren waarvan de prijs bekend is (ct/kWh)."""
    h = pd.read_parquet(path)
    h = h[h["slot"] == slot]
    h = h.assign(actual=prices.reindex(h.index).values).dropna(subset=["actual"])
    rows = {}
    for k, g in h.groupby("horizon"):
        row = {"uren": len(g)}
        for v in ("boom", "curve", "boom_rl", "hybride_licht", "hybride"):
            e = (g[v] - g["actual"]).dropna() * 100
            row[f"{v}_fout"], row[f"{v}_boven_10ct"] = round(float(e.abs().mean()), 2) if len(e) else np.nan, int((e.abs() > 10).sum())
        rows[int(k)] = row
    return pd.DataFrame(rows).T


def run(prices: pd.Series, era5: pd.DataFrame, weather: pd.DataFrame, anchor: pd.Timestamp, boom: pd.DataFrame,
        fundamentals: pd.DataFrame | None = None) -> str:
    """Aanroep vanuit forecast.py. Geeft een korte tekst voor health.json; gooit een fout als het mislukt."""
    if fundamentals is None:
        fundamentals = pd.read_parquet(DATA_DIR / "entsoe_fundamentals.parquet")
    with_tree = os.environ.get("WATT_SCHADUW_BOOM", "1") != "0"
    sh = shadow(prices, era5, weather, anchor, boom, fundamentals, load_fuels(), with_tree=with_tree)
    hist = record(sh, anchor)
    d1 = sh[sh["horizon"] == min(HORIZONS)]
    return (f"{len(sh)} uur opgeslagen ({len(hist)} totaal); dag +1 boom {d1['boom'].mean() * 100:.1f} ct, "
            f"hybride {d1['hybride' if with_tree else 'hybride_licht'].mean() * 100:.1f} ct; "
            f"{'met' if bool(sh['gasschaal'].iloc[0]) else 'zonder'} gasschaal")


if __name__ == "__main__":
    pd.set_option("display.width", 250)
    print(score(pd.read_parquet(DATA_DIR / "prices_nl.parquet")["price"]).to_string())
