"""Stap A van de backtest bias-laag en hybride model (9 dec 2026): de zware naspeelrun.

Speelt per dag D na alsof het 13:30 is (zelfde opzet als wattmodel.backtest): prijzen bekend t/m D+1
(ankerdag), weer na de ankerdag uit het Open-Meteo-archief van eerdere runs, hertrainen per 7 dagen.

    python experiments/hybride_stap_a.py basis  <prev_runs.csv.gz> <fuels.parquet> <uitmap>
    python experiments/hybride_stap_a.py fund   <prev_runs.csv.gz> <fuels.parquet> <uitmap>

basis  het boommodel zoals het live staat (76 kenmerken), zonder bias-laag
fund   hetzelfde boommodel plus fundamentals: geschatte Duitse residuele last per uur van de doeldag
       (uit de weersverwachting, zie rl_model) en gas- en CO2-prijs van twee dagen voor de ankerdag,
       getraind vanaf 2022 (de CO2-reeks begint eind 2021)
Ontleding: basis2022 (76 kenmerken, training vanaf 2022), rl (alleen residuele last), gas (alleen gas en CO2)

Schrijft per variant bt_<variant>.parquet (origin, horizon, forecast, actual) en, voor fund,
rl_hat.parquet (de geschatte residuele last per origin, horizon en uur). Geen wijziging aan het model.
"""
from __future__ import annotations

import sys
import time

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from wattmodel import data, fuels as fuelmod
from wattmodel.backtest import fill_era5_gap, forecast_weather_for
from wattmodel.features import calendar_features, weather_features
from wattmodel.model import HORIZONS, ForecastModel, TrainConfig, local_day_index

TZ = "Europe/Amsterdam"
START, END, EVERY = "2026-09-27", "2026-12-08", 7


def residual_load_de(fund: pd.DataFrame) -> pd.Series:
    """Duitse residuele last in GW (ENTSO-E day-ahead), zelfde som als merit.frame."""
    f = fund / 1000
    return (f["load_fc_de"] - f["wind_on_fc_de"] - f["wind_off_fc_de"] - f["solar_fc_de"].fillna(0)).dropna()


def rl_features(w: pd.DataFrame) -> pd.DataFrame:
    return pd.concat([weather_features(w), calendar_features(w.index)], axis=1)


def rl_model(era5: pd.DataFrame, rl: pd.Series, end: pd.Timestamp) -> HistGradientBoostingRegressor:
    """Residuele last uit weer en kalender, getraind op gemeten weer vanaf 2022 t/m `end`."""
    X = rl_features(era5[(era5.index >= "2022-01-01") & (era5.index <= end)])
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


def main(variant: str, prev_path: str, fuels_path: str, outdir: str) -> None:
    prices = data.load_prices()
    prev = pd.read_csv(prev_path, index_col="time")
    prev.index = pd.to_datetime(prev.index, utc=True)
    prev = prev.astype("float32")
    era5 = fill_era5_gap(data.load_weather(), prev)
    base_cols = list(era5.columns)
    fund = pd.read_parquet(data.DATA_DIR / "entsoe_fundamentals.parquet")
    rl = residual_load_de(fund)
    fuel_feats = fuelmod.daily_features(pd.read_parquet(fuels_path))[["ttf", "eua", "gas_cost"]]
    use_rl, use_gas = variant in ("fund", "rl"), variant in ("fund", "gas")
    cfg = TrainConfig(use_fuels=use_gas, train_start="2018-01-01" if variant == "basis" else "2022-01-01")
    rows, rl_rows = [], []
    model = rlm = trained = train_w = None
    for D in pd.date_range(START, END, freq="D"):
        anchor = D + pd.Timedelta(days=1)
        anchor_end = (anchor + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
        known = prices[prices.index < anchor_end]
        # ENTSO-E day-ahead is op 13:30 zeker bekend t/m vandaag (D)
        rl_end = anchor.tz_localize(TZ).tz_convert("UTC") - pd.Timedelta(hours=1)
        if trained is None or (anchor - trained).days >= EVERY:
            t0 = time.time()
            model = ForecastModel(cfg)
            train_w = era5
            if use_rl:
                rlm = rl_model(era5, rl, rl_end)
                train_w = add_rl(era5[era5.index < anchor_end], rlm)
            if use_gas:
                model.fuels = fuel_feats
            model.fit(known, train_w, end=known.index.max(), evaluate=False)
            trained = anchor
            print(f"{variant}: hertraind t/m {anchor.date()} in {time.time() - t0:.0f}s, {len(model.feature_names)} kenmerken", flush=True)
        w = forecast_weather_for(prev, era5[base_cols], anchor)
        if use_rl:
            w = add_rl(w, rlm)
        for k in HORIZONS:
            f = model.predict(known, w, anchor, k)
            rows.append(pd.DataFrame({"origin": D, "horizon": k, "forecast": f.values,
                                      "actual": prices.reindex(f.index).values}, index=f.index))
            if variant == "fund":
                idx = local_day_index(anchor + pd.Timedelta(days=k))
                rl_rows.append(pd.DataFrame({"origin": D, "horizon": k, "rl_hat": w["x_rl_hat"].reindex(idx).values}, index=idx))
    out = pd.concat(rows)
    out.index.name = "time"
    out.to_parquet(f"{outdir}/bt_{variant}.parquet")
    if rl_rows:
        r = pd.concat(rl_rows)
        r.index.name = "time"
        r.to_parquet(f"{outdir}/rl_hat.parquet")
    print(variant, "klaar", len(out), flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:5])
