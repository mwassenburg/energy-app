"""Stap C: de schaduwopzet nagespeeld, met de residuele-lastschatting en de curve elke dag opnieuw getraind.

In stap A werd de schatting van de residuele last per 7 dagen hertraind. De dagelijkse run (hybride.py)
traint hem elke run opnieuw. Dit script speelt dat na en combineert het met de boommodellen uit stap A.

    python experiments/hybride_stap_c.py <prev_runs.csv.gz> <uitmap>
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from wattmodel import data, hybride
from wattmodel.backtest import fill_era5_gap, forecast_weather_for
from wattmodel.model import HORIZONS, local_day_index

TZ = "Europe/Amsterdam"


def main(prev_path: str, outdir: str) -> None:
    pd.set_option("display.width", 250); pd.set_option("display.max_columns", 40)
    prices = pd.read_parquet(data.DATA_DIR / "prices_nl.parquet")["price"]
    prev = pd.read_csv(prev_path, index_col="time")
    prev.index = pd.to_datetime(prev.index, utc=True)
    prev = prev.astype("float32")
    era5 = fill_era5_gap(data.load_weather(), prev)
    fund = pd.read_parquet(data.DATA_DIR / "entsoe_fundamentals.parquet")
    rl_all = hybride.residual_load_de(fund)
    fuels = hybride.load_fuels()
    rows = []
    for D in pd.date_range("2026-09-27", "2026-12-08", freq="D"):
        anchor = D + pd.Timedelta(days=1)
        anchor_end = (anchor + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
        known = prices[prices.index < anchor_end]
        rl = rl_all[rl_all.index < anchor.tz_localize(TZ).tz_convert("UTC")]
        rlm = hybride.rl_model(era5[era5.index < anchor_end], rl, rl.index.max())
        w = hybride.add_rl(forecast_weather_for(prev, era5, anchor), rlm)
        idx = np.concatenate([local_day_index(anchor + pd.Timedelta(days=k)) for k in HORIZONS])
        hor = np.concatenate([[k] * len(local_day_index(anchor + pd.Timedelta(days=k))) for k in HORIZONS])
        rl_hat = pd.Series(w["x_rl_hat"].reindex(idx).values, index=pd.DatetimeIndex(idx))
        c, scaled = hybride.curve_forecast(rl_hat, known, rl, fuels, D)
        rows.append(pd.DataFrame({"origin": D, "horizon": hor, "rl_hat_dag": rl_hat.values, "curve_dag": c.values, "gasschaal": scaled}, index=rl_hat.index))
        print(D.date(), flush=True)
    c = pd.concat(rows)
    c.index.name = "time"
    c.to_parquet(f"{outdir}/curve_dagelijks.parquet")
    key = ["origin", "horizon", "time"]
    df = pd.read_parquet(f"{outdir}/varianten3.parquet").merge(c.reset_index(), on=key)
    df["hybride_licht_dag"] = (df["boom"] + df["curve_dag"]) / 2
    df["hybride_dag"] = (df["b_rl"] + df["curve_dag"]) / 2
    df.to_parquet(f"{outdir}/varianten4.parquet")
    V = ["boom", "boom+bias", "curve", "curve_dag", "gem", "hybride_licht_dag", "hybride_dag"]
    mae = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: (q[v] - q["actual"]).abs().mean() * 100) for v in V}).round(2)  # noqa: E731
    gt = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: int(((q[v] - q["actual"]).abs() > 0.10).sum())) for v in V})  # noqa: E731
    for name, d in (("alle uren", df), ("schaars (> 57 GW)", df[df["rl"] > 57]), ("gewoon", df[df["rl"] <= 57]),
                    ("voor 3 dec", df[df["loc"] < "2026-12-03"]), ("3 t/m 9 dec", df[df["loc"] >= "2026-12-03"])):
        print(f"\n== {name}: fout (ct)\n{mae(d).to_string()}\n-- uren > 10 ct\n{gt(d).to_string()}")
    print("\n== fout residuele last (GW)")
    print(df.groupby("horizon").apply(lambda d: pd.Series({
        "week_mae": (d["rl_hat"] - d["rl"]).abs().mean(), "dag_mae": (d["rl_hat_dag"] - d["rl"]).abs().mean(),
        "week_bias_boven_57": (d["rl_hat"] - d["rl"])[d["rl"] > 57].mean(), "dag_bias_boven_57": (d["rl_hat_dag"] - d["rl"])[d["rl"] > 57].mean()})).round(2).to_string())


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
