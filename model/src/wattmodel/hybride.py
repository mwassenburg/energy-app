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

Sinds 10 dec 2026 daarnaast, in eigen kolommen zodat de eerste meting ongemoeid blijft (test C2,
Modelrapport aanvulling 3.8 en experiments/c2_weerpunten.py):
  rl_hat18        dezelfde schatting met 13 extra Duitse weerpunten (data.LOCATIONS_DE), 18 in totaal
  curve18_punt    de curve op rl_hat18
  curve18         de curve gemiddeld over de foutmarge van rl_hat18 per dag vooruit. Boven de knik is de
                  curve steil, dus een onzekere residuele last hoort een hogere verwachte prijs te geven
  hybride18_licht gemiddelde van het gepubliceerde boommodel en curve18
  hybride18       gemiddelde van boom_rl en curve18
  rl_hat18_mix    rl_hat18 gemiddeld over drie weermodellen (data.WEATHER_MODELS: ECMWF, GFS, ICON) in plaats van
                  de standaardverwachting van Open-Meteo; waar ICON niet ver genoeg reikt telt het gemiddelde
                  van de andere twee (Modelrapport aanvulling 3.12)
  curve18_mix     de curve gemiddeld over de foutmarge van rl_hat18_mix
  hybride18_mix_licht, hybride18_mix   zoals hybride18_licht en hybride18, met curve18_mix
Sinds het voorstel voor aanvulling 3.14 (11 dec 2026, vervolg op 3.11), ook in eigen kolommen:
  rl_buren_hat    geschatte residuele last van Frankrijk, België, Nederland en Oostenrijk samen (GW): boommodel op
                  het weer van de vijf modelpunten en zes punten in de buurlanden (data.LOCATIONS_BUREN), getraind op
                  de gemeten waarden van Energy-Charts vanaf 2022
  curve18_buren   curve18 plus een opslag b * (rl_buren_hat - gemiddelde), alleen op uren waar rl_hat18 onder de
                  knik ligt; b elke run geijkt op de 60 dagen ervoor (fit_opslag). Boven de knik gelijk aan curve18
  hybride18_buren gemiddelde van boom_rl en curve18_buren
  Uit te zetten met WATT_SCHADUW_BUREN=0.
Lukt het ophalen van het extra weer niet, dan blijven deze kolommen leeg en loopt de rest door.

Sinds 11 dec 2026 (Modelrapport aanvulling 3.15, experiments/nl_ned.py), in eigen kolommen:
  rl_nl_ned       Nederlandse residuele last (GW) uit de NED-verwachting: vraag min wind op land, wind op zee
                  en zon, op de schaal van ENTSO-E gebracht (zie ned.offset)
  curve18_nl      curve18 plus een opslag op de Nederlandse residuele last, alleen op uren waar rl_hat18 onder
                  de knik ligt. De sterkte wordt elke run geijkt op de 60 dagen ervoor, met de day-ahead
                  verwachting van ENTSO-E voor NL en DE (fit_opslag, apply_opslag; ook bruikbaar voor de buurlanden)
  hybride18_nl    gemiddelde van boom_rl en curve18_nl
Uit te zetten met WATT_SCHADUW_NL=0. Mislukt NED, dan blijven alleen deze kolommen leeg.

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
from . import data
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
           "rl_hat", "gasschaal", "rl_hat18", "curve18_punt", "curve18", "hybride18_licht", "hybride18",
           "rl_hat18_mix", "curve18_mix", "hybride18_mix_licht", "hybride18_mix",
           "rl_buren_hat", "curve18_buren", "hybride18_buren", "rl_nl_ned", "curve18_nl", "hybride18_nl"]
VARIANTS = ("boom", "curve", "boom_rl", "hybride_licht", "hybride", "curve18_punt", "curve18", "hybride18_licht", "hybride18",
            "curve18_mix", "hybride18_mix_licht", "hybride18_mix", "curve18_buren", "hybride18_buren", "curve18_nl", "hybride18_nl")
