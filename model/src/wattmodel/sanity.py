"""Uitkomst van het model controleren vóór publicatie (D28).

`prices_complete` controleert de input, dit controleert de output. De instorting van 13 tot 15
oktober 2026 (5 à 9 ct voorspeld bij 16 à 19 ct echt, oorzaak een gat in de prijsreeks, zie D9)
ging gewoon live, omdat niets naar de uitkomst keek.

Valt een van deze controles, dan schrijft `forecast.run` geen nieuwe forecast.json: het vorige
bestand blijft staan, de run faalt (GitHub-mail) en er gaat een ntfy-melding uit.

De drempels zijn *niet* op de backtest gekalibreerd; ze zijn met de hand gezet op de incidenten die
we kennen, ruim genoeg voor een echte uitschieter als 24 juni 2026 en krap genoeg voor 13 tot 15
oktober. Kalibreren op de jaar-backtest hoort bij D11; tot die tijd is `WATT_SANITY=off` de
ontsnapping voor een run die wel door moet gaan.
"""
from __future__ import annotations

import logging
import math
import os

import pandas as pd

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"

# Een uurprijs buiten deze grenzen is geen prijs maar een fout. Het laagste uur ooit in NL was
# ongeveer -0,50 en het hoogste ongeveer 0,87 EUR/kWh (beursprijs, kaal); 1,50 laat alle ruimte.
PRICE_MIN = -0.50
PRICE_MAX = 1.50
# Weekgemiddelde van de voorspelde dagen tegenover de laatste 7 bekende dagen: pas een probleem als
# het verschil zowel absoluut groot is als relatief ver weg ligt.
WEEK_ABS = 0.06       # EUR/kWh
WEEK_LOW = 0.55       # voorspelling onder 55% van de afgelopen week
WEEK_HIGH = 1.90      # of boven 190%
# Sprong per dag tegenover de vorige run van vandaag. Vier runs per dag met nieuw weer mogen
# schuiven; 15 ct op een daggemiddelde is geen weer meer.
RUN_JUMP = 0.15       # EUR/kWh


def enabled() -> bool:
    return os.environ.get("WATT_SANITY", "on").lower() not in ("0", "off", "false", "no")


def _day_means(result: dict, only_forecast: bool = True) -> dict[str, float]:
    """Daggemiddelde per datum, standaard alleen de dagen die uit het model komen."""
    by_day: dict[str, list[float]] = {}
    for h in result.get("hours") or []:
        if only_forecast and h.get("source") != "forecast":
            continue
        price = h.get("price")
        if isinstance(price, (int, float)) and math.isfinite(float(price)):
            by_day.setdefault(h["time"][:10], []).append(float(price))
    return {d: sum(v) / len(v) for d, v in by_day.items() if v}


def _recent_actual_mean(prices: pd.Series, days: int = 7) -> float | None:
    """Gemiddelde beursprijs van de laatste `days` dagen die we echt kennen."""
    if prices is None or len(prices) == 0:
        return None
    end = prices.index.max()
    recent = prices[prices.index > end - pd.Timedelta(days=days)]
    if len(recent) < days * 20:
        return None
    return float(recent.mean())


def check(result: dict, prices: pd.Series, previous: dict | None = None) -> list[str]:
    """Alle problemen met deze uitkomst, als leesbare regels. Leeg = publiceren mag."""
    problems: list[str] = []
    hours = result.get("hours") or []
    if len(hours) < 24:
        problems.append(f"maar {len(hours)} uren in de uitkomst")
        return problems

    # 1. Onmogelijke of ontbrekende getallen.
    bad_value, bad_band = [], []
    for h in hours:
        p = h.get("price")
        if not isinstance(p, (int, float)) or isinstance(p, bool) or not math.isfinite(float(p)):
            bad_value.append(f"{h.get('time')}={p!r}")
            continue
        if not (PRICE_MIN <= float(p) <= PRICE_MAX):
            bad_value.append(f"{h.get('time')}={float(p):.3f}")
        lo, hi = h.get("low"), h.get("high")
        if lo is not None and hi is not None and not (float(lo) <= float(p) <= float(hi)):
            bad_band.append(str(h.get("time")))
    if bad_value:
        problems.append(f"{len(bad_value)} uurprijzen zijn geen prijs (buiten {PRICE_MIN} .. {PRICE_MAX} EUR/kWh of NaN): {', '.join(bad_value[:5])}")
    if bad_band:
        problems.append(f"{len(bad_band)} uren hebben een band die de prijs niet omsluit: {', '.join(bad_band[:5])}")

    bad_q = [str(q.get("time")) for q in result.get("quarters") or []
             if not isinstance(q.get("price"), (int, float)) or not math.isfinite(float(q["price"]))]
    if bad_q:
        problems.append(f"{len(bad_q)} kwartierprijzen zijn geen getal: {', '.join(bad_q[:3])}")

    wm = result.get("week_mean")
    if not isinstance(wm, (int, float)) or not math.isfinite(float(wm)):
        problems.append(f"week_mean is {wm!r}")
    for d in result.get("days") or []:
        for key in ("mean", "min", "max"):
            v = d.get(key)
            if not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                problems.append(f"dag {d.get('date')}: {key} is {v!r}")

    means = _day_means(result)
    if not means:
        problems.append("geen enkele voorspelde dag in de uitkomst")
        return problems

    # 2. Weekgemiddelde tegenover de afgelopen week echte prijzen (de instorting van 13-15 okt).
    ref = _recent_actual_mean(prices)
    pred = sum(means.values()) / len(means)
    if ref is not None and abs(ref) > 0.01:
        ratio = pred / ref
        if abs(pred - ref) > WEEK_ABS and (ratio < WEEK_LOW or ratio > WEEK_HIGH):
            problems.append(
                f"voorspelling wijkt extreem af: {len(means)} voorspelde dagen gemiddeld {pred * 100:.1f} ct, "
                f"afgelopen 7 dagen echt {ref * 100:.1f} ct ({ratio * 100:.0f}%)"
            )

    # 3. Sprong tegenover de vorige run voor dezelfde dag.
    if previous:
        prev = _day_means(previous)
        jumps = [(d, means[d] - prev[d]) for d in means if d in prev and abs(means[d] - prev[d]) > RUN_JUMP]
        if jumps:
            worst = max(jumps, key=lambda x: abs(x[1]))
            problems.append(
                f"{len(jumps)} dag(en) springen meer dan {RUN_JUMP * 100:.0f} ct tegenover de vorige run, "
                f"ergst {worst[0]}: {worst[1] * 100:+.1f} ct"
            )
    return problems
