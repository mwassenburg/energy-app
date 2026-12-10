"""Test C2 (10 dec 2026): residuele last uit 18 weerpunten en de curve over de foutmarge, nagespeeld.

Zelfde opzet als hybride_stap_c.py: per dag D doen alsof het 13:30 is, de schatting van de residuele
last en de curve elke dag opnieuw getraind, weer na de ankerdag uit het archief van eerdere runs.

    python experiments/c2_weerpunten.py ophalen <uitmap>
    python experiments/c2_weerpunten.py naspelen <prev_runs.csv.gz> <uitmap>

ophalen   gemeten weer vanaf 2022 (era5_de.parquet) en de verwachtingen van toen (prev_de.parquet)
          voor data.LOCATIONS_DE
naspelen  leest varianten4.parquet uit <uitmap> (stap C) en schrijft varianten5.parquet met
          rl_hat18, curve18_punt, curve18 (gemiddeld over de fouten van eerdere dagen, dus zonder
          voorkennis), hybride18_licht en hybride18. Drukt de afwijking voor en na af.
"""
from __future__ import annotations

import sys
import time

import numpy as np
import pandas as pd

from wattmodel import data, hybride
from wattmodel.backtest import fill_era5_gap, forecast_weather_for
from wattmodel.merit import curve
from wattmodel.model import HORIZONS, local_day_index

TZ = "Europe/Amsterdam"
START, END = "2026-09-27", "2026-12-08"
MIN_RES = 120   # uren met een bekende fout per dag vooruit voordat de marge meetelt


def ophalen(outdir: str) -> None:
    import datetime as dt
    data.fetch_weather_archive(dt.date(2022, 1, 1), dt.date.today(), data.LOCATIONS_DE).to_parquet(f"{outdir}/era5_de.parquet")
    frames = []
    for name, (lat, lon) in data.LOCATIONS_DE.items():
        for lead in range(1, 8):
            js = data._get("https://previous-runs-api.open-meteo.com/v1/forecast", {
                "latitude": lat, "longitude": lon, "start_date": "2026-09-20", "end_date": "2026-12-10", "timezone": "UTC",
                "hourly": ",".join(f"{v}_previous_day{lead}" for v in data.HOURLY_VARS)})
            frames.append(data._weather_frame(js, name))
            time.sleep(0.3)
    pd.concat(frames, axis=1).to_parquet(f"{outdir}/prev_de.parquet")


def naspelen(prev_path: str, outdir: str) -> None:
    pd.set_option("display.width", 250)
    prices = pd.read_parquet(data.DATA_DIR / "prices_nl.parquet")["price"]
    prev = pd.read_csv(prev_path, index_col="time")
    prev.index = pd.to_datetime(prev.index, utc=True)
    prev = pd.concat([prev.astype("float32"), pd.read_parquet(f"{outdir}/prev_de.parquet").reindex(prev.index)], axis=1)
    e5 = data.load_weather()
    e5 = e5[e5.index >= hybride.TRAIN_START]
    ede = pd.read_parquet(f"{outdir}/era5_de.parquet")
    base, de = list(e5.columns), list(ede.columns)
    era5 = fill_era5_gap(pd.concat([e5, ede.reindex(e5.index)], axis=1), prev)
    rl_all = hybride.residual_load_de(pd.read_parquet(data.DATA_DIR / "entsoe_fundamentals.parquet"))
    fuels = hybride.load_fuels()
    v4 = pd.read_parquet(f"{outdir}/varianten4.parquet")
    rows = []
    for D in pd.date_range(START, END, freq="D"):
        anchor = D + pd.Timedelta(days=1)
        a_utc = anchor.tz_localize(TZ).tz_convert("UTC")
        known, rl = prices[prices.index < a_utc + pd.Timedelta(days=1)], rl_all[rl_all.index < a_utc]
        tr = era5[era5.index < a_utc + pd.Timedelta(days=1)]
        rlm = hybride.rl_model18(tr[base], tr[de], rl, rl.index.max())
        w = forecast_weather_for(prev, era5, anchor)
        idx = np.concatenate([local_day_index(anchor + pd.Timedelta(days=k)) for k in HORIZONS])
        hor = np.concatenate([[k] * len(local_day_index(anchor + pd.Timedelta(days=k))) for k in HORIZONS])
        r = pd.DataFrame({"origin": D, "horizon": hor}, index=pd.DatetimeIndex(idx, name="time"))
        r["rl_hat18"] = rlm.predict(hybride.rl_features18(w[base], w[de]).reindex(idx))
        po, factor, _ = hybride.curve_params(known, rl, fuels, D)
        r["curve18_punt"] = curve(r["rl_hat18"].values, *po) * factor / 100
        # foutmarge per dag vooruit uit eerdere dagen waarvan de residuele last op D al gemeten is
        past = pd.concat(rows) if rows else r.iloc[:0]
        past = past[past.index < a_utc]
        past = past.assign(res=rl_all.reindex(past.index).values - past["rl_hat18"]).dropna(subset=["res"])
        spreads = {int(k): np.quantile(g["res"].values, hybride.SPREAD_QUANTILES) for k, g in past.groupby("horizon") if len(g) >= MIN_RES}
        r["curve18"] = hybride.expected_curve(r["rl_hat18"], r["horizon"], po, factor, spreads).values
        rows.append(r)
        print(D.date(), flush=True)
    df = v4.merge(pd.concat(rows).reset_index(), on=["origin", "horizon", "time"])
    df["hybride18_licht"], df["hybride18"] = (df["boom"] + df["curve18"]) / 2, (df["b_rl"] + df["curve18"]) / 2
    df.to_parquet(f"{outdir}/varianten5.parquet")
    V = ["boom", "hybride_licht_dag", "hybride_dag", "curve_dag", "curve18_punt", "curve18", "hybride18_licht", "hybride18"]
    mae = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: (q[v] - q["actual"]).abs().mean() * 100) for v in V}).round(2)  # noqa: E731
    gt = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: int(((q[v] - q["actual"]).abs() > 0.10).sum())) for v in V})  # noqa: E731
    for name, d in (("alle uren", df), ("schaars (> 57 GW)", df[df["rl"] > 57]), ("gewoon", df[df["rl"] <= 57])):
        print(f"\n== {name}: fout (ct)\n{mae(d).to_string()}\n-- uren > 10 ct\n{gt(d).to_string()}")
    print("\n== fout residuele last (GW): 5 punten en 18 punten")
    print(df.groupby("horizon").apply(lambda d: pd.Series({
        "mae_5": (d["rl_hat_dag"] - d["rl"]).abs().mean(), "mae_18": (d["rl_hat18"] - d["rl"]).abs().mean(),
        "bias_boven_57_5": (d["rl_hat_dag"] - d["rl"])[d["rl"] > 57].mean(), "bias_boven_57_18": (d["rl_hat18"] - d["rl"])[d["rl"] > 57].mean()})).round(2).to_string())


if __name__ == "__main__":
    {"ophalen": ophalen, "naspelen": naspelen}[sys.argv[1]](*sys.argv[2:])