SPREAD_SEED = DATA_DIR / "rl18_spreiding.csv"   # foutmarge van rl_hat18 per dag vooruit uit de naspeelrun 5 okt t/m 9 dec 2026
SPREAD_SEED_MIX = DATA_DIR / "rl18mix_spreiding.csv"   # hetzelfde voor rl_hat18_mix
SPREAD_MIN_HOURS = 240                          # vanaf zoveel verschillende eigen uren per dag vooruit telt de live gemeten marge
SPREAD_SLOT = "middag"                          # de run waaruit de live marge komt: één schatting per uur
SPREAD_QUANTILES = np.linspace(0.025, 0.975, 39)


def residual_load_de(fundamentals: pd.DataFrame) -> pd.Series:
    """Duitse residuele last in GW (ENTSO-E day-ahead), zelfde som als merit.frame."""
    f = fundamentals / 1000
    return (f["load_fc_de"] - f["wind_on_fc_de"] - f["wind_off_fc_de"] - f["solar_fc_de"].fillna(0)).dropna()


def residual_load_nl(fundamentals: pd.DataFrame) -> pd.Series:
    """Nederlandse residuele last in GW (ENTSO-E day-ahead): vraag min wind op land, wind op zee en zon."""
    f = fundamentals / 1000
    return (f["load_fc_nl"] - f["wind_on_fc_nl"] - f["wind_off_fc_nl"].fillna(0) - f["solar_fc_nl"].fillna(0)).dropna()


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


# --- residuele last met de extra Duitse punten ---------------------------------------------------------

def rl_features18(w: pd.DataFrame, w_de: pd.DataFrame) -> pd.DataFrame:
    """Kenmerken van rl_features plus de 13 extra Duitse punten: ruwe reeksen, een windvermogen per punt
    en gemiddelden voor wind op land, wind op zee, straling en temperatuur."""
    e = w_de.reindex(w.index)
    wind = [c for c in e if c.endswith("wind_speed_100m")]
    power = np.clip(e[wind] / 45.0, 0, 1) ** 3
    power.columns = [c.replace("wind_speed_100m", "pw") for c in wind]
    sea = [c for c in power if c.startswith(("de_bight", "de_baltic"))]
    out = pd.concat([e, power], axis=1)
    out["de_pw_mean"] = power.mean(axis=1)
    out["de_pw_on"] = power.drop(columns=sea).mean(axis=1)
    out["de_pw_off"] = power[sea].mean(axis=1)
    out["de_rad"] = e[[c for c in e if c.endswith("shortwave_radiation")]].mean(axis=1)
    out["de_temp"] = e[[c for c in e if c.endswith("temperature_2m")]].mean(axis=1)
    out["de_hdd"] = np.clip(15 - out["de_temp"], 0, None)
    day = out.index.tz_convert(TZ).floor("D")
    for c in ("de_pw_mean", "de_rad", "de_temp"):
        out[f"{c}_day"] = out.groupby(day)[c].transform("mean").values
    return pd.concat([rl_features(w), out.astype("float32")], axis=1)


def rl_model18(era5: pd.DataFrame, era5_de: pd.DataFrame, rl: pd.Series, end: pd.Timestamp) -> HistGradientBoostingRegressor:
    """Zoals rl_model, op de 18 punten. Traint op de uren waarvoor beide weerbestanden gevuld zijn."""
    X = rl_features18(era5[(era5.index >= TRAIN_START) & (era5.index <= end)], era5_de)
    y = rl.reindex(X.index)
    m = y.notna() & (X.notna().mean(axis=1) > 0.8)
    age = (end - X.index[m]).days.values
    return HistGradientBoostingRegressor(loss="squared_error", learning_rate=0.06, max_iter=400, max_leaf_nodes=31,
                                         min_samples_leaf=40, l2_regularization=1.0, random_state=42
                                         ).fit(X[m], y[m], sample_weight=0.5 ** (age / 365.0))


def live_weather_de(era5_de: pd.DataFrame, fc: pd.DataFrame | None = None) -> pd.DataFrame:
    """Gemeten weer op de extra punten, aangevuld met de verwachting (zeven dagen terug dicht het gat van ERA5).
    Zonder `fc` wordt de verwachting opgehaald, met het vangnet van data.load_weather_de_forecast."""
    if fc is None:
        fc = data.load_weather_de_forecast()[0]
    fc = fc[era5_de.columns]
    w = pd.concat([era5_de[era5_de.index < fc.index.min()], fc])
    return w[~w.index.duplicated(keep="last")].sort_index()


