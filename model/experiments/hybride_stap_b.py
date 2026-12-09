"""Stap B van de backtest bias-laag en hybride model (9 dec 2026): varianten en afwijking.

Leest de naspeelruns uit stap A en rekent per variant de afwijking uit over 5 okt t/m 9 dec 2026.

    python experiments/hybride_stap_b.py <uitmap> <fuels.parquet>

Varianten (allemaal zonder voorkennis: alles wat op dag D om 13:30 gebruikt wordt, was toen bekend):
  boom            boommodel zoals live, zonder bias-laag
  boom+bias       met de bias-laag zoals die live staat (fout van de gecorrigeerde voorspelling, 7 dagen, max 5 ct)
  boom+bias_med   bias-laag met de mediaan in plaats van het gemiddelde, op de ruwe fout, max 2 ct
  curve           alleen fundamentals: geknikte schaarstecurve op de geschatte Duitse residuele last,
                  maal de kostprijs van een gascentrale (TTF en EUA), geijkt op de 60 dagen voor D
  hybride         boommodel en curve gemengd: onder 45 GW het boommodel, boven 57 GW de curve
  hybride_max     boommodel, en boven 50 GW het hoogste van boommodel en curve
  boomfund        boommodel met residuele last en gas/CO2 als kenmerk
  boomfund+curve  boomfund gemengd met de curve, zelfde regel als hybride
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd
from scipy.optimize import curve_fit

from wattmodel import data, fuels as fuelmod
from wattmodel.bias import day_type
from wattmodel.merit import curve

TZ = "Europe/Amsterdam"
W0, W1 = "2026-10-05", "2026-12-10"   # doeluren, lokale tijd, tot (niet t/m) 10 dec
LO, HI = 45.0, 57.0                   # menggrenzen in GW: vooraf gekozen (knik uit het modelrapport), niet afgesteld


def bias_layer(bt: pd.DataFrame, mode: str = "live", max_shift: float = 0.05, lookback: int = 7, min_obs: int = 3) -> pd.Series:
    """Speel de bias-laag na, origin voor origin. mode 'live': gemiddelde fout van de al gecorrigeerde
    voorspelling (zo staat het in bias.py). mode 'mediaan': mediaan van de ruwe fout."""
    out = pd.Series(np.nan, index=pd.MultiIndex.from_frame(bt.reset_index()[["origin", "horizon", "time"]]))
    h1 = {}  # time -> (ruw, gecorrigeerd, actual) van dag +1
    for D, g in bt.groupby("origin"):
        anchor_end = (D + pd.Timedelta(days=2)).tz_localize(TZ).tz_convert("UTC")
        corr = {}
        if h1:
            h = pd.DataFrame.from_dict(h1, orient="index", columns=["raw", "fc", "actual"])
            h = h[h.index < anchor_end].dropna(subset=["actual"])
            h = h[h.index > h.index.max() - pd.Timedelta(days=lookback)] if len(h) else h
            if len(h):
                h["err"] = (h["fc"] if mode == "live" else h["raw"]) - h["actual"]
                h["hour"], h["dtype"] = h.index.tz_convert(TZ).hour, day_type(h.index)
                t = h.groupby(["dtype", "hour"])["err"].agg(["mean", "median", "count"])
                base = t["mean"] if mode == "live" else t["median"]
                corr = (base * t["count"] / (t["count"] + min_obs)).clip(-max_shift, max_shift).to_dict()
        keys = list(zip(day_type(g.index), g.index.tz_convert(TZ).hour))
        fc = g["forecast"].values - np.array([corr.get(k, 0.0) for k in keys])
        out.loc[list(zip(g["origin"], g["horizon"], g.index))] = fc
        one = g["horizon"].values == 1
        for t_, r, c, a in zip(g.index[one], g["forecast"].values[one], fc[one], g["actual"].values[one]):
            h1[t_] = (r, c, a)
    return pd.Series(out.values, index=bt.index)


def curve_forecast(rl_hat: pd.DataFrame, prices: pd.Series, rl: pd.Series, gc: pd.Series, window: int = 60) -> pd.Series:
    """Per origin D: fit prijs/kostprijs tegen de gemeten residuele last over de `window` dagen t/m D,
    en pas die toe op de geschatte residuele last van de doeldag maal de laatst bekende kostprijs."""
    res = []
    for D, g in rl_hat.groupby("origin"):
        end = (D + pd.Timedelta(days=1)).tz_localize(TZ).tz_convert("UTC")
        start = end - pd.Timedelta(days=window)
        d = pd.DataFrame({"p": prices * 100, "rl": rl}).loc[start:end - pd.Timedelta(hours=1)].dropna()
        day = pd.DatetimeIndex(d.index.tz_convert(TZ).date) - pd.Timedelta(days=1)   # slot van de dag voor levering
        d["ratio"] = d["p"].values / gc.reindex(day).values
        s = d[(d["rl"] > 20) & d["ratio"].notna()]
        try:
            po, _ = curve_fit(curve, s["rl"].values, s["ratio"].values, p0=[1.3, 0.03, 0.25, 58],
                              bounds=([0, 0, 0, 50], [5, 0.3, 2, 68]))
        except Exception:  # noqa: BLE001
            po = [1.3, 0.02, 0.2, 57]
        gc_now = gc.reindex([D - pd.Timedelta(days=1)]).iloc[0]   # laatste slot dat op D 13:30 zeker bekend is
        res.append(pd.DataFrame({"origin": D, "horizon": g["horizon"].values,
                                 "curve": curve(g["rl_hat"].values, *po) * gc_now / 100,
                                 "knik": po[3], "extra": po[2] * gc_now}, index=g.index))
    return pd.concat(res)


def score(fc: pd.Series, act: pd.Series) -> dict:
    e = (fc - act).dropna() * 100
    return {"uren": len(e), "mae": e.abs().mean(), "bias": e.mean(), "gt10": int((e.abs() > 10).sum()),
            "p90": e.abs().quantile(0.9)}


def main(outdir: str, fuels_path: str) -> None:
    pd.set_option("display.width", 250); pd.set_option("display.max_columns", 40); pd.set_option("display.max_rows", 400)
    prices = data.load_prices()
    fund = pd.read_parquet(data.DATA_DIR / "entsoe_fundamentals.parquet") / 1000
    rl = (fund["load_fc_de"] - fund["wind_on_fc_de"] - fund["wind_off_fc_de"] - fund["solar_fc_de"].fillna(0)).dropna()
    gc = fuelmod.daily_features(pd.read_parquet(fuels_path))["gas_cost"] / 10   # ct/kWh
    key = ["origin", "horizon", "time"]
    b = pd.read_parquet(f"{outdir}/bt_basis.parquet")
    f = pd.read_parquet(f"{outdir}/bt_fund.parquet")
    r = pd.read_parquet(f"{outdir}/rl_hat.parquet")
    c = curve_forecast(r, prices, rl, gc)
    df = b.rename(columns={"forecast": "boom"})
    df["boom+bias"] = bias_layer(b, "live")
    df["boom+bias_med"] = bias_layer(b, "mediaan", max_shift=0.02)
    df = df.reset_index().merge(f.reset_index()[key + ["forecast"]].rename(columns={"forecast": "boomfund"}), on=key)
    df = df.merge(r.reset_index(), on=key).merge(c.reset_index(), on=key)
    w = ((df["rl_hat"] - LO) / (HI - LO)).clip(0, 1)
    df["hybride"] = df["boom"] + w * (df["curve"] - df["boom"])
    df["hybride_max"] = np.where(df["rl_hat"] > 50, np.maximum(df["boom"], df["curve"]), df["boom"])
    df["boomfund+curve"] = df["boomfund"] + w * (df["curve"] - df["boomfund"])
    df["boomfund+bias"] = bias_layer(f, "live").values if len(f) == len(df) else np.nan
    df["rl"] = rl.reindex(df["time"]).values
    df["loc"] = df["time"].dt.tz_convert(TZ)
    df = df[(df["loc"] >= W0) & (df["loc"] < W1)].dropna(subset=["actual"])
    df.to_parquet(f"{outdir}/varianten.parquet")
    V = ["boom", "boom+bias", "boom+bias_med", "curve", "hybride", "hybride_max", "boomfund", "boomfund+bias", "boomfund+curve"]

    def tab(d, title):
        print(f"\n== {title}")
        print(pd.DataFrame({v: score(d[v], d["actual"]) for v in V}).T.round(2).to_string())

    for k in (1, 2):
        d = df[df["horizon"] == k]
        tab(d, f"D-{k}, alle uren 5 okt t/m 9 dec")
        tab(d[d["loc"] < "2026-12-03"], f"D-{k}, 5 okt t/m 2 dec (voor de Dunkelflaute)")
        tab(d[d["loc"] >= "2026-12-03"], f"D-{k}, 3 t/m 9 dec")
        tab(d[d["rl"] > 57], f"D-{k}, schaarse uren (gemeten residuele last > 57 GW)")
        tab(d[d["rl"] <= 57], f"D-{k}, gewone uren (<= 57 GW)")
    print("\n== MAE per dag vooruit (ct)")
    print(pd.DataFrame({v: df.groupby("horizon").apply(lambda d: (d[v] - d["actual"]).abs().mean() * 100) for v in V}).round(2).to_string())
    print("\n== uren > 10 ct per dag vooruit")
    print(pd.DataFrame({v: df.groupby("horizon").apply(lambda d: int(((d[v] - d["actual"]).abs() > 0.10).sum())) for v in V}).to_string())
    print("\n== fout van de geschatte residuele last (GW) per dag vooruit")
    print(df.groupby("horizon").apply(lambda d: pd.Series({"mae": (d["rl_hat"] - d["rl"]).abs().mean(), "bias": (d["rl_hat"] - d["rl"]).mean(),
                                                           "mae_boven_57": (d["rl_hat"] - d["rl"])[d["rl"] > 57].abs().mean(),
                                                           "bias_boven_57": (d["rl_hat"] - d["rl"])[d["rl"] > 57].mean()})).round(2).to_string())
    print("\n== de gemelde uren (D-1 en D-2), ct")
    hrs = (list(pd.date_range("2026-12-06 07:00", "2026-12-06 10:00", freq="h", tz=TZ))
           + [pd.Timestamp("2026-12-07 08:00", tz=TZ), pd.Timestamp("2026-12-07 14:00", tz=TZ)])
    for k in (1, 2):
        d = df[(df["horizon"] == k) & df["loc"].isin(hrs)].set_index("loc")
        print(f"D-{k}")
        print((d[["actual"] + V] * 100).round(1).join(d[["rl", "rl_hat"]].round(1)).to_string())
    print("\n== per week, D-1, MAE (ct)")
    d = df[df["horizon"] == 1]
    print(pd.DataFrame({v: d.groupby(d["loc"].dt.strftime("%G-W%V")).apply(lambda q: (q[v] - q["actual"]).abs().mean() * 100) for v in V}).round(2).to_string())
    print("\n== curve per origin (laatste 12): knik in GW, extra in ct/GW")
    print(c.groupby("origin")[["knik", "extra"]].first().tail(12).round(2).to_string())


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
