"""Price records (cheapest/most expensive hour, day, month, year) from the EPEX history."""
from __future__ import annotations

import json
import logging

import pandas as pd

from . import data
from .forecast import OUT

TZ = "Europe/Amsterdam"


def build(prices: pd.Series) -> dict:
    p = prices.tz_convert(TZ)
    this_year = p.index.max().year
    daily = p.groupby(p.index.normalize()).mean()
    monthly = p.groupby(p.index.to_period("M")).mean()
    yearly = p.groupby(p.index.year).mean()

    def hour_rec(s: pd.Series, fn) -> dict:
        t = fn(s)
        return {"time": t.isoformat(), "price": round(float(s[t]), 4)}

    def day_rec(s: pd.Series, fn) -> dict:
        t = fn(s)
        return {"date": t.date().isoformat(), "price": round(float(s[t]), 4)}

    cur = p[p.index.year == this_year]
    return {
        "since": p.index.min().date().isoformat(),
        "updated": p.index.max().date().isoformat(),
        "hour": {"cheapest_ever": hour_rec(p, pd.Series.idxmin), "priciest_ever": hour_rec(p, pd.Series.idxmax),
                 "cheapest_year": hour_rec(cur, pd.Series.idxmin), "priciest_year": hour_rec(cur, pd.Series.idxmax)},
        "day": {"cheapest_ever": day_rec(daily, pd.Series.idxmin), "priciest_ever": day_rec(daily, pd.Series.idxmax),
                "cheapest_year": day_rec(daily[daily.index.year == this_year], pd.Series.idxmin),
                "priciest_year": day_rec(daily[daily.index.year == this_year], pd.Series.idxmax)},
        "month": {"cheapest_ever": {"month": str(monthly.idxmin()), "price": round(float(monthly.min()), 4)},
                  "priciest_ever": {"month": str(monthly.idxmax()), "price": round(float(monthly.max()), 4)}},
        "year": {str(y): round(float(v), 4) for y, v in yearly.items()},
        "negative_hours_per_year": {str(y): int(v) for y, v in (p < 0).groupby(p.index.year).sum().items()},
        "hourly_profile_year": {str(h): round(float(v), 4) for h, v in cur.groupby(cur.index.hour).mean().items()},
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    OUT.mkdir(exist_ok=True)
    rec = build(data.load_prices())
    (OUT / "records.json").write_text(json.dumps(rec, indent=1))
    print(json.dumps(rec["hour"], indent=1))