def live_weather_models(era5: pd.DataFrame, era5_de: pd.DataFrame, fc: dict[str, pd.DataFrame]) -> dict[str, tuple[pd.DataFrame, pd.DataFrame]]:
    """Per weermodel het weer op de vijf gewone en de dertien extra punten: gemeten, aangevuld met de verwachting
    van dat model."""
    out = {}
    for m, f in fc.items():
        w = pd.concat([era5[era5.index < f.index.min()], f[era5.columns]])
        out[m] = (w[~w.index.duplicated(keep="last")].sort_index(), live_weather_de(era5_de, f))
    return out


def spread(rl: pd.Series, path: Path = SHADOW_PATH, seed: Path = SPREAD_SEED, col: str = "rl_hat18") -> dict[int, np.ndarray]:
    """Foutmarge van rl_hat18 (of een andere kolom `col`) per dag vooruit, als 39 kwantielen van (gemeten min geschat) in GW.

    Uit de eigen schaduwhistorie zodra daar per dag vooruit genoeg uren met een gemeten residuele last in
    staan, anders uit de naspeelrun. Ontbreekt beide, dan geen marge en is curve18 gelijk aan curve18_punt.

    De drempel telt verschillende uren, niet rijen: de historie bewaart per uur drie runs (ochtend, middag,
    avond) en die hangen sterk samen. We nemen per uur alleen de middagrun, net als score() en de naspeelrun."""
    out: dict[int, np.ndarray] = {}
    if seed.exists():
        t = pd.read_csv(seed, index_col=0)
        out = {int(k): t.loc[k].values.astype(float) for k in t.index}
    if path.exists():
        h = pd.read_parquet(path)
        if col in h:
            if "slot" in h:
                h = h[h["slot"] == SPREAD_SLOT]
            h = h.assign(res=rl.reindex(h.index).values - h[col]).dropna(subset=["res"])
            for k, g in h.groupby("horizon"):
                g = g[~g.index.duplicated(keep="last")]
                if len(g) >= SPREAD_MIN_HOURS:
                    out[int(k)] = np.quantile(g["res"].values, SPREAD_QUANTILES)
    return out


def expected_curve(rl_hat: pd.Series, horizon: pd.Series, po: tuple, factor: float, spreads: dict[int, np.ndarray]) -> pd.Series:
    """Verwachte curveprijs in EUR/kWh: de curve gemiddeld over de foutmarge van de residuele last."""
    value = curve(rl_hat.values, *po)
    for k in np.unique(horizon.values):
        e = spreads.get(int(k))
        if e is not None:
            m = horizon.values == k
            value[m] = curve(rl_hat.values[m][:, None] + e[None, :], *po).mean(axis=1)
    return pd.Series(value * factor / 100, index=rl_hat.index)


# --- residuele last van de buurlanden (Modelrapport aanvulling 3.11 en het voorstel 3.14) -------------------

BUREN = ("fr", "be", "nl", "at")


def residual_load_buren(ec: pd.DataFrame, landen: tuple = BUREN) -> pd.Series:
    """Gemeten residuele last van de buren samen in GW: per land vraag min wind en zon (Energy-Charts), opgeteld.
    Een uur waarop één land ontbreekt, blijft leeg."""
    parts = []
    for c in landen:
        wind = sum(ec[f"{c}_{k}"].fillna(0) for k in ("wind_on", "wind_off") if f"{c}_{k}" in ec)
        parts.append(ec[f"{c}_load"] - wind - ec[f"{c}_solar"].fillna(0))
    return pd.concat(parts, axis=1).sum(axis=1, min_count=len(landen)).dropna()


def rl_features_buren(w: pd.DataFrame, w_buren: pd.DataFrame) -> pd.DataFrame:
    """Kenmerken van rl_features plus de weerpunten in de buurlanden: ruwe reeksen, een windvermogen per punt
    en gemiddelden voor wind, straling en temperatuur (met graaddagen: Frankrijk verwarmt elektrisch)."""
    e = w_buren.reindex(w.index)
    wind = [c for c in e if c.endswith("wind_speed_100m")]
    power = np.clip(e[wind] / 45.0, 0, 1) ** 3
    power.columns = [c.replace("wind_speed_100m", "pw") for c in wind]
    out = pd.concat([e, power], axis=1)
    out["bu_pw_mean"] = power.mean(axis=1)
    out["bu_rad"] = e[[c for c in e if c.endswith("shortwave_radiation")]].mean(axis=1)
    out["bu_temp"] = e[[c for c in e if c.endswith("temperature_2m")]].mean(axis=1)
    out["bu_hdd"] = np.clip(15 - out["bu_temp"], 0, None)
    day = out.index.tz_convert(TZ).floor("D")
    for c in ("bu_pw_mean", "bu_rad", "bu_temp"):
        out[f"{c}_day"] = out.groupby(day)[c].transform("mean").values
    return pd.concat([rl_features(w), out.astype("float32")], axis=1)


