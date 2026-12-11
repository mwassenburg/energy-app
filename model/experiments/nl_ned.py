"""Test C6 (11 dec 2026): de Nederlandse residuele last uit NED als opslag onder de knik, nagespeeld.

Zelfde opzet als c2_weerpunten.py: per dag D doen alsof het 13:30 is (middagrun, ankerdag D+1), de
schatting van de residuele last op 18 punten, de curve en de foutmarge elke dag opnieuw. Daarbovenop:

  curve18_nl      curve18 plus b * (x - gemiddelde) op uren waar rl_hat18 onder de knik ligt (hybride.apply_opslag),
                  met x de NED-verwachting van de Nederlandse residuele last (vraag min wind op land, wind op zee
                  en zon) uit de snapshot van de avond voor D, op ENTSO-E-schaal gebracht met ned.offset.
                  b wordt per dag geijkt op de 60 dagen ervoor met de day-ahead verwachting van ENTSO-E (fit_opslag)
  hybride18_nl    (boom_rl + curve18_nl) / 2

Ter controle, niet om in te bouwen:
  curve18_nl_alle   dezelfde opslag op alle uren, ook boven de knik
  curve18_nl_ent    de opslag met de ENTSO-E-verwachting voor NL in plaats van NED: wat een perfecte NED zou geven
                    (ENTSO-E is pas na de veiling van D bekend voor D+1, dus dit is geen eerlijke voorspelling)

Waarom de snapshot van de avond ervoor: de snapshots worden in de avondrun gemaakt (~18:30), na de middagrun.
Daardoor is D-k een verwachting van k+2 dagen oud, en reikt de snapshot op D-5 maar tot ongeveer 17:00.

    python experiments/nl_ned.py <prev_runs.csv.gz> <prev_de.parquet> <bt_rl.parquet> <uitmap>

prev_runs en prev_de: eerdere runs van Open-Meteo (data/fetch_prev_runs.py en c2_weerpunten.py ophalen);
bt_rl: het boommodel met residuele last uit hybride_stap_a.py (variant rl). Schrijft varianten_nl.parquet.
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

from wattmodel import data, hybride, ned
from wattmodel.backtest import fill_era5_gap, forecast_weather_for
from wattmodel.merit import curve
from wattmodel.model import HORIZONS, local_day_index

TZ = "Europe/Amsterdam"
START, END = "2026-09-27", "2026-12-08"
W0, W1 = "2026-10-05", "2026-12-10"        # doeluren van het Modelrapport (lokale tijd)
MIN_RES = 120


def snapshot_rl(day: pd.Timestamp) -> pd.Series | None:
    js = ned.load_snapshot(day)
    return None if js is None else ned.residual_load(js["series"])


G: dict = {}


def laden(prev_path: str, prev_de_path: str) -> None:
    prev = pd.read_csv(prev_path, index_col="time")
    prev.index = pd.to_datetime(prev.index, utc=True)
    prev = pd.concat([prev.astype("float32"), pd.read_parquet(prev_de_path).reindex(prev.index)], axis=1)
    e5 = data.load_weather()
    e5 = e5[e5.index >= hybride.TRAIN_START]
    ede = pd.read_parquet(data.DATA_DIR / "weather_de.parquet")
    fund = pd.read_parquet(data.DATA_DIR / "entsoe_fundamentals.parquet")
    G.update(prev=prev, base=list(e5.columns), de=list(ede.columns),
             era5=fill_era5_gap(pd.concat([e5, ede.reindex(e5.index)], axis=1), prev),
             rl_all=hybride.residual_load_de(fund), nl_all=hybride.residual_load_nl(fund))


def schat(D: pd.Timestamp) -> pd.DataFrame:
    """rl_hat18 voor startdag D, met de schatter getraind op wat op D bekend was. Los per dag, dus parallel."""
    era5, base, de, rl_all = G["era5"], G["base"], G["de"], G["rl_all"]
    anchor = D + pd.Timedelta(days=1)
    a_utc = anchor.tz_localize(TZ).tz_convert("UTC")
    rl = rl_all[rl_all.index < a_utc]
    tr = era5[era5.index < a_utc + pd.Timedelta(days=1)]
    rlm = hybride.rl_model18(tr[base], tr[de], rl, rl.index.max())
    w = forecast_weather_for(G["prev"], era5, anchor)
    idx = np.concatenate([local_day_index(anchor + pd.Timedelta(days=k)) for k in HORIZONS])
    hor = np.concatenate([[k] * len(local_day_index(anchor + pd.Timedelta(days=k))) for k in HORIZONS])
    r = pd.DataFrame({"origin": D, "horizon": hor}, index=pd.DatetimeIndex(idx, name="time"))
    r["rl_hat18"] = rlm.predict(hybride.rl_features18(w[base], w[de]).reindex(idx))
    print(D.date(), "rl_hat18", flush=True)
    return r


def main(prev_path: str, prev_de_path: str, bt_rl_path: str, outdir: str, procs: str = "4") -> None:
    import multiprocessing as mp
    import os
    pd.set_option("display.width", 250)
    prices = pd.read_parquet(data.DATA_DIR / "prices_nl.parquet")["price"]
    laden(prev_path, prev_de_path)
    rl_all, nl_all = G["rl_all"], G["nl_all"]
    fuels = hybride.load_fuels()
    days = list(pd.date_range(START, END, freq="D"))
    cache = f"{outdir}/rl_hat18_dag.parquet"
    if os.path.exists(cache):
        est = pd.read_parquet(cache)
    else:
        with mp.get_context("fork").Pool(int(procs)) as pool:
            est = pd.concat(pool.map(schat, days))
        est.to_parquet(cache)
    rows = []
    for D in days:
        anchor = D + pd.Timedelta(days=1)
        a_utc = anchor.tz_localize(TZ).tz_convert("UTC")
        run_at = (D + pd.Timedelta(hours=13, minutes=30)).tz_localize(TZ).tz_convert("UTC")
        known, rl = prices[prices.index < a_utc + pd.Timedelta(days=1)], rl_all[rl_all.index < a_utc]
        r = est[est["origin"] == D].copy()
        idx = r.index
        po, factor, scaled = hybride.curve_params(known, rl, fuels, D)
        gc = hybride.gas_series(fuels, D) if scaled else None
        r["curve18_punt"] = curve(r["rl_hat18"].values, *po) * factor / 100
        past = pd.concat(rows) if rows else r.iloc[:0]
        past = past[past.index < a_utc]
        past = past.assign(res=rl_all.reindex(past.index).values - past["rl_hat18"]).dropna(subset=["res"])
        spreads = {int(k): np.quantile(g["res"].values, hybride.SPREAD_QUANTILES) for k, g in past.groupby("horizon") if len(g) >= MIN_RES}
        r["curve18"] = hybride.expected_curve(r["rl_hat18"], r["horizon"], po, factor, spreads).values
        r["po_niveau"], r["po_helling"], r["po_extra"], r["po_knik"] = po
        r["factor"], r["gasschaal"] = factor, scaled

        # Nederland: NED van de avond ervoor, op ENTSO-E-schaal
        snap = snapshot_rl(D - pd.Timedelta(days=1))
        off = ned.offset(nl_all, run_at)
        r["ned_offset"] = off
        r["rl_nl_ned"] = (snap + off).reindex(idx).values if snap is not None else np.nan
        r["rl_nl_ent"] = nl_all.reindex(idx).values
        b, mean = hybride.fit_opslag(known, rl, nl_all, po, gc, a_utc + pd.Timedelta(days=1))
        r["b"], r["x_mean"] = b, mean
        r["curve18_nl"] = hybride.apply_opslag(r["curve18"], r["rl_hat18"], r["rl_nl_ned"], po, factor, b, mean).values
        r["curve18_nl_ent"] = hybride.apply_opslag(r["curve18"], r["rl_hat18"], r["rl_nl_ent"], po, factor, b, mean).values
        # controle: opslag op alle uren, geijkt op alle uren
        b_all, mean_all = fit_alle(known, rl, nl_all, po, gc, a_utc + pd.Timedelta(days=1))
        x = r["rl_nl_ned"].values
        r["curve18_nl_alle"] = np.where(np.isfinite(x), r["curve18"].values + b_all * (x - mean_all) * factor / 100, np.nan)
        rows.append(r)
        print(D.date(), f"b={b:.4f} gem={mean:.1f} GW offset={off:+.2f} GW", flush=True)
    res = pd.concat(rows).reset_index()
    res.to_parquet(f"{outdir}/curve_nl.parquet")
    import os, time
    while not os.path.exists(bt_rl_path):   # stap A kan nog lopen
        time.sleep(30)
    bt = pd.read_parquet(bt_rl_path).reset_index().rename(columns={"forecast": "b_rl"})
    df = res.merge(bt[["origin", "horizon", "time", "b_rl", "actual"]], on=["origin", "horizon", "time"])
    for c in ("curve18", "curve18_nl", "curve18_nl_ent", "curve18_nl_alle"):
        df[c.replace("curve", "hybride")] = (df["b_rl"] + df[c]) / 2
    df["rl"] = rl_all.reindex(df["time"]).values
    df["loc"] = df["time"].dt.tz_convert(TZ)
    df = df[(df["loc"] >= W0) & (df["loc"] < W1)].dropna(subset=["actual"])
    df.to_parquet(f"{outdir}/varianten_nl.parquet")
    report(df)


def fit_alle(prices, rl, x, po, gc, end, window_days=hybride.CURVE_WINDOW_DAYS):
    """Als hybride.fit_opslag, maar op alle uren boven 20 GW, ook boven de knik."""
    d = pd.DataFrame({"p": prices * 100, "rl": rl, "x": x}).loc[end - pd.Timedelta(days=window_days):end - pd.Timedelta(hours=1)].dropna()
    if gc is not None:
        d["y"] = d["p"].values / gc.reindex(pd.DatetimeIndex(d.index.tz_convert(TZ).date) - pd.Timedelta(days=1)).values
    else:
        d["y"] = d["p"]
    d = d[(d["rl"] > 20) & np.isfinite(d["y"])]
    res = d["y"].values - curve(d["rl"].values, *po)
    xc = d["x"].values - d["x"].mean()
    return float((xc * (res - res.mean())).sum() / (xc ** 2).sum()), float(d["x"].mean())


def report(df: pd.DataFrame) -> None:
    V = ["b_rl", "curve18", "curve18_nl", "hybride18", "hybride18_nl", "hybride18_nl_alle", "hybride18_nl_ent"]
    H = [1, 2, 3, 4, 5]
    df = df[df["horizon"].isin(H)]
    mae = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: (q[v] - q["actual"]).abs().mean() * 100) for v in V}).round(2)  # noqa: E731
    gt = lambda d: pd.DataFrame({v: d.groupby("horizon").apply(lambda q: int(((q[v] - q["actual"]).abs() > 0.10).sum())) for v in V})  # noqa: E731
    n = lambda d: d.groupby("horizon").size()  # noqa: E731
    full = df
    print("\n#### Controle: hybride18 over de hele rapportperiode 5 okt t/m 9 dec (rapport: 2,99 / 3,35 / 3,69 / 4,17 / 4,81)")
    print(mae(full)[["b_rl", "curve18", "hybride18"]].to_string())
    both = df.dropna(subset=["rl_nl_ned"])   # alleen uren met een NED-verwachting; elders is _nl gelijk aan hybride18
    print(f"\n#### Uren met een NED-verwachting: {both['loc'].min()} t/m {both['loc'].max()}")
    for name, d in (("alle uren", both), ("gewone uren (DE <= 57 GW)", both[both["rl"] <= 57]), ("schaarse uren (DE > 57 GW)", both[both["rl"] > 57])):
        print(f"\n== {name}: fout (ct)\n{pd.concat([n(d).rename('uren'), mae(d)], axis=1).to_string()}\n-- uren > 10 ct\n{gt(d).to_string()}")
    print("\n== fout NED tegen ENTSO-E (GW), na de correctie")
    print(both.groupby("horizon").apply(lambda d: pd.Series({
        "mae": (d["rl_nl_ned"] - d["rl_nl_ent"]).abs().mean(), "bias": (d["rl_nl_ned"] - d["rl_nl_ent"]).mean(),
        "samenhang": d["rl_nl_ned"].corr(d["rl_nl_ent"])})).round(2).to_string())
    print("\n== geijkte b (per GW, gasgeschaalde eenheid) per startdag")
    print(both.groupby("origin")[["b", "x_mean", "ned_offset"]].first().describe().round(4).to_string())


if __name__ == "__main__":
    if sys.argv[1] == "rapport":      # alleen de tabellen opnieuw, uit een bestaand varianten_nl.parquet
        pd.set_option("display.width", 250)
        report(pd.read_parquet(sys.argv[2]))
    else:
        main(*sys.argv[1:6])
