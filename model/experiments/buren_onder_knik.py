"""Residuele last van de buurlanden als opslag op de curve, alleen onder de knik (11 dec 2026).

Vervolg op Modelrapport aanvulling 3.11. Daar gaf de gemeten residuele last van Frankrijk, België, Nederland en
Oostenrijk samen op gewone uren 0,07 tot 0,38 ct winst in de curve, en boven 57 GW nergens. Hier de test met
een schatting vooruit uit het weer, in de hybride18, alleen op uren onder de knik.

Zelfde opzet als c2_weerpunten.py: per dag D doen alsof het 13:30 is, schatter en ijking elke dag opnieuw,
weer na de ankerdag uit het archief van eerdere runs.

    python experiments/buren_onder_knik.py ophalen <burenmap>
    python experiments/buren_onder_knik.py naspelen <prev_runs.csv.gz> <burenmap> <uitmap>

ophalen   gemeten vraag, wind en zon per land van Energy-Charts vanaf 2022 (ec_buren.parquet), gemeten weer
          (era5_buren.parquet) en de verwachtingen van toen (prev_buren.parquet) voor data.LOCATIONS_BUREN
naspelen  leest varianten5.parquet (stap C2) of varianten_nl.parquet uit <uitmap> en schrijft varianten_buren.parquet met
          rl_buren_hat, curve18_buren en hybride18_buren. Drukt de afwijking voor en na af.

Zonder voorkennis: de gemeten residuele last van de buren telt mee t/m D 12:00, de Duitse t/m D (ENTSO-E
day-ahead), prijzen t/m de ankerdag en de slotkoers van gisteren.
"""
from __future__ import annotations

import os
import sys
import time

import numpy as np
import pandas as pd

from wattmodel import data, hybride
from wattmodel.backtest import fill_era5_gap, forecast_weather_for
from wattmodel.model import HORIZONS, local_day_index

TZ = "Europe/Amsterdam"
START, END = "2026-09-27", "2026-12-08"
W0, W1 = "2026-10-05", "2026-12-10"   # doeluren, lokale tijd, tot (niet t/m) 10 dec: zelfde als aanvulling 3.7 en 2.5
KNIK = 57.0                            # grens gewone en schaarse uren in de meting (gemeten Duitse residuele last)


def ophalen(outdir: str) -> None:
    import datetime as dt
    end = dt.date.today()
    data.load_buren_ec(path=f"{outdir}/ec_buren.parquet", today=end)
    data.fetch_weather_archive(dt.date(2022, 1, 1), end, data.LOCATIONS_BUREN).to_parquet(f"{outdir}/era5_buren.parquet")
    frames = []
    for name, (lat, lon) in data.LOCATIONS_BUREN.items():
        for lead in range(1, 8):
            js = data._get("https://previous-runs-api.open-meteo.com/v1/forecast", {
                "latitude": lat, "longitude": lon, "start_date": "2026-09-20", "end_date": "2026-12-10", "timezone": "UTC",
                "hourly": ",".join(f"{v}_previous_day{lead}" for v in data.HOURLY_VARS)})
            frames.append(data._weather_frame(js, name))
            time.sleep(0.3)
    pd.concat(frames, axis=1).to_parquet(f"{outdir}/prev_buren.parquet")


