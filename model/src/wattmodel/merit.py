"""Schaarstecurve (merit order): hoe steil stijgt de prijs als wind en zon wegvallen?

Analyse, geen onderdeel van de dagelijkse run. Zet de NL day-ahead prijs tegen de Duitse
residuele last (vraag min wind en zon, ENTSO-E day-ahead verwachting) en fit een geknikte
lijn: tot de knik zetten gascentrales met oplopende kostprijs de prijs, erboven is er
schaarste en stijgt de prijs veel steiler.

    prijs = niveau + helling * (RL - 40) + extra * max(RL - knik, 0)      [ct/kWh, RL in GW]

Geijkt op 5 okt t/m 4 dec 2026 (met de Dunkelflaute van 3 en 4 december):
niveau 23,6 ct bij 40 GW, helling 0,39 ct/GW, knik 57 GW, daarboven +4,1 ct/GW.

Let op: de ENTSO-E-verwachting van wind en zon komt pas na de veiling; dit is dus een
diagnose ("wat verklaart de prijs"), geen voorspelling. Voor een voorspelling moet de
residuele last uit de weersverwachting komen (test C1 in het modelrapport).

    python -m wattmodel.merit 2026-10-05 2026-12-04 --ttf 83 --eua 84
"""
from __future__ import annotations

import argparse

import numpy as np
import pandas as pd

from .data import DATA_DIR

TZ = "Europe/Amsterdam"
BINS = [-10, 20, 30, 40, 45, 50, 55, 60, 62.5, 65, 67.5, 70, 80]


def gas_cost(ttf: float, eua: float, efficiency: float = 0.55, emission: float = 0.37) -> float:
    """Kostprijs van een gascentrale in ct/kWh: TTF (EUR/MWh) / rendement + EUA (EUR/t) * t/MWh."""
    return (ttf / efficiency + eua * emission) / 10


def frame(prices: pd.Series, fundamentals: pd.DataFrame) -> pd.DataFrame:
    """Per uur: prijs (ct/kWh) en Duitse residuele last (GW), lokale tijd."""
    f = fundamentals / 1000
    rl = f["load_fc_de"] - f["wind_on_fc_de"] - f["wind_off_fc_de"] - f["solar_fc_de"].fillna(0)
    d = pd.DataFrame({"p": prices * 100, "rl": rl}).dropna()
    d.index = d.index.tz_convert(TZ)
    return d


def curve(rl, level, slope, extra, knee):
    rl = np.asarray(rl, dtype=float)
    return level + slope * (rl - 40) + extra * np.clip(rl - knee, 0, None)


def fit(d: pd.DataFrame, min_rl: float = 20.0) -> tuple[float, float, float, float]:
    """Kleinste-kwadratenfit van de geknikte lijn op uren met RL > min_rl (daaronder zet gas de prijs niet)."""
    from scipy.optimize import curve_fit

    s = d[d["rl"] > min_rl]
    po, _ = curve_fit(curve, s["rl"].values, s["p"].values, p0=[22, 0.6, 5, 60],
                      bounds=([0, 0, 0, 50], [60, 3, 20, 68]))
    return tuple(float(x) for x in po)


def table(d: pd.DataFrame) -> pd.DataFrame:
    g = d.groupby(pd.cut(d["rl"], BINS), observed=True)["p"]
    return pd.DataFrame({"uren": g.count(), "mediaan": g.median(), "p10": g.quantile(0.1),
                         "p90": g.quantile(0.9), "max": g.max()}).round(1)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("start")
    ap.add_argument("end")
    ap.add_argument("--ttf", type=float, help="TTF in EUR/MWh, voor de kolom 'maal gaskostprijs'")
    ap.add_argument("--eua", type=float, default=0.0, help="EUA in EUR/t")
    a = ap.parse_args()
    prices = pd.read_parquet(DATA_DIR / "prices_nl.parquet")["price"]
    d = frame(prices, pd.read_parquet(DATA_DIR / "entsoe_fundamentals.parquet")).loc[a.start:a.end]
    t = table(d)
    if a.ttf:
        gc = gas_cost(a.ttf, a.eua)
        t["x_gas"] = (t["mediaan"] / gc).round(2)
        print(f"kostprijs gascentrale: {gc:.1f} ct/kWh")
    print(t.to_string())
    po = fit(d)
    print("fit: niveau %.1f ct bij 40 GW, helling %.2f ct/GW, boven de knik +%.2f ct/GW, knik %.1f GW" % po)
    print("fout van de curve: %.2f ct" % float(np.mean(np.abs(curve(d["rl"], *po) - d["p"]))))


if __name__ == "__main__":
    main()