def rl_model_buren(era5: pd.DataFrame, era5_buren: pd.DataFrame, rl_buren: pd.Series, end: pd.Timestamp) -> HistGradientBoostingRegressor:
    """Residuele last van de buren uit weer en kalender, getraind op gemeten weer vanaf 2022 t/m `end`."""
    X = rl_features_buren(era5[(era5.index >= TRAIN_START) & (era5.index <= end)], era5_buren)
    y = rl_buren.reindex(X.index)
    m = y.notna() & (X.notna().mean(axis=1) > 0.8)
    age = (end - X.index[m]).days.values
    return HistGradientBoostingRegressor(loss="squared_error", learning_rate=0.06, max_iter=400, max_leaf_nodes=31,
                                         min_samples_leaf=40, l2_regularization=1.0, random_state=42
                                         ).fit(X[m], y[m], sample_weight=0.5 ** (age / 365.0))


# --- opslag onder de knik (gedeeld door hybride18_buren en hybride18_nl) -----------------------------------

def fit_opslag(prices: pd.Series, rl: pd.Series, x: pd.Series, po: tuple, gc: pd.Series | None, end: pd.Timestamp,
               window_days: int = CURVE_WINDOW_DAYS) -> tuple[float, float]:
    """Sterkte van de opslag op de curve voor een extra verklarende reeks `x`, alleen onder de knik.

    Op de `window_days` dagen voor `end` (UTC, exclusief), op uren waar de gemeten Duitse residuele last onder
    de knik po[3] ligt: wat de curve niet verklaart (in dezelfde eenheid als fit_curve: prijs gedeeld door de
    kostprijs als `gc` gegeven is, anders ct) tegen x min zijn gemiddelde. Geeft (b, gemiddelde van x).
    Te weinig uren: (0, 0), dus geen opslag."""
    d = pd.DataFrame({"p": prices * 100, "rl": rl, "x": x}).loc[end - pd.Timedelta(days=window_days):end - pd.Timedelta(hours=1)].dropna()
    if gc is not None:
        day = pd.DatetimeIndex(d.index.tz_convert(TZ).date) - pd.Timedelta(days=1)
        d["y"] = d["p"].values / gc.reindex(day).values
    else:
        d["y"] = d["p"]
    d = d[(d["rl"] > 20) & (d["rl"] < po[3]) & np.isfinite(d["y"])]
    if len(d) < 24 * 14:
        return 0.0, 0.0
    res = d["y"].values - curve(d["rl"].values, *po)
    xc = d["x"].values - d["x"].mean()
    return float((xc * (res - res.mean())).sum() / (xc ** 2).sum()), float(d["x"].mean())


def apply_opslag(value: pd.Series, rl_hat: pd.Series, x_hat: pd.Series, po: tuple, factor: float, b: float,
                 x_mean: float) -> pd.Series:
    """Curveprijs (EUR/kWh) plus de opslag b * (x - gemiddelde), alleen waar de geschatte Duitse residuele last
    onder de knik ligt. Boven de knik, of zonder x, blijft de curve ongewijzigd."""
    onder = (rl_hat.values < po[3]) & np.isfinite(x_hat.values)
    add = np.where(onder, b * (x_hat.values - x_mean), 0.0) * factor / 100
    return pd.Series(value.values + add, index=value.index)


def gas_series(fuels: pd.DataFrame | None, today: pd.Timestamp) -> pd.Series | None:
    """De kostprijsreeks zoals curve_params hem gebruikt, of None als hij te oud is of ontbreekt."""
    if fuels is None or not len(fuels):
        return None
    series = gas_cost(fuels)
    known = series[series.index < today]
    return series if len(known) and (today - known.index.max()).days <= MAX_FUEL_AGE_DAYS else None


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