def naspelen(prev_path: str, burendir: str, outdir: str) -> None:
    pd.set_option("display.width", 250)
    prices = pd.read_parquet(data.DATA_DIR / "prices_nl.parquet")["price"]
    prev = pd.read_csv(prev_path, index_col="time")
    prev.index = pd.to_datetime(prev.index, utc=True)
    prev = pd.concat([prev.astype("float32"), pd.read_parquet(f"{burendir}/prev_buren.parquet").reindex(prev.index)], axis=1)
    e5 = data.load_weather()
    e5 = e5[e5.index >= hybride.TRAIN_START]
    eb = pd.read_parquet(f"{burendir}/era5_buren.parquet")
    base, bu = list(e5.columns), list(eb.columns)
    era5 = fill_era5_gap(pd.concat([e5, eb.reindex(e5.index)], axis=1), prev)
    rl_all = hybride.residual_load_de(pd.read_parquet(data.DATA_DIR / "entsoe_fundamentals.parquet"))
    rlb_all = hybride.residual_load_buren(pd.read_parquet(f"{burendir}/ec_buren.parquet"))
    fuels = hybride.load_fuels()
    rows = []
    cache = f"{burendir}/buren_per_origin.parquet"
    for D in ([] if os.path.exists(cache) else pd.date_range(START, END, freq="D")):
        anchor = D + pd.Timedelta(days=1)
        a_utc = anchor.tz_localize(TZ).tz_convert("UTC")
        known, rl = prices[prices.index < a_utc + pd.Timedelta(days=1)], rl_all[rl_all.index < a_utc]
        rlb = rlb_all[rlb_all.index < (D + pd.Timedelta(hours=12)).tz_localize(TZ).tz_convert("UTC")]
        tr = era5[era5.index < a_utc + pd.Timedelta(days=1)]
        m = hybride.rl_model_buren(tr[base], tr[bu], rlb, rlb.index.max())
        w = forecast_weather_for(prev, era5, anchor)
        idx = np.concatenate([local_day_index(anchor + pd.Timedelta(days=k)) for k in HORIZONS])
        hor = np.concatenate([[k] * len(local_day_index(anchor + pd.Timedelta(days=k))) for k in HORIZONS])
        r = pd.DataFrame({"origin": D, "horizon": hor}, index=pd.DatetimeIndex(idx, name="time"))
        r["rl_buren_hat"] = m.predict(hybride.rl_features_buren(w[base], w[bu]).reindex(idx))
        po, factor, scaled = hybride.curve_params(known, rl, fuels, D)
        gc = hybride.gas_series(fuels, D) if scaled else None
        b, xm = hybride.fit_opslag(known, rl, rlb, po, gc, a_utc)
        r["knik"], r["factor"], r["b"], r["x_mean"] = po[3], factor, b, xm
        rows.append(r)
        print(D.date(), f"b={b:.4f} x_mean={xm:.1f} knik={po[3]:.1f}", flush=True)
    if rows:
        pd.concat(rows).reset_index().to_parquet(cache)
    rb = pd.read_parquet(cache)
    bron = f"{outdir}/varianten5.parquet"
    if not os.path.exists(bron):
        bron = f"{outdir}/varianten_nl.parquet"   # dezelfde naspeelrun, geschreven door experiments/nl_ned.py
    v5 = pd.read_parquet(bron)
    v5 = (v5 if "time" in v5 else v5.reset_index())[["origin", "horizon", "time", "b_rl", "curve18", "hybride18", "rl_hat18", "actual", "rl"]]
    df = v5.merge(rb, on=["origin", "horizon", "time"])
    df["rl_buren"] = rlb_all.reindex(pd.DatetimeIndex(df["time"])).values
    onder = (df["rl_hat18"] < df["knik"]).values
    add = np.where(onder, df["b"] * (df["rl_buren_hat"] - df["x_mean"]), 0.0) * df["factor"] / 100
    add_gemeten = np.where(onder, df["b"] * (df["rl_buren"] - df["x_mean"]), 0.0) * df["factor"] / 100
    df["curve18_buren"] = df["curve18"] + add
    df["hybride18_buren"] = (df["b_rl"] + df["curve18_buren"]) / 2
    df["hybride18_buren_gemeten"] = (df["b_rl"] + df["curve18"] + np.nan_to_num(add_gemeten)) / 2   # diagnose: perfecte buren
    df.to_parquet(f"{outdir}/varianten_buren.parquet")

    loc = pd.DatetimeIndex(df["time"]).tz_convert(TZ)
    df = df[(loc >= pd.Timestamp(W0, tz=TZ)) & (loc < pd.Timestamp(W1, tz=TZ)) & (df["horizon"] <= 5)]
    V = ["hybride18", "hybride18_buren", "curve18", "curve18_buren", "hybride18_buren_gemeten"]
    mae = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: (q[v] - q["actual"]).abs().mean() * 100) for v in V}).round(2)  # noqa: E731
    gt = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: int(((q[v] - q["actual"]).abs() > 0.10).sum())) for v in V})  # noqa: E731
    for name, d in (("alle uren", df), ("gewoon (<= 57 GW)", df[df["rl"] <= KNIK]), ("schaars (> 57 GW)", df[df["rl"] > KNIK]),
                    ("voor 3 dec", df[pd.DatetimeIndex(df["time"]).tz_convert(TZ) < pd.Timestamp("2026-12-03", tz=TZ)])):
        print(f"\n== {name}: fout (ct), {d.groupby('horizon').size().iloc[0]} uur per dag vooruit\n{mae(d).to_string()}\n-- uren > 10 ct\n{gt(d).to_string()}")
    print("\n== residuele last buren (GW): fout van de schatting, en sterkte b")
    print(df.groupby("horizon").apply(lambda d: pd.Series({
        "mae": (d["rl_buren_hat"] - d["rl_buren"]).abs().mean(), "bias": (d["rl_buren_hat"] - d["rl_buren"]).mean(),
        "aandeel_onder_knik": (d["rl_hat18"] < d["knik"]).mean()})).round(3).to_string())
    print(rb.groupby("origin")[["b", "x_mean", "knik", "factor"]].first().describe().round(4).to_string())


if __name__ == "__main__":
    {"ophalen": ophalen, "naspelen": naspelen}[sys.argv[1]](*sys.argv[2:])