def curve_params(prices: pd.Series, rl: pd.Series, fuels: pd.DataFrame | None,
                 today: pd.Timestamp) -> tuple[tuple[float, float, float, float], float, bool]:
    """De geijkte curve voor de run van `today` (lokale dag): parameters, schaalfactor naar ct/kWh en
    of de gasschaal is gebruikt."""
    end = (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
    gc, gc_now = None, None
    if fuels is not None and len(fuels):
        series = gas_cost(fuels)
        known = series[series.index < today]          # laatste slot dat bij de run zeker bekend is
        if len(known) and (today - known.index.max()).days <= MAX_FUEL_AGE_DAYS:
            gc, gc_now = series, float(known.iloc[-1])
    po, scaled = fit_curve(prices, rl, gc, end)
    return po, (gc_now if scaled else 1.0), scaled


# --- opslag onder de knik (gedeeld door hybride18_buren en hybride18_nl) -----------------------------------

def fit_opslag(prices: pd.Series, rl: pd.Series, x: pd.Series, po: tuple, gc: pd.Series | None, end: pd.Timestamp,
               window_days: int = CURVE_WINDOW_DAYS) -> tuple[float, float]:
    """Sterkte van de opslag op de curve voor een extra verklarende reeks `x`, alleen onder de knik.

    Op de `window_days` dagen voor `end` (UTC, exclusief), op uren waar de gemeten Duitse residuele last onder
    de knik po[3] ligt: wat de curve niet verklaart (in dezelfde eenheid als fit_curve: prijs gedeeld door de
    kostprijs als `gc` gegeven is, anders ct) tegen x min zijn gemiddelde. Geeft (b, gemiddelde van x).
    Te weinig uren: (0, 0), dus geen opslag."""
    d = pd.DataFrame({"p": prices * 100, "rl": rl, "x": x}).loc[end - pd.Timedelta(days=window_days):end - pd.Timedelta(hours=1)].dropna()
    if gc is not None:
        day = pd.DatetimeIndex(d.index.tz_convert(TZ).date) - pd.Timedelta(days=1)
        d["y"] = d["p"].values / gc.reindex(day).values
    else:
        d["y"] = d["p"]
    d = d[(d["rl"] > 20) & (d["rl"] < po[3]) & np.isfinite(d["y"])]
    if len(d) < 24 * 14:
        return 0.0, 0.0
    res = d["y"].values - curve(d["rl"].values, *po)
    xc = d["x"].values - d["x"].mean()
    return float((xc * (res - res.mean())).sum() / (xc ** 2).sum()), float(d["x"].mean())


def apply_opslag(value: pd.Series, rl_hat: pd.Series, x_hat: pd.Series, po: tuple, factor: float, b: float,
                 x_mean: float) -> pd.Series:
    """Curveprijs (EUR/kWh) plus de opslag b * (x - gemiddelde), alleen waar de geschatte Duitse residuele last
    onder de knik ligt. Boven de knik, of zonder x, blijft de curve ongewijzigd."""
    onder = (rl_hat.values < po[3]) & np.isfinite(x_hat.values)
    add = np.where(onder, b * (x_hat.values - x_mean), 0.0) * factor / 100
    return pd.Series(value.values + add, index=value.index)


def gas_series(fuels: pd.DataFrame | None, today: pd.Timestamp) -> pd.Series | None:
    """De kostprijsreeks zoals curve_params hem gebruikt, of None als hij te oud is of ontbreekt."""
    if fuels is None or not len(fuels):
        return None
    series = gas_cost(fuels)
    known = series[series.index < today]
    return series if len(known) and (today - known.index.max()).days <= MAX_FUEL_AGE_DAYS else None


def curve_forecast(rl_hat: pd.Series, prices: pd.Series, rl: pd.Series, fuels: pd.DataFrame | None,
                   today: pd.Timestamp) -> tuple[pd.Series, bool]:
    """Curveprijs in EUR/kWh voor de uren van `rl_hat`. `today` is de lokale dag van de run."""
    po, factor, scaled = curve_params(prices, rl, fuels, today)
    return pd.Series(curve(rl_hat.values, *po) * factor / 100, index=rl_hat.index, name="curve"), scaled


# --- schaduwrun ------------------------------------------------------------------------------------

def shadow(prices: pd.Series, era5: pd.DataFrame, weather: pd.DataFrame, anchor: pd.Timestamp, boom: pd.DataFrame,
           fundamentals: pd.DataFrame, fuels: pd.DataFrame | None, today: pd.Timestamp | None = None,
           with_tree: bool = True, era5_de: pd.DataFrame | None = None, weather_de: pd.DataFrame | None = None,
           spreads: dict[int, np.ndarray] | None = None,
           weather_models: dict[str, tuple[pd.DataFrame, pd.DataFrame]] | None = None,
           spreads_mix: dict[int, np.ndarray] | None = None,
           era5_buren: pd.DataFrame | None = None, weather_buren: pd.DataFrame | None = None,
           rl_buren: pd.Series | None = None, rl_nl: pd.Series | None = None) -> pd.DataFrame:
    """Reken de hybride varianten uit voor de zeven dagen na de ankerdag.

    `boom` is de uitvoer van ForecastModel.forecast_week (kolommen forecast en horizon), zonder bias-laag.
    Met `era5_de` en `weather_de` (gemeten en verwacht weer op de extra Duitse punten) komen daar de
    kolommen op 18 punten bij; `spreads` is de foutmarge per dag vooruit uit spread().
    Met `weather_models` (per weermodel het weer op de gewone en de extra punten, zie live_weather_models) komen
    de kolommen van de mix erbij: dezelfde schatter, per model toegepast en daarna gemiddeld.
    Met `era5_buren`, `weather_buren` (weer op de punten in de buurlanden) en `rl_buren` (hun gemeten residuele
    last) komen rl_buren_hat, curve18_buren en hybride18_buren erbij: curve18 met een opslag voor de buren,
    alleen op uren waar rl_hat18 onder de knik ligt.
    Met `rl_nl` (de Nederlandse residuele last uit NED, GW, op de schaal van ENTSO-E) komen curve18_nl en
    hybride18_nl erbij: curve18 met een opslag onder de knik."""
    today = (today or pd.Timestamp.now(tz=TZ)).tz_localize(None).normalize()
    rl = residual_load_de(fundamentals)
    rl = rl[rl.index < (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")]   # gemeten t/m vandaag
    rlm = rl_model(era5, rl, rl.index.max())
    w = add_rl(weather, rlm)
    out = pd.DataFrame({"horizon": boom["horizon"].astype(int), "boom": boom["forecast"]}, index=boom.index)
    out["rl_hat"] = w["x_rl_hat"].reindex(out.index).values
    po, factor, scaled = curve_params(prices, rl, fuels, today)
    out["curve"], out["gasschaal"] = curve(out["rl_hat"].values, *po) * factor / 100, scaled
    out["hybride_licht"] = (out["boom"] + out["curve"]) / 2
    out["boom_rl"] = np.nan
    if with_tree:
        m = ForecastModel(TrainConfig(train_start=TRAIN_START))
        m.fit(prices, add_rl(era5, rlm), end=prices.index.max(), evaluate=False)
        fc = m.forecast_week(prices, w, anchor)
        out["boom_rl"] = fc["forecast"].reindex(out.index).values
    out["hybride"] = (out["boom_rl"] + out["curve"]) / 2
    for c in ("rl_hat18", "curve18_punt", "curve18", "rl_hat18_mix", "curve18_mix"):
        out[c] = np.nan
    if era5_de is not None and weather_de is not None:
        rlm18 = rl_model18(era5, era5_de, rl, rl.index.max())
        X = rl_features18(weather, weather_de).reindex(out.index)
        ok = X.notna().mean(axis=1) > 0.8
        out.loc[ok, "rl_hat18"] = rlm18.predict(X[ok])
        f = out[ok]
        out.loc[ok, "curve18_punt"] = curve(f["rl_hat18"].values, *po) * factor / 100
        out.loc[ok, "curve18"] = expected_curve(f["rl_hat18"], f["horizon"], po, factor, spreads or {}).values
        est = {}
        for name, (w_m, w_de_m) in (weather_models or {}).items():
            Xm = rl_features18(w_m, w_de_m).reindex(out.index)
            okm = Xm.notna().mean(axis=1) > 0.95   # een model dat op dit uur maar half reikt telt niet mee
            est[name] = pd.Series(np.nan, index=out.index)
            if okm.any():
                est[name][okm] = rlm18.predict(Xm[okm])
        if est:
            out["rl_hat18_mix"] = pd.DataFrame(est).mean(axis=1)   # ontbreekt een model op een uur, dan de rest
            okx = out["rl_hat18_mix"].notna()
            f = out[okx]
            out.loc[okx, "curve18_mix"] = expected_curve(f["rl_hat18_mix"], f["horizon"], po, factor, spreads_mix or {}).values
    for c in ("rl_buren_hat", "curve18_buren"):
        out[c] = np.nan
    if era5_buren is not None and weather_buren is not None and rl_buren is not None and len(rl_buren) and out["curve18"].notna().any():
        rlb = rl_buren[rl_buren.index < (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")]
        mb = rl_model_buren(era5, era5_buren, rlb, rlb.index.max())
        Xb = rl_features_buren(weather, weather_buren).reindex(out.index)
        okb = (Xb.notna().mean(axis=1) > 0.8) & out["curve18"].notna()
        if okb.any():
            out.loc[okb, "rl_buren_hat"] = mb.predict(Xb[okb])
            end = (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
            b, xm = fit_opslag(prices, rl, rlb, po, gas_series(fuels, today) if scaled else None, end)
            f = out[okb]
            out.loc[okb, "curve18_buren"] = apply_opslag(f["curve18"], f["rl_hat18"], f["rl_buren_hat"], po, factor, b, xm).values
    out["hybride18_licht"] = (out["boom"] + out["curve18"]) / 2
    out["hybride18"] = (out["boom_rl"] + out["curve18"]) / 2
    out["hybride18_buren"] = (out["boom_rl"] + out["curve18_buren"]) / 2
    out["hybride18_mix_licht"] = (out["boom"] + out["curve18_mix"]) / 2
    out["hybride18_mix"] = (out["boom_rl"] + out["curve18_mix"]) / 2
    out["rl_nl_ned"], out["curve18_nl"] = np.nan, np.nan
    if rl_nl is not None and out["curve18"].notna().any():
        try:   # de NL-kolommen mogen de rest van de schaduw nooit raken
            end = (today + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
            b, mean = fit_opslag(prices, rl, residual_load_nl(fundamentals), po, gas_series(fuels, today) if scaled else None, end)
            out["rl_nl_ned"] = rl_nl.reindex(out.index).values
            ok = out["curve18"].notna()
            out.loc[ok, "curve18_nl"] = apply_opslag(out.loc[ok, "curve18"], out.loc[ok, "rl_hat18"], out.loc[ok, "rl_nl_ned"],
                                                     po, factor, b, mean).values
        except Exception as e:  # noqa: BLE001
            out["rl_nl_ned"], out["curve18_nl"] = np.nan, np.nan
            log.warning("NL-opslag overgeslagen: %s", e)
    out["hybride18_nl"] = (out["boom_rl"] + out["curve18_nl"]) / 2
    return out


def record(sh: pd.DataFrame, anchor: pd.Timestamp, path: Path = SHADOW_PATH, now: pd.Timestamp | None = None) -> pd.DataFrame:
    """Bewaar de schaduwvoorspelling: de laatste per (uur, dag vooruit, run van de dag), net als de voorspelhistorie."""
    now = now or pd.Timestamp.now(tz=TZ)
    rec = sh.copy()
    rec["anchor_day"] = pd.Timestamp(anchor).date().isoformat()
    rec["run_at"] = now.tz_convert("UTC")
    rec["slot"] = run_slot(now)
    rec.index.name = "time"
    rec = rec.reindex(columns=COLUMNS)
    hist = pd.concat([pd.read_parquet(path).reindex(columns=COLUMNS), rec]) if path.exists() else rec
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
        for v in VARIANTS:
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
    era5_de = weather_de = spreads = None
    note18, bron18 = "18 punten uit (WATT_SCHADUW_18=0)", ""
    if os.environ.get("WATT_SCHADUW_18", "1") != "0":
        try:   # het extra weer mag de eerste schaduwmeting nooit raken
            era5_de = data.load_weather_de()
            fc_de, bron18 = data.load_weather_de_forecast()
            weather_de = live_weather_de(era5_de, fc_de)
            spreads = spread(residual_load_de(fundamentals))
            note18 = ""
        except Exception as e:  # noqa: BLE001
            era5_de = weather_de = None
            note18 = f"18 punten mislukt: {e}"
            log.warning("schaduw op 18 punten overgeslagen: %s", e)
    weather_models = spreads_mix = None
    note_mix = "mix uit"
    if era5_de is not None and os.environ.get("WATT_SCHADUW_MIX", "1") != "0":
        try:   # de mix mag de kolommen op 18 punten nooit raken: eigen aanvraag, eigen terugval
            fc_m, bron_mix = data.load_weather_models_forecast()
            weather_models = live_weather_models(era5, era5_de, fc_m)
            spreads_mix = spread(residual_load_de(fundamentals), seed=SPREAD_SEED_MIX, col="rl_hat18_mix")
            note_mix = bron_mix
        except Exception as e:  # noqa: BLE001
            weather_models = None
            note_mix = f"mix mislukt: {e}"
            log.warning("schaduw met mix van weermodellen overgeslagen: %s", e)
    era5_bu = weather_bu = rl_bu = None
    note_buren = "buren uit"
    if era5_de is not None and os.environ.get("WATT_SCHADUW_BUREN", "1") != "0":
        try:   # de buren mogen de andere kolommen nooit raken: eigen aanvragen, eigen terugval
            era5_bu = data.load_weather_buren()
            fc_bu, bron_bu = data.load_weather_buren_forecast()
            weather_bu = live_weather_de(era5_bu, fc_bu)
            rl_bu = residual_load_buren(data.load_buren_ec())
            note_buren = bron_bu
        except Exception as e:  # noqa: BLE001
            era5_bu = weather_bu = rl_bu = None
            note_buren = f"buren mislukt: {e}"
            log.warning("schaduw met de buurlanden overgeslagen: %s", e)
    rl_nl, note_nl = None, "NL uit"
    if era5_de is not None and os.environ.get("WATT_SCHADUW_NL", "1") != "0":
        try:   # NED mag de andere kolommen nooit raken
            from . import ned
            raw, bron_nl = ned.residual_load_now()
            off = ned.offset(residual_load_nl(fundamentals), pd.Timestamp.now(tz="UTC"))
            rl_nl, note_nl = raw + off, f"NED {bron_nl}, verschil met ENTSO-E {off:+.1f} GW"
        except Exception as e:  # noqa: BLE001
            note_nl = f"NL mislukt: {e}"
            log.warning("schaduw met NL residuele last overgeslagen: %s", e)
    sh = shadow(prices, era5, weather, anchor, boom, fundamentals, load_fuels(), with_tree=with_tree,
                era5_de=era5_de, weather_de=weather_de, spreads=spreads, weather_models=weather_models, spreads_mix=spreads_mix,
                era5_buren=era5_bu, weather_buren=weather_bu, rl_buren=rl_bu, rl_nl=rl_nl)
    hist = record(sh, anchor)
    d1 = sh[sh["horizon"] == min(HORIZONS)]
    if weather_models is not None:
        note_mix = f"mix: {d1['hybride18_mix' if with_tree else 'hybride18_mix_licht'].mean() * 100:.1f} ct" + (f" ({note_mix})" if note_mix else "")
    if rl_bu is not None:
        note_buren = f"buren: {d1['hybride18_buren' if with_tree else 'curve18_buren'].mean() * 100:.1f} ct" + (f" ({note_buren})" if note_buren else "")
    if not note18:
        note18 = f"18 punten: {d1['hybride18' if with_tree else 'hybride18_licht'].mean() * 100:.1f} ct" + (f" ({bron18})" if bron18 else "")
    return (f"{len(sh)} uur opgeslagen ({len(hist)} totaal); dag +1 boom {d1['boom'].mean() * 100:.1f} ct, "
            f"hybride {d1['hybride' if with_tree else 'hybride_licht'].mean() * 100:.1f} ct; "
            f"{'met' if bool(sh['gasschaal'].iloc[0]) else 'zonder'} gasschaal; {note18}; {note_mix}; {note_buren}; {note_nl}")


if __name__ == "__main__":
    pd.set_option("display.width", 250)
    print(score(pd.read_parquet(DATA_DIR / "prices_nl.parquet")["price"]).to_string())
